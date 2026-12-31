import type { ExecutionReport } from '../report/contract.js';
import type { CliArgs } from '../cli/args.js';
import type { createExecutionDirectory } from './execution-directory.js';
import { skippedTestsNotice, type GeneratedSuiteOutput } from './generated-suite.js';
import { generateTestSuite } from './generation-step.js';
import { appLogger } from '../logging/logger-state.js';
import { runOutcome, writeDiscoveryArtifacts, type ExplorationBatch } from './orchestrate.js';
import { writeExecutionReport } from './report.js';

export interface FinishedExecution {
  report: ExecutionReport;
  /** The generated tests; absent when none were asked for or nothing could be generated. */
  suite?: GeneratedSuiteOutput;
  generatedFlows: number;
}

/** Everything after the exploration: the discovery files, the tests of what was confirmed, and the report. */
export function finishExecution(
  batch: ExplorationBatch,
  args: CliArgs,
  execution: ReturnType<typeof createExecutionDirectory>,
): FinishedExecution {
  writeDiscoveryArtifacts(batch);
  const command = args.command === 'explore' ? 'explore' : 'run';
  const withoutTests = () => ({ report: writeExecutionReport(batch, command, execution), generatedFlows: 0 });

  // A cancellation that arrived after every run had finished cut nothing short, so it changes nothing.
  const cancelled = batch.runs.some((run) => runOutcome(run).stopReason === 'cancelled');
  if (cancelled) appLogger.warn('Cancelled: no tests are generated; the report covers what was completed.');
  if (cancelled || command === 'explore') return withoutTests();
  if (batch.confirmedFlows.length === 0) {
    appLogger.warn('No confirmed regression flow to generate; see the execution report.');
    return withoutTests();
  }

  appLogger.phase('Generating test suite');
  const { suite, generatedFlows, generation } = generateTestSuite(batch, args);
  const skippedNotice = suite && skippedTestsNotice(suite.fixmeTests);
  if (skippedNotice) appLogger.warn(skippedNotice);
  return { report: writeExecutionReport(batch, command, execution, generation), suite, generatedFlows };
}
