import { isFileCheck } from '../expectation-matchers.js';
import { showsBrowserMessage } from '../browser/browser-message.js';
import { pageFaultsOf } from '../browser/page-faults.js';
import { withOnlyFrames } from '../browser/frame-sections.js';
import { CONTENT_OVERFLOWS, leavesOutElements } from '../browser/snapshot.js';
import type { NetworkEntry, RuntimeErrorEntry } from '../evidence/recorder.js';
import { hasNewSuccessLine, looksLikeSuccessBySnapshot, looksLikeSuccessByUrl } from './success.js';
import { flowOrigins, hasSuccessfulStateChange, isFlowRequest, repeatedWrites } from './state-change.js';
import type { FlowOutcome } from './loop-types.js';
import type { Persona } from './personas.js';
import type { ExpectationAssertion, ExpectationObservation } from '../types.js';

export type VerificationMode =
  | 'completion'
  | 'rejection'
  | 'preservation'
  | 'stability'
  | 'recovery'
  | 'consistency'
  | 'visual'
  | 'removal'
  /** Never a persona's own: these two are added by `verificationModesFor`. */
  | 'checked'
  | 'contradicted';

export interface VerificationContext {
  flowStartUrl: string;
  flowStartSnapshot: string;
  finalUrl: string;
  finalSnapshot: string;
  network: NetworkEntry[];
  /** Network activity captured specifically during this flow's `burst` tool-call step(s) — the one action
   * `stability` mode actually tests. Undefined means no burst ran in the flow; an empty list means one ran
   * and caused no requests. The two are different: only the second is evidence of anything. */
  burstNetwork?: NetworkEntry[];
  /** Snapshots captured after real actions in this flow, used for objective layout signals. */
  snapshots?: string[];
  /** Runtime failures observed during this flow, including transport failures without HTTP status. */
  runtimeErrors?: RuntimeErrorEntry[];
  /** Concrete signals checked by verifyExpectation during this flow. */
  expectations?: ExpectationObservation[];
  /** The iframes the flow did something in or checked (`StepResult.usedFrame`). What the others show, such as an
   * advertisement, says nothing about it. */
  usedFrames?: readonly string[];
  /** Downloads in this flow that produced a file with content. */
  completedDownloads?: number;
  /** The network activity and runtime failures since the flow reached the page it ended on (see `FinalPageMarks`). */
  finalPage: { network: NetworkEntry[]; runtimeErrors: RuntimeErrorEntry[] };
}

/**
 * Tracks where the page a flow ended on begins in the recorder's network and runtime-error records: at the last
 * action that left the flow on another address than the one before it, counting that action's own requests (the
 * refused navigation, or the request that redirected it). A flow can try several pages in turn, and what happened on
 * one it moved on from says nothing about the one it ended on.
 */
export class FinalPageMarks {
  private url: string;
  private networkStart: number;
  private runtimeErrorStart: number;

  constructor(flowStartUrl: string, networkStart: number, runtimeErrorStart: number) {
    this.url = flowStartUrl;
    this.networkStart = networkStart;
    this.runtimeErrorStart = runtimeErrorStart;
  }

  /** Records a finished action: the address it left the flow on, and the record lengths from before it ran. */
  actionFinished(url: string, networkBefore: number, runtimeErrorsBefore: number): void {
    if (url === this.url) return;
    this.url = url;
    this.networkStart = networkBefore;
    this.runtimeErrorStart = runtimeErrorsBefore;
  }

  of(network: readonly NetworkEntry[], runtimeErrors: readonly RuntimeErrorEntry[]): VerificationContext['finalPage'] {
    return { network: network.slice(this.networkStart), runtimeErrors: runtimeErrors.slice(this.runtimeErrorStart) };
  }
}

// Confirmed against real Playwright ariaSnapshot output (not guessed): role="alert" renders as
// "- alert: <text>", aria-invalid="true" renders as a "[invalid]" suffix on the field's own line.
const ALERT_PATTERN = /-\s*alert:/i;
const INVALID_FIELD_PATTERN = /\[invalid\]/i;
const CONSISTENCY_ASSERTIONS = new Set(['containsText', 'value', 'count', 'checked', 'unchecked']);
function hasExplicitMetExpectation(ctx: VerificationContext): boolean {
  return ctx.expectations?.some((expectation) => expectation.status === 'met') ?? false;
}

