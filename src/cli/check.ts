import { loadAppwalkConfig, validateLogin } from '../config.js';
import { redactorForArgs } from '../execution/orchestrate.js';
import { appLogger, setAppLogger } from '../logging/logger-state.js';
import { Logger } from '../logging/logger.js';
import { checkWalkAgain, recheckExitCode } from '../recheck/start.js';
import { renderRecheckSummary } from '../report/recheck-summary.js';
import { applyConfigCheckInputs, type CliArgs } from './args.js';
import { withProcessCancellation } from './cancellation.js';

/** The `check` command: repeats what an earlier walk had confirmed, without a model. */
export async function checkAgain(args: CliArgs): Promise<void> {
  const config = args.configPath ? loadAppwalkConfig(args.configPath) : undefined;
  if (config) applyConfigCheckInputs(args, config);
  validateLogin({ ...args }, 'CLI options');
  const { result: finished, cancelledBy } = await withProcessCancellation('stopping the check', (signal) =>
    checkWalkAgain(
      {
        walk: args.url,
        url: args.checkedUrl,
        configuredUrl: config?.url,
        options: args,
        selection: args.flowSelection,
        signal,
      },
      (options) => {
        const redactor = redactorForArgs(options);
        setAppLogger(new Logger(args.logLevel, undefined, {}, { redactor }));
        appLogger.phase(`Checking ${options.url} again`);
        return redactor;
      },
    ),
  );
  process.stdout.write(renderRecheckSummary(finished.result, finished.path));
  process.exitCode = cancelledBy === 'SIGTERM' ? 143 : recheckExitCode(finished.result);
}
