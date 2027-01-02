import { isApplicationError } from '../evidence/application-error.js';
import type { ReportRun } from './contract.js';
import { plural } from './html-report-format.js';
import { unverified } from './unverified.js';

/** How often the application itself failed while the runs used it. */
export function applicationErrorCount(runs: readonly ReportRun[]): number {
  return runs
    .flatMap(({ runtimeErrors }) => runtimeErrors)
    .filter(isApplicationError)
    .reduce((total, { occurrences }) => total + occurrences, 0);
}

/**
 * What kept the runs from covering all they were to cover, each cause in words; nothing when the coverage is complete.
 * `coverageIncomplete` in report.json, the stamp of the report and the warning in the log all come from here.
 *
 * A persona that ends the exploration itself (`agent_stopped`) is no cause: that is how one that is done ends. What it
 * says is left of the scope, and the expectations nobody settled, count on their own.
 */
export function coverageGaps(runs: readonly ReportRun[]): string[] {
  const { notFinished, expectations } = unverified(runs);
  const runsThat = (applies: (run: ReportRun) => boolean) => runs.filter(applies).length;
  const blockedRequests = runs.reduce((total, { safety }) => total + safety.blockedRequests, 0);
  const counted: Array<[count: number, tell: (count: number) => string]> = [
    [notFinished.length, (count) => `a part of the scope not finished in ${plural(count, 'run')}`],
    [expectations.length, (count) => `${plural(count, 'expectation')} not verified`],
    [runsThat((run) => run.exhausted), (count) => `the action budget ran out in ${plural(count, 'run')}`],
    [
      runsThat((run) => run.stopReason === 'no_progress'),
      (count) => `the exploration stopped without progress in ${plural(count, 'run')}`,
    ],
    [runsThat((run) => run.stopReason === 'cancelled'), (count) => `${plural(count, 'run')} cancelled`],
    [runsThat((run) => Boolean(run.error)), (count) => `${plural(count, 'run')} stopped by an error`],
    [
      runsThat((run) => Boolean(run.browserLosses?.some(({ phase }) => phase === 'exploration'))),
      (count) => `the browser was gone during the exploration in ${plural(count, 'run')}`,
    ],
    [blockedRequests, (count) => `${plural(count, 'request')} blocked by the safety policy`],
    [applicationErrorCount(runs), (count) => plural(count, 'runtime error')],
  ];
  return counted.filter(([count]) => count > 0).map(([count, tell]) => tell(count));
}
