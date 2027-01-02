import { applyConfig, parseArgs } from './args.js';
import { withProcessCancellation } from './cancellation.js';
import { checkAgain } from './check.js';
import { loadProviderKeysFromDotenv } from './dotenv-keys.js';
import { assertProviderApiKey } from '../config.js';
import { createExecutionDirectory } from '../execution/execution-directory.js';
import { generateFromManifest } from './generate.js';
import { specRows } from '../execution/generated-suite.js';
import { finishExecution } from '../execution/finish-execution.js';
import { exploreRuns, redactorForArgs } from '../execution/orchestrate.js';
import { appLogger, setAppLogger } from '../logging/logger-state.js';
import { Logger, streamSupportsColor } from '../logging/logger.js';
import { accountsOf } from '../accounts.js';
import { ignoredCredentialsNotice } from '../auth-method.js';
import { configurationDetails, renderConfiguration } from './configuration-log.js';
import { renderArtifactPanel, renderExecutionSummary, type ArtifactRow } from '../report/terminal-summary.js';

/** Every command except `chat`: what a model with an API key explores, the generation of tests from it, and the check of it. */
export async function runCommandLine(argv: string[]): Promise<void> {
  // Before anything reads the keys, the redactor included.
  loadProviderKeysFromDotenv();
  const parsedArgs = parseArgs(argv);
  setAppLogger(new Logger(parsedArgs.logLevel, undefined, {}, { redactor: redactorForArgs(parsedArgs) }));
  if (parsedArgs.command === 'generate') {
    generateFromManifest(parsedArgs);
    return;
  }
  if (parsedArgs.command === 'check') return checkAgain(parsedArgs);
  const args = applyConfig(parsedArgs);
  const redactor = redactorForArgs(args);
  setAppLogger(new Logger(args.logLevel, undefined, {}, { redactor }));
  appLogger.phase(`Starting ${args.command} execution for ${args.url}`);
  if (args.logLevel !== 'quiet') {
    process.stderr.write(renderConfiguration(args, redactor, streamSupportsColor(process.stderr)));
  }
  for (const [name, account] of Object.entries(accountsOf(args))) {
    const ignoredCredentials = ignoredCredentialsNotice(account, name);
    if (ignoredCredentials) appLogger.warn(ignoredCredentials);
  }
  appLogger.debug('execution.config_resolved', 'Execution configuration resolved', configurationDetails(args));
  // Before the execution directory exists: a missing key is an environment problem, not a failure of every run.
  assertProviderApiKey(args.provider!);
  const execution = createExecutionDirectory(args.output);
  const executionArgs = { ...args, output: execution.path };

  const { result: exploredBatch, cancelledBy } = await withProcessCancellation(
    'stopping the active exploration and writing a partial report',
    (signal) => exploreRuns(executionArgs, execution.id, signal, redactor),
  );
  const batch = { ...exploredBatch, cancelledBy };
  const { report, suite } = finishExecution(
    batch,
    executionArgs,
    execution,
    args.command === 'explore' ? 'explore' : 'run',
  );
  process.exitCode = report.exitCode;
  if (suite) {
    const generatedRows: ArtifactRow[] = [
      ...specRows(suite),
      ...(suite.fixtureHelperPath ? [{ label: 'fixtures', value: suite.fixtureHelperPath }] : []),
      ...(suite.credentialsPath ? [{ label: 'local credentials', value: suite.credentialsPath }] : []),
      ...suite.storageStatePaths.map((path) => ({ label: 'local storage state', value: path })),
    ];
    process.stdout.write(renderArtifactPanel('Generated', generatedRows));
  }
  process.stdout.write(renderExecutionSummary(report, execution.path));
}