// An assertion that "passes" by confirming a locator/value/URL is *present* — as opposed to
// hidden/unchecked/disabled, which pass by confirming something is *absent*.
const AFFIRMATIVE_ASSERTIONS = new Set<ExpectationAssertion>([
  'visible',
  'appeared',
  'stayed',
  'checked',
  'enabled',
  'containsText',
  'urlContains',
  'urlEquals',
  'value',
  'fitsWidth',
  'lacksFault',
  'keepsFocus',
  'dialogSaid',
  'fileContains',
]);

function expectationLooksLikeSuccessSignal(expectation: ExpectationObservation): boolean {
  const checkedText = [expectation.locator, expectation.value].filter(Boolean).join(' ');
  return looksLikeSuccessBySnapshot(checkedText) || looksLikeSuccessByUrl(checkedText);
}

// What a met affirmative check has to confirm to show the outcome these modes look for. A check that merely
// passed (a heading is visible) says nothing about it: "Cart" being visible is not evidence that an item
// was removed or that a hostile value was rejected.
const REJECTION_TEXT =
  /\b(alert|invalid|errors?|required|failed|failures?|cannot|can't|unable|not (allowed|valid|permitted|accepted|supported|available)|denied|forbidden|unauthori[sz]ed|incorrect|rejected|too (long|short|large|small|many|few)|must (be|not|contain|have)|please (enter|provide|select|choose|fill))\b/i;
const REMOVAL_TEXT =
  /\b(removed|deleted|cancell?ed|emptied|empty|no (items?|results?|orders?|entries|records?)|nothing)\b/i;

/**
 * A met expectation only counts as evidence that something did *not* go through normally
 * (rejection, removal) if what it actually confirmed points that way — not just that some check
 * happened to pass. `verifyExpectation` reports "met" whenever its mechanical check passes, with no
 * idea which direction that supports.
 *
 * - An absence check (hidden/unchecked/disabled, a count) confirms something is *gone*, which is
 *   what both modes want. The tool itself only reports a locator absent if it was seen before.
 * - An affirmative check (visible/containsText/...) confirms something is *there*. It counts only
 *   if the text it confirmed is an error or rejection message (rejection) or a removal or empty-state
 *   message (removal); confirming a success message proves the opposite, and confirming anything else
 *   proves nothing.
 *
 * `preservation` asks the reverse question (did nothing consequential land?), so for it any met check
 * counts unless it confirms a success signal is present.
 */
function metExpectationSupportsNegativeOutcome(expectation: ExpectationObservation, mode: VerificationMode): boolean {
  if (expectation.status !== 'met') return false;
  if (!AFFIRMATIVE_ASSERTIONS.has(expectation.assertion)) return true;
  if (expectationLooksLikeSuccessSignal(expectation)) return false;
  if (mode === 'preservation') return true;
  const checkedText = [expectation.locator, expectation.value].filter(Boolean).join(' ');
  return (mode === 'removal' ? REMOVAL_TEXT : REJECTION_TEXT).test(checkedText);
}

function hasMetSuccessConfirmation(ctx: VerificationContext): boolean {
  return (
    ctx.expectations?.some(
      (expectation) =>
        expectation.status === 'met' &&
        AFFIRMATIVE_ASSERTIONS.has(expectation.assertion) &&
        expectationLooksLikeSuccessSignal(expectation),
    ) ?? false
  );
}

function hasMetExpectationSupportingNegativeOutcome(ctx: VerificationContext, mode: VerificationMode): boolean {
  return ctx.expectations?.some((expectation) => metExpectationSupportsNegativeOutcome(expectation, mode)) ?? false;
}

function hasObservableChange(ctx: VerificationContext): boolean {
  return ctx.finalUrl !== ctx.flowStartUrl || ctx.finalSnapshot !== ctx.flowStartSnapshot;
}

function hasExplicitConsistencyExpectation(ctx: VerificationContext): boolean {
  return (
    ctx.expectations?.some(
      (expectation) => expectation.status === 'met' && CONSISTENCY_ASSERTIONS.has(expectation.assertion),
    ) ?? false
  );
}

const isWide = (snapshot: string): boolean => pageFaultsOf(snapshot).some(({ fault }) => fault === 'wide');

function hasNewVisualSignal(ctx: VerificationContext): boolean {
  const observed = [...(ctx.snapshots ?? []), ctx.finalSnapshot];
  if (!isWide(ctx.flowStartSnapshot) && observed.some(isWide)) return true;
  // On a page with more elements than are listed, one that was there all along can be listed only later.
  if (leavesOutElements(ctx.flowStartSnapshot)) return false;
  const initial = new Set(ctx.flowStartSnapshot.split('\n'));
  return observed
    .flatMap((snapshot) => snapshot.split('\n'))
    .some((line) => line.includes(CONTENT_OVERFLOWS) && !initial.has(line));
}

/** The origins whose requests say something about this flow (see `isFlowRequest`). */
function originsOf(ctx: VerificationContext): Set<string> {
  return flowOrigins(ctx.flowStartUrl, ctx.finalUrl);
}

function hasFailedRequest(
  ctx: VerificationContext,
  { network, runtimeErrors }: { network: readonly NetworkEntry[]; runtimeErrors?: readonly RuntimeErrorEntry[] },
): boolean {
  const origins = originsOf(ctx);
  const httpFailure = network.some(
    (entry) =>
      !entry.foreignPage && entry.status !== undefined && entry.status >= 400 && isFlowRequest(entry.url, origins),
  );
  const transportFailure =
    runtimeErrors?.some(
      (error) =>
        error.kind === 'request_failed' &&
        !error.lifecycle &&
        !error.safetyRelated &&
        !error.foreignPage &&
        (error.url === undefined || isFlowRequest(error.url, origins)),
    ) ?? false;
  return httpFailure || transportFailure;
}

/** One `burst` of a flow: what it sent, and how many checks the flow had made before it. */
export interface BurstRecord {
  network: readonly NetworkEntry[];
  checksBefore: number;
}

/** What all bursts of a flow sent, or undefined when none ran. */
export function networkOfBursts(bursts: readonly BurstRecord[]): NetworkEntry[] | undefined {
  return bursts.length === 0 ? undefined : bursts.flatMap(({ network }) => network);
}

/** Whether a check that held says how much of something there is or in which state it ended. That a message is shown
 * says only that the action went through, not how many times. */
function tellsAmount({ status, assertion, value }: ExpectationObservation): boolean {
  if (status !== 'met' || !CONSISTENCY_ASSERTIONS.has(assertion)) return false;
  return assertion !== 'containsText' || /\d/.test(value ?? '');
}

/**
 * The writes that a burst repeated and no check after it looked into. Whether five of them are right cannot be told from
 * the requests: a "+" button is meant to send each one, an order is not. So a flow that is said to be fine has to show it.
 */
export function uncheckedRepeats(
  bursts: readonly BurstRecord[],
  checks: readonly ExpectationObservation[],
  origins: ReadonlySet<string>,
): string[] {
  const unchecked = bursts.flatMap(({ network, checksBefore }) =>
    checks.slice(checksBefore).some(tellsAmount) ? [] : repeatedWrites(network, origins),
  );
  return [...new Set(unchecked)];
}

// A generic verifier cannot know which object was removed. Removal therefore needs an explicit
// observable expectation such as a hidden target, zero count, or confirmed completion URL.
function looksLikeRemoval(ctx: VerificationContext): boolean {
  return hasMetExpectationSupportingNegativeOutcome(ctx, 'removal');
}

function hasNewMatchingLine(
  before: string,
  after: string,
  pattern: RegExp,
  excluded: (line: string) => boolean = () => false,
): boolean {
  const beforeLines = new Set(
    before
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  );
  return after
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .some((line) => pattern.test(line) && !excluded(line) && !beforeLines.has(line));
}

// role="alert"/aria-invalid don't catch every error UI, so new content since flow start is a fallback —
// URL-independent, since a rejection can land back on the same page or on a different one entirely.
// The success check below excludes URL matching on purpose: a block page's own URL can coincidentally
// contain a success-looking word, so only network/snapshot signals count as corroborating evidence.
// Imperfect: an acceptance with unrecognized wording can still slip through.
function looksLikeRejection(ctx: VerificationContext): boolean {
  if (hasMetExpectationSupportingNegativeOutcome(ctx, 'rejection')) return true;
  // The agent's own passing check of a success message says the input went through. It outweighs an error marker on
  // the page, which can be left over from an earlier attempt in the same flow.
  if (hasMetSuccessConfirmation(ctx)) return false;
  // The browser itself stopped the form the flow ended on.
  if (showsBrowserMessage(ctx.finalSnapshot)) return true;
  const newAlertOrInvalidMarker =
    // A success toast ("Item added to cart") is announced as an alert too; it says the input was accepted.
    hasNewMatchingLine(ctx.flowStartSnapshot, ctx.finalSnapshot, ALERT_PATTERN, looksLikeSuccessBySnapshot) ||
    hasNewMatchingLine(ctx.flowStartSnapshot, ctx.finalSnapshot, INVALID_FIELD_PATTERN);
  if (newAlertOrInvalidMarker) return true;
  return (
    hasObservableChange(ctx) &&
    // Refused on the page the flow ended on, not on one it tried before and moved on from.
    hasFailedRequest(ctx, ctx.finalPage) &&
    !hasSuccessfulStateChange(ctx.network, originsOf(ctx)) &&
    !looksLikeSuccessBySnapshot(ctx.finalSnapshot)
  );
}

// Preservation says the application protected something: a decisive action was backed out of, or a conflicting
// save was caught. No amount of network or page evidence can say that without knowing which action was the
// decisive one — a flow can make *setup* writes on the way (Della adding cart items), and an application can
// confirm an order in words Appwalk does not recognise. So, like removal, it needs the agent's own met
// expectation (the confirm button is still there, the item is still listed, a conflict warning is shown), and
// it is withdrawn if the flow nevertheless ended on a recognised success signal.
function looksLikePreservation(ctx: VerificationContext): boolean {
  return hasMetExpectationSupportingNegativeOutcome(ctx, 'preservation') && !reachedSuccessSignal(ctx);
}

// Scoped to the burst step(s) themselves, not the whole flow: `stability` mode only ever tests
// whether one rapid repeated action produced a duplicate backend effect (riley's whole premise —
// `coreActionTypes: ['burst']`). Real evidence showed two distinct false-positive shapes from
// using the whole flow's network instead: a separate, deliberate earlier action against the same
// endpoint (an explicit "add to cart" click well before the burst) miscounted as a second copy of
// the burst's own effect; and a same-origin session-refresh call fired by an unrelated page
// reload/navigation earlier in the flow, nothing to do with the tested click at all. Restricting
// the check to the burst step's own network keeps the true-positive case intact — a genuinely
// undebounced button firing 5 real backend calls from one 5x burst still shows up, since all 5
// calls happen inside that same step.
//
// Without a burst there is nothing stressed to call stable, so the mode is not satisfied. Treating "no burst"
// as "no duplicates" would verify any flow that merely lists this mode — a persona that never bursts would
// be verified whatever else happened, or didn't.
function looksLikeStability(ctx: VerificationContext): boolean {
  return ctx.burstNetwork !== undefined && repeatedWrites(ctx.burstNetwork, originsOf(ctx)).length === 0;
}

function looksLikeRecovery(ctx: VerificationContext): boolean {
  // A failure anywhere in the flow, since recovering from it is the point.
  return hasFailedRequest(ctx, ctx) && looksLikeCompletion(ctx);
}

/** The flow ended on a success signal it did not start on (a confirmation URL or message). */
function reachedSuccessSignal(ctx: VerificationContext): boolean {
  if (!hasObservableChange(ctx)) return false;
  const newSuccessUrl = ctx.finalUrl !== ctx.flowStartUrl && looksLikeSuccessByUrl(ctx.finalUrl);
  const newSuccessSnapshot = hasNewSuccessLine(ctx.flowStartSnapshot, ctx.finalSnapshot);
  return newSuccessUrl || newSuccessSnapshot;
}

/** A download that produced a file with content is a finished outcome on any site, whatever the page says. */
function looksLikeCompletion(ctx: VerificationContext): boolean {
  return hasExplicitMetExpectation(ctx) || reachedSuccessSignal(ctx) || (ctx.completedDownloads ?? 0) > 0;
}

/** Whether a met check shows something the flow brought about: what it read was not on the page the flow started on. */
function showsSomethingNew(expectation: ExpectationObservation, ctx: VerificationContext): boolean {
  if (expectation.status !== 'met') return false;
  const { assertion, locator, value, expectedCount, matchedText } = expectation;
  if (assertion === 'urlContains' || assertion === 'urlEquals') return !ctx.flowStartUrl.includes(value ?? '');
  // The numbers moved from what the flow first saw.
  if (expectation.asChange) return true;
  // The flow made the file, and the tool reports a text as left out only when another file of the flow has it.
  if (isFileCheck(assertion)) return true;
  // The tool reports an element as gone only when the flow saw it before.
  if (assertion === 'hidden' || (assertion === 'count' && expectedCount === 0)) return true;
  const read = value ? [value] : (matchedText ?? []).flatMap((text) => text.split('\n'));
  const texts = read.map((text) => text.trim()).filter(Boolean);
  if (texts.length === 0) texts.push(/"([^"]+)"/.exec(locator ?? '')?.[1] ?? '');
  return texts.some((text) => text !== '' && !ctx.flowStartSnapshot.includes(text));
}

