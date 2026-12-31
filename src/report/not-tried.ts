import { actionLabel } from '../agent/action-labels.js';
import { distinctRequests } from '../safety/guard.js';
import type { ExecutionReport, ReportRun, ReportStep } from './contract.js';
import { isCheck } from './expectation-results.js';
import { flowState } from './html-report-model.js';

/** What the safety policy kept from being tried. Every page of the report and the answer in a chat tell it from here. */
export interface NotTried {
  /** The actions that wanted to send something, each once. */
  actions: ReportStep[];
  /** Everything that was stopped ("POST" and the address), each once: for those actions, as a page opened, or in a flow
   * that came to the same result without it. */
  requests: string[];
  /** Where an application sends almost everything (see `SharedAddress`), by run and each once. */
  sharedAddresses: string[];
}

const WAITING = actionLabel('waitFor');

/** A flow that came to the same result although something was not sent was tried. Its own page says what is open. */
function stepsWithoutResult(run: ReportRun): ReportStep[] {
  const flows = run.flows.filter((flow) => flow.origin === 'discovered' && flowState(flow) !== 'limited');
  return [...flows.flatMap(({ steps }) => steps), ...run.unrecordedSteps].filter(
    (step) => step.notSent && !isCheck(step) && step.action !== WAITING,
  );
}

export function notTried({ runs }: ExecutionReport): NotTried {
  const actions = new Map(
    runs.flatMap(stepsWithoutResult).map((step) => [`${step.action} ${step.target ?? step.value ?? ''}`, step]),
  );
  return {
    actions: [...actions.values()],
    requests: distinctRequests(runs.flatMap(({ safety }) => safety.samples)),
    sharedAddresses: [...new Set(runs.flatMap(({ safety }) => safety.sharedAddress ?? []))],
  };
}
