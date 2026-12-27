#!/usr/bin/env node
import { applyConfig, parseArgs } from './args.js';
import { loadProviderKeysFromDotenv } from './dotenv-keys.js';
import { assertProviderApiKey } from '../config.js';
import { createExecutionDirectory } from '../execution/execution-directory.js';
import { generateFromManifest } from './generate.js';
import { exploreRuns, redactorForArgs, runOutcome, writeDiscoveryArtifacts } from '../execution/orchestrate.js';
import { writeExecutionReport } from '../execution/report.js';
import { appLogger, setAppLogger } from '../logging/app-logger.js';
import { Logger, logError, streamSupportsColor } from '../logging/logger.js';
import { accountsOf } from '../accounts.js';
import { ignoredCredentialsNotice } from '../auth-method.js';
import { skippedTestsNotice } from '../execution/generated-suite.js';
import { generateTestSuite } from '../execution/generation-step.js';
import { configurationDetails, renderConfiguration } from './configuration-log.js';
import { renderArtifactPanel, renderExecutionSummary, type ArtifactRow } from '../report/terminal-summary.js';
import { EXIT_CODES } from '../exit-codes.js';

type CancellationSignal = 'SIGINT' | 'SIGTERM';

/** Runs `work` with a signal that aborts on the first SIGINT or SIGTERM, and reports which one it was. The handler
 * is `once`, so a second signal takes Node's default action and ends the process at once. */
async function withProcessCancellation<T>(
  work: (signal: AbortSignal) => Promise<T>,
): Promise<{ result: T; cancelledBy?: CancellationSignal }> {
  const controller = new AbortController();
  let cancelledBy: CancellationSignal | undefined;
  const handlerFor = (name: CancellationSignal) => () => {
    if (controller.signal.aborted) return;
    cancelledBy = name;
    appLogger.warn(
      `Cancellation requested; stopping the active exploration and writing a partial report. Send ${name} again to quit at once.`,
    );
    controller.abort(new Error('Execution cancelled by signal.'));
  };
  const onInterrupt = handlerFor('SIGINT');
  const onTerminate = handlerFor('SIGTERM');
  process.once('SIGINT', onInterrupt);
  process.once('SIGTERM', onTerminate);
  try {
    const result = await work(controller.signal);
    return { result, cancelledBy };
  } finally {
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
  }
}

async function main() {
  // Before anything reads the keys, the redactor included.
  loadProviderKeysFromDotenv();
  const parsedArgs = parseArgs(process.argv.slice(2));
  setAppLogger(new Logger(parsedArgs.logLevel, undefined, {}, { redactor: redactorForArgs(parsedArgs) }));
  if (parsedArgs.command === 'generate') {
    generateFromManifest(parsedArgs);
    return;
  }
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
  const executionCommand: 'explore' | 'run' = args.command === 'explore' ? 'explore' : 'run';

  const { result: exploredBatch, cancelledBy } = await withProcessCancellation((signal) =>
    exploreRuns(executionArgs, execution.id, signal, redactor),
  );
  const batch = { ...exploredBatch, cancelledBy };
  writeDiscoveryArtifacts(batch);

  // A cancellation that arrived after every run had finished cut nothing short, so it changes nothing.
  const cancelled = batch.runs.some((run) => runOutcome(run).stopReason === 'cancelled');
  if (executionArgs.command === 'explore' || cancelled) {
    if (cancelled) appLogger.warn('Cancelled: no tests are generated; the report covers what was completed.');
    const report = writeExecutionReport(batch, executionCommand, execution);
    process.exitCode = report.exitCode;
    process.stdout.write(renderExecutionSummary(report, execution.path));
    return;
  }
  if (batch.confirmedFlows.length === 0) {
    const report = writeExecutionReport(batch, executionCommand, execution);
    process.exitCode = report.exitCode;
    appLogger.warn('No confirmed regression flow to generate; see the execution report.');
    process.stdout.write(renderExecutionSummary(report, execution.path));
    return;
  }

  appLogger.phase('Generating test suite');
  const { suite, generatedFlows, generation } = generateTestSuite(batch, executionArgs);
  if (suite) {
    const skippedNotice = skippedTestsNotice(suite.fixmeTests);
    if (skippedNotice) appLogger.warn(skippedNotice);
    const generatedRows: ArtifactRow[] = [
      { label: `test suite (${generatedFlows})`, value: suite.specPath },
      ...(suite.fixtureHelperPath ? [{ label: 'fixtures', value: suite.fixtureHelperPath }] : []),
      ...(suite.credentialsPath ? [{ label: 'local credentials', value: suite.credentialsPath }] : []),
      ...suite.storageStatePaths.map((path) => ({ label: 'local storage state', value: path })),
    ];
    process.stdout.write(renderArtifactPanel('Generated', generatedRows));
  }

  const report = writeExecutionReport(batch, executionCommand, execution, generation);
  process.exitCode = report.exitCode;
  process.stdout.write(renderExecutionSummary(report, execution.path));
}

main().catch((err) => {
  appLogger.error(logError(err));
  appLogger.debug('execution.failed', 'Execution failed unexpectedly', {
    error: logError(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(EXIT_CODES.executionError);
});