/**
 * The modes a completed flow is verified by, in discovery and in replay alike. A persona's mode recognizes its outcome
 * by the words of the page ("removed", "denied"), which no list of words can do for every application and language. So
 * when the agent judged that the application behaved as it should, a check it recorded of something new counts too.
 * Not for the two modes that must not take the agent's word: that nothing was committed, and that a failure happened.
 *
 * When the agent reported a problem, a check that failed is what shows it. For a challenge persona such a flow stays
 * unverified, as that is what makes it a finding to confirm.
 *
 * When the agent says that it tested nothing, no mode applies: what the page shows by itself, such as a failed request
 * that looks like a refusal, does not make a result of it.
 *
 * A flow in which the persona's defining action was not performed says nothing about what the persona is for, so its own
 * modes do not apply. What such a flow checked by itself still counts, as in any other flow.
 */
export function verificationModesFor(
  mode: VerificationMode | VerificationMode[],
  outcome: FlowOutcome,
  persona: Pick<Persona, 'intent' | 'coreActionTypes'> | undefined,
  steps: ReadonlyArray<{ toolCall?: { name: string }; error?: string }>,
): VerificationMode[] {
  if (outcome === 'not_tested') return [];
  const modes = performedCoreAction(persona?.coreActionTypes, steps) ? [mode].flat() : [];
  if (outcome === 'problem') return persona?.intent === 'challenge' ? modes : [...modes, 'contradicted'];
  const takesNoWord = modes.some((candidate) => candidate === 'preservation' || candidate === 'recovery');
  return outcome === 'as_expected' && !takesNoWord ? [...modes, 'checked'] : modes;
}

