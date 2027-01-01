import type { PageFaultSighting } from '../verify/page-fault-sightings.js';
import type { BlockedRequest } from '../safety/guard.js';
import type { FlowEntries } from '../codegen/suite-types.js';
import type { ResponseVariant } from '../response/variants.js';
import type { RuntimeErrorEntry } from '../evidence/recorder.js';

export interface FlowFinding {
  flowIndex: number;
  status: 'confirmed' | 'suspected';
  /** Set for a faulty page, which has a name of its own. The problem of a flow goes by the title of the flow. */
  title?: string;
  summary: string;
  failure?: string;
}

/** A faulty page that a flow and its replay came across, whatever the flow was about. */
export interface ConfirmedPageFault {
  flowIndex: number;
  sighting: PageFaultSighting;
  /** What the persona said about it, when this fault is the problem it reported. */
  reported?: string;
}

/**
 * What groups a base flow with the response variants derived from it, so they share one captured set of fixtures.
 * It names the flow by its run and its position in the run, which `run` knows while it explores and a discovery
 * manifest records for every flow, so both ways of generating group flows identically.
 */
export function fixtureBaseId(runId: string, runFlowIndex: number): string {
  return `${runId}-flow-${runFlowIndex + 1}`;
}

/** Names one sign-in of a run, by its number: a run signs in again when its session does not last for the next flow. */
export function signInName(runId: string, number: number): string {
  return `${runId}-sign-in-${number}`;
}

/**
 * The start URL a generated test navigates to before its flow, or none when the flow starts where the test's own
 * setup already lands. The first flow of a run starts on the run's entry page (the setup's navigation or login);
 * every later flow starts from the page the first one began on, which the test has to open itself. The rule is the
 * flow's position within its run, never within the whole execution, so `run` and `generate` cannot disagree on it.
 * A login on a page of its own (`loginUrl`) lands somewhere else than on the entry page, so there every flow has one.
 */
export function codegenStartUrl(runFlowIndex: number, startUrl: string, loginUrl?: string): string | undefined {
  return runFlowIndex === 0 && !loginUrl ? undefined : startUrl;
}

export interface ConfirmedFlow extends FlowEntries {
  origin: 'discovered' | 'derived';
  sourceFlowIndex?: number;
  scenarioId?: string;
  responseVariant?: ResponseVariant;
}

export interface SafetyEvent extends BlockedRequest {
  phase: 'exploration' | 'replay';
}

export interface RuntimeErrorPhaseEntry {
  error: RuntimeErrorEntry;
  phase: 'exploration' | 'replay';
  flowIndex?: number;
}
