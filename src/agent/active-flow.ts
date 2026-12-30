import type { EvidenceRecorder, NetworkEntry } from '../evidence/recorder.js';
import type { ToolCall } from '../providers/provider.js';
import type { StepResult } from '../types.js';
import { pageFaultSightings, type PageFaultSighting } from '../verify/page-fault-sightings.js';
import { CreatedNumbers } from './created-numbers.js';
import { lastStepResult } from './loop-helpers.js';
import type { FlowOutcome, LoopStep } from './loop-types.js';
import type { Persona } from './personas.js';
import type { ProblemPictures } from './problem-pictures.js';
import { flowOrigins, isSuccessfulStateChange } from './state-change.js';
import {
  FinalPageMarks,
  performedAnyAction,
  verificationModesFor,
  verifyFlow,
  type VerificationMode,
} from './verification.js';

/** How long the records of the browser were at some point, to tell later what was added since. */
export interface RecordMarks {
  network: number;
  runtimeErrors: number;
}

export function markRecords(recorder: EvidenceRecorder | undefined): RecordMarks {
  return { network: recorder?.network.length ?? 0, runtimeErrors: recorder?.runtimeErrors.length ?? 0 };
}

/**
 * The state a flow's last action left. A flow in which no action succeeded has none and nothing to verify — otherwise
 * `preservation` mode (Blake, Della) would pass it as "nothing changed" when really nothing was done.
 */
export function finalStateOf(steps: LoopStep[]): StepResult | undefined {
  return performedAnyAction(steps) ? lastStepResult(steps) : undefined;
}

/** The `flowComplete` call that ends a flow, with its checked input. */
export interface FlowEnding {
  toolCall: ToolCall;
  input: Record<string, unknown>;
}

/** The flow being explored: where it started and what its actions caused. Every flow gets a new one. */
export class ActiveFlow {
  readonly startUrl: string;
  readonly startSnapshot: string;
  /** How the agent ended the flow, once it was sent back for the check it lacked or for what shows its problem. Only a
   * check still belongs to it. */
  ending: FlowEnding | undefined;
  /** Whether the agent was asked what shows the problem it reports. */
  askedAboutProblem = false;
  /** Steps taken for that check after the action budget was spent. */
  checkStepsBeyondBudget = 0;
  /** Whether the agent was told, as it ended the exploration, that this flow is not recorded. */
  askedToReport = false;
  private readonly startMarks: RecordMarks;
  private readonly createdNumbers: CreatedNumbers;
  private readonly finalPage: FinalPageMarks;
  /** Network activity of this flow's `burst` steps alone — see `looksLikeStability` in verification.ts for why the
   * `stability` mode needs this narrower scope instead of the whole flow's network. */
  private burstNetwork: NetworkEntry[] | undefined;

  constructor(
    readonly index: number,
    start: StepResult,
    /** The address of that page as it is, secrets included. */
    readonly startAddress: string,
    /** Where this flow's steps begin in the history. */
    readonly startIndex: number,
    /** How much of the action budget was spent before this flow. */
    readonly actionsBefore: number,
    private readonly recorder: EvidenceRecorder | undefined,
    readonly pictures: ProblemPictures,
  ) {
    this.startUrl = start.url;
    this.startSnapshot = start.snapshot;
    this.startMarks = markRecords(recorder);
    this.createdNumbers = new CreatedNumbers(start.snapshot);
    this.finalPage = new FinalPageMarks(start.url, this.startMarks.network, this.startMarks.runtimeErrors);
  }

  /** Keeps the traffic of a burst that ran. A failed one pressed nothing, so its traffic says nothing about duplicates. */
  burstFinished(before: RecordMarks): void {
    this.burstNetwork = (this.burstNetwork ?? []).concat(this.networkSince(before));
  }

  /** Records what a successful action did. Returns the created records its target names, by the number they got. */
  actionFinished(target: string, result: StepResult, before: RecordMarks): string[] {
    this.finalPage.actionFinished(result.url, before.network, before.runtimeErrors);
    const origins = flowOrigins(this.startUrl, result.url);
    const wrote = this.networkSince(before).some((entry) => isSuccessfulStateChange(entry, origins));
    const named = this.createdNumbers.namedIn(target);
    this.createdNumbers.observe(result.snapshot, wrote);
    return named;
  }

  /** What Appwalk itself announced about the pages of the flow. */
  pageFaults(steps: readonly LoopStep[]): PageFaultSighting[] {
    const pages = steps.flatMap(({ result }) => (result ? [result] : []));
    return pageFaultSightings({ url: this.startUrl, snapshot: this.startSnapshot }, pages);
  }

  networkSince(before: RecordMarks): NetworkEntry[] {
    return this.recorder?.network.slice(before.network) ?? [];
  }

  /**
   * Whether the flow's steps satisfy the persona. State is read from the last *real* action, not from a capture taken
   * when the agent ends the flow — the gap between them is a full LLM round-trip of real wall-clock time, long enough
   * for a delayed client-side redirect/effect to complete and silently erase signal (e.g. an inline error message)
   * that was genuinely present right after the action itself.
   */
  verify(
    steps: LoopStep[],
    outcome: FlowOutcome,
    persona: Persona | undefined,
    mode: VerificationMode | VerificationMode[],
  ): boolean {
    const finalState = finalStateOf(steps);
    if (!finalState) return false;
    return verifyFlow(verificationModesFor(mode, outcome, persona, steps), {
      flowStartUrl: this.startUrl,
      flowStartSnapshot: this.startSnapshot,
      finalUrl: finalState.url,
      finalSnapshot: finalState.snapshot,
      network: this.networkSince(this.startMarks),
      burstNetwork: this.burstNetwork,
      snapshots: steps.flatMap((step) => (step.result?.snapshot ? [step.result.snapshot] : [])),
      completedDownloads: steps.filter((step) => !step.error && step.result?.download).length,
      runtimeErrors: this.recorder?.runtimeErrors.slice(this.startMarks.runtimeErrors) ?? [],
      expectations: steps.flatMap((step) => (step.result?.expectation ? [step.result.expectation] : [])),
      finalPage: this.finalPage.of(this.recorder?.network ?? [], this.recorder?.runtimeErrors ?? []),
    });
  }
}