/** Consistency uses explicit value/state assertions; visual uses those assertions or a new,
 * objective layout signal. Neither mode claims to perform generic business-value or pixel diffing. */
function verifySingle(mode: VerificationMode, ctx: VerificationContext): boolean {
  switch (mode) {
    case 'rejection':
      return looksLikeRejection(ctx);
    case 'preservation':
      return looksLikePreservation(ctx);
    case 'stability':
      return looksLikeStability(ctx);
    case 'recovery':
      return looksLikeRecovery(ctx);
    case 'removal':
      return looksLikeRemoval(ctx);
    case 'completion':
      return looksLikeCompletion(ctx);
    case 'consistency':
      return hasExplicitConsistencyExpectation(ctx);
    case 'checked':
      return ctx.expectations?.some((expectation) => showsSomethingNew(expectation, ctx)) ?? false;
    case 'contradicted':
      return ctx.expectations?.some((expectation) => expectation.status === 'violated') ?? false;
    case 'visual':
      return hasExplicitMetExpectation(ctx) || hasNewVisualSignal(ctx);
    default:
      return false;
  }
}

/**
 * Whether any action in these steps succeeded. A flow in which none did has nothing to verify, whatever the
 * mode: "nothing changed" (preservation) and "nothing went wrong" hold trivially for a flow that never did
 * anything. Ending the flow is not an action. Used both when a flow is discovered and when flows are chosen
 * for replay.
 */
