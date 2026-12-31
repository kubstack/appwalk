import type { EvidenceRecorder, NetworkEntry } from '../evidence/recorder.js';
import type { ToolCall } from '../providers/provider.js';
import type { ExpectationObservation, StepResult } from '../types.js';
import { pageFaultSightings, type PageFaultSighting } from '../verify/page-fault-sightings.js';
import { showsBrowserMessage } from '../browser/browser-message.js';
import { usedFramesOf } from '../browser/frame-sections.js';
import { lastStepResult } from './loop-helpers.js';
import type { FlowOutcome, LoopStep } from './loop-types.js';
import type { Persona } from './personas.js';
import { flowOrigins, hasSuccessfulStateChange } from './state-change.js';
import { hasNewSuccessLine } from './success.js';
import type { ProblemPictures } from './problem-pictures.js';
import { uncheckedCounts, type UncheckedCount } from './unchecked-counts.js';
import {
  FinalPageMarks,
  networkOfBursts,
  performedAnyAction,
  uncheckedRepeats,
  verificationModesFor,
  verifyFlow,
  type BurstRecord,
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
export function finalStateOf(steps: readonly LoopStep[]): StepResult | undefined {
  return performedAnyAction(steps) ? lastStepResult(steps) : undefined;
}

function checksIn(steps: readonly LoopStep[]): ExpectationObservation[] {
  return steps.flatMap(({ result }) => result?.expectation ?? []);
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
  /** The page after the first action that saved something in the application. */
  private firstSave: StepResult | undefined;
  private readonly startMarks: RecordMarks;
  private readonly finalPage: FinalPageMarks;
  /** Kept apart from the rest of the flow's network: see `looksLikeStability` in verification.ts. */
  private readonly bursts: BurstRecord[] = [];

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
    this.finalPage = new FinalPageMarks(start.url, this.startMarks.network, this.startMarks.runtimeErrors);
  }

  /** Keeps the traffic of a burst that ran. A failed one pressed nothing, so its traffic says nothing about duplicates. */
  burstFinished(before: RecordMarks, steps: readonly LoopStep[]): void {
    this.bursts.push({ network: this.networkSince(before), checksBefore: checksIn(steps).length });
  }

  /** The writes a burst repeated that the flow has not looked into, though the agent says that all is fine. */
  uncheckedRepeats(steps: readonly LoopStep[], outcome: FlowOutcome): string[] {
    if (outcome !== 'as_expected') return [];
    const origins = flowOrigins(this.startUrl, lastStepResult(steps)?.url ?? this.startUrl);
    return uncheckedRepeats(this.bursts, checksIn(steps), origins);
  }

  /** Whether the flow ended on a sign that its test looks for by itself: a new message of a success, or a form the browser
   * refused. Any other sign, such as an alert or a refused request, is in the test only if the agent checks it. */
  endsOnOwnSign(steps: readonly LoopStep[]): boolean {
    const snapshot = finalStateOf(steps)?.snapshot;
    return snapshot !== undefined && (showsBrowserMessage(snapshot) || hasNewSuccessLine(this.startSnapshot, snapshot));
  }

  /** The counts on the page that no check looked at since the flow saved something, though the agent says that all is
   * fine. */
  uncheckedCounts(steps: readonly LoopStep[], outcome: FlowOutcome): UncheckedCount[] {
    if (outcome !== 'as_expected' || !this.firstSave) return [];
    const start = { url: this.startUrl, snapshot: this.startSnapshot };
    return uncheckedCounts(start, steps, ({ result }) => result === this.firstSave);
  }

  /** Records where a successful action led, and whether it was the first that saved something. */
  actionFinished(result: StepResult, before: RecordMarks): void {
    this.finalPage.actionFinished(result.url, before.network, before.runtimeErrors);
    const origins = flowOrigins(this.startUrl, result.url);
    if (hasSuccessfulStateChange(this.networkSince(before), origins)) this.firstSave ??= result;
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
    if (!finalState || this.uncheckedRepeats(steps, outcome).length > 0) return false;
    return verifyFlow(verificationModesFor(mode, outcome, persona, steps), {
      flowStartUrl: this.startUrl,
      flowStartSnapshot: this.startSnapshot,
      finalUrl: finalState.url,
      finalSnapshot: finalState.snapshot,
      network: this.networkSince(this.startMarks),
      burstNetwork: networkOfBursts(this.bursts),
      snapshots: steps.flatMap((step) => (step.result?.snapshot ? [step.result.snapshot] : [])),
      usedFrames: usedFramesOf(steps.flatMap(({ result }) => result ?? [])),
      completedDownloads: steps.filter((step) => !step.error && step.result?.download).length,
      runtimeErrors: this.recorder?.runtimeErrors.slice(this.startMarks.runtimeErrors) ?? [],
      expectations: checksIn(steps),
      finalPage: this.finalPage.of(this.recorder?.network ?? [], this.recorder?.runtimeErrors ?? []),
    });
  }
}
