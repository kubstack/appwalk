import { basename } from 'node:path';
import { logError } from '../logging/logger.js';
import type { ReportIssue } from '../report/contract.js';
import { createUploadInputPolicy } from '../security/upload-inputs.js';
import { logCodegenCompleted, logCodegenPlan } from './codegen-log.js';
import {
  NO_FAILING_CHECK,
  toCodegenAccounts,
  writeGeneratedSuite,
  type GeneratedSuiteOutput,
} from './generated-suite.js';
import { accountsOf } from '../accounts.js';
import { appLogger } from '../logging/logger-state.js';
import { addressKeysIn, type RunOptions } from './run-options.js';
import type { ExplorationBatch } from './orchestrate.js';
import type { ReportGeneration } from './report.js';

export interface GenerationStepResult {
  /** The written suite; absent when nothing could be generated. */
  suite?: GeneratedSuiteOutput;
  /** What the report records about the generation. */
  generation: ReportGeneration;
}

/**
 * Turns the confirmed flows of an execution into a test suite, and says what happened in the form the report needs.
 * It never throws for a problem with the flows or the settings: a suite that cannot be generated, wholly or in
 * part, is a finding about the execution, not a reason to lose the results it paid for.
 */
export function generateTestSuite(batch: ExplorationBatch, args: RunOptions): GenerationStepResult {
  const flows = batch.confirmedFlows;
  logCodegenPlan(appLogger, 'run', flows);
  let suite: GeneratedSuiteOutput | undefined;
  let failure: string | undefined;
  try {
    suite = writeGeneratedSuite(args.output, flows, {
      url: args.url,
      addressKeys: addressKeysIn(args),
      accounts: toCodegenAccounts(accountsOf(args)),
      allowedOrigins: args.allowOrigins,
      uploadInputs: createUploadInputPolicy(args.uploadsDir),
      restoreData: args.restoreData,
    });
  } catch (error) {
    failure = logError(error);
    appLogger.error(`No tests were generated: ${failure}`);
  }

  const skipped = failure
    ? flows.map((flow, index) => ({ index, name: flow.name, reason: failure! }))
    : (suite?.skippedFlows ?? []);
  if (!failure) {
    for (const flow of skipped) appLogger.warn(`Flow "${flow.name}" was not generated: ${flow.reason}`);
  }
  for (const index of suite?.uncheckedProblems ?? [])
    appLogger.info(`Flow "${flows[index]!.name}" gets no test: it reports a problem. ${NO_FAILING_CHECK}`);
  if (suite) {
    logCodegenCompleted(
      appLogger,
      'run',
      suite.tests.map(({ flowIndex }) => flows[flowIndex]!),
    );
  }

  const issues: ReportIssue[] = failure
    ? [{ source: 'generation', severity: 'error', message: `No tests were generated: ${failure}` }]
    : skipped.map((flow): ReportIssue => ({
        source: 'generation',
        severity: 'warning',
        message: `Flow "${flow.name}" was not generated: ${flow.reason}`,
      }));
  return {
    suite,
    generation: {
      fixtures: suite?.fixtureHelperPath ? 'fixtures.ts' : undefined,
      specs: suite?.specs.map(({ path, expected }) => ({ file: basename(path), expected })),
      tests: suite?.tests,
      untested: [
        ...skipped.map(({ index, reason }) => ({
          flowIndex: index,
          reason: `It could not be made into a test: ${reason}`,
        })),
        ...(suite?.uncheckedProblems ?? []).map((index) => ({ flowIndex: index, reason: NO_FAILING_CHECK })),
      ],
      issues,
    },
  };
}