export function performedAnyAction(steps: ReadonlyArray<{ toolCall?: { name: string }; error?: string }>): boolean {
  return steps.some((step) => step.toolCall && !step.error && step.toolCall.name !== 'flowComplete');
}

/**
 * Whether a persona's defining action (`coreActionTypes`) was actually performed in these steps. An attempt
 * that failed is not the action: otherwise a flow in which the persona never touched anything is judged as
 * if it had. A persona without a defining action has no requirement. The one definition used both when a
 * flow is discovered and when it is chosen for replay.
 */
export function performedCoreAction(
  coreActionTypes: readonly string[] | undefined,
  steps: ReadonlyArray<{ toolCall?: { name: string }; error?: string }>,
): boolean {
  if (!coreActionTypes) return true;
  return steps.some((step) => step.toolCall && !step.error && coreActionTypes.includes(step.toolCall.name));
}

/** A persona can name more than one mode when a single flow can legitimately end in more than one
 * valid shape (e.g. a backtracker either genuinely finishes the flow, or proves an interruption
 * changed nothing) — treated as OR, not AND: satisfying any one named mode is enough. Most modes'
 * own conditions are mutually exclusive by construction (`completion` requires a state change,
 * `preservation` requires none), so AND across them would reject everything. */
export function verifyFlow(mode: VerificationMode | VerificationMode[], ctx: VerificationContext): boolean {
  const modes = Array.isArray(mode) ? mode : [mode];
  const relevant = (snapshot: string): string => withOnlyFrames(snapshot, ctx.usedFrames ?? []);
  const seen: VerificationContext = {
    ...ctx,
    flowStartSnapshot: relevant(ctx.flowStartSnapshot),
    finalSnapshot: relevant(ctx.finalSnapshot),
    snapshots: ctx.snapshots?.map(relevant),
  };
  return modes.some((m) => verifySingle(m, seen));
}
