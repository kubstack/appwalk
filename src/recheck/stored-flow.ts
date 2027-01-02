import { checksOf, checksOfProblem } from '../agent/flow-checks.js';
import { formatTestTitle } from '../codegen/test-title.js';
import type { EvidenceEntry } from '../evidence/log.js';
import type { DiscoveryManifestFlow } from '../execution/manifest.js';
import type { RunSecrets } from '../execution/persisted-entry.js';
import type { StoredWalk } from '../execution/stored-walk.js';
import { parameterOf, resolveCredentialReferences } from '../security/credential-references.js';
import { containsRedactedValue } from '../security/redaction.js';
import type { ExpectationObservation, StepResult } from '../types.js';
import type { ExploredPage } from '../verify/changed-data.js';
import { CreatedNumberReader, findCreatedNumbers } from '../verify/created-numbers.js';
import { withLastingLocators } from '../verify/lasting-names.js';
import { createFreshPart, fillFreshNames, mapStrings, withFreshNames, type NamedStep } from '../verify/own-names.js';
import { expectedObservations, extractActions, isRepeated, type ReplayAction } from '../verify/replay.js';
import { firstSeenAfter, savesSomething } from '../verify/saved-since.js';
import type { MoveAddress } from './address.js';

type SeenPage = Pick<StepResult, 'url' | 'snapshot'>;

/** One flow of a stored walk, ready to be repeated. What exploring kept in memory comes from the files instead. */
export interface StoredFlow {
  id: string;
  title: string;
  flow: DiscoveryManifestFlow;
  startAddress: string;
  actions: ReplayAction[];
  /** What its checks found in the walk, in order. */
  checks: ExpectationObservation[];
  /** The positions in `checks` of those that show the problem it reports. */
  problemChecks: number[];
  /** The page it started on, when the walk kept it, then the one after each of the actions. */
  pages: Array<ExploredPage | undefined>;
  freshPart: string;
  createdNumbers: CreatedNumberReader;
}

export interface FlowSource {
  walk: StoredWalk;
  /** Turns addresses of the walk into those of the application that is checked now. */
  move: MoveAddress;
  secrets: RunSecrets;
  /** The pages that earlier repetitions went through: records on them are not new. */
  repeatedPages: readonly SeenPage[];
}

export const flowIdOf = ({ runId, runFlowIndex }: DiscoveryManifestFlow): string => `${runId}-flow-${runFlowIndex + 1}`;

export const titleOf = ({ title, name }: DiscoveryManifestFlow): string => title ?? formatTestTitle(name);

export function entriesOf({ entries }: StoredWalk, { runId, runFlowIndex }: DiscoveryManifestFlow): EvidenceEntry[] {
  return entries.filter(
    (entry) => entry.runId === runId && entry.scenarioId === undefined && entry.flowIndex === runFlowIndex,
  );
}

/** Whether a step has a value that the walk did not store because it was secret. */
export function needsSecret(entries: readonly EvidenceEntry[]): boolean {
  return entries.some((entry) => isRepeated(entry) && containsRedactedValue(JSON.stringify(entry.toolCall!.input)));
}

export function storedFlow(
  flow: DiscoveryManifestFlow,
  { walk, move, secrets, repeatedPages }: FlowSource,
): StoredFlow {
  const resolve = (text: string) => resolveCredentialReferences(text, (kind) => valueOf(kind, secrets));
  const ownEntries = mapStrings(entriesOf(walk, flow), move);
  const freshPart = createFreshPart();
  const renamed = fillFreshNames(
    withLastingLocators(withFreshNames(ownEntries, flow.ownNames ?? []), moved(flow.lastingLocators ?? {}, move)),
    freshPart,
  );
  const start = { url: move(flow.startUrl), snapshot: move(flow.startSnapshot ?? '') };
  const used = new Set(flow.createdNumbers?.map(({ number }) => number));
  const numbers = findCreatedNumbers(renamed, { startUrl: start.url, startSnapshot: start.snapshot }, freshPart);
  const walkPages = walk.entries.flatMap(({ runId, result }) => (runId === flow.runId && result ? [result] : []));
  const steps = renamed.map((entry, position) => ({
    ...entry,
    toolCall: entry.toolCall && { ...entry.toolCall, input: mapStrings(entry.toolCall.input, resolve) },
    elapsedMs: elapsedBefore(renamed, position),
  }));
  const shown = checksOf(steps);
  const repeatable = steps.filter(isRepeated);
  const ofProblem = flow.finding ? checksOfProblem(steps, flow.problemChecks) : [];
  return {
    id: flowIdOf(flow),
    title: titleOf(flow),
    flow,
    startAddress: resolve(start.url),
    actions: extractActions(steps),
    checks: expectedObservations(steps.map((step) => (ofProblem.includes(step) ? asRepaired(step, repeatable) : step))),
    problemChecks: ofProblem.map((check) => shown.indexOf(check)),
    pages: [
      flow.startSnapshot === undefined ? undefined : start,
      ...ownEntries.filter(isRepeated).map(({ result, network }) => result && { ...result, network }),
    ],
    freshPart,
    createdNumbers: new CreatedNumberReader(
      numbers.filter(({ number }) => used.has(number)),
      freshPart,
      [...mapStrings(walkPages, move), ...repeatedPages],
    ),
  };
}

/** A check of a problem whose number nothing saved in the flow can have moved: once it is repaired, the number is right
 * from the start, and no change of it is to be looked for. */
function asRepaired<Step extends NamedStep>(step: Step, steps: readonly Step[]): Step {
  const { numbersAtFirst, ...expectation } = step.result!.expectation!;
  const seenAfter = numbersAtFirst && firstSeenAfter(steps, numbersAtFirst);
  if (seenAfter === undefined || savesSomething(steps.slice(seenAfter + 1, steps.indexOf(step)))) return step;
  return { ...step, result: { ...step.result!, expectation } };
}

function valueOf(kind: Parameters<typeof parameterOf>[0], secrets: RunSecrets): string | undefined {
  const parameter = parameterOf(kind);
  if (parameter !== undefined) return secrets.addressKeys?.[parameter];
  return kind === 'username' ? secrets.username : secrets.password;
}

/** How long the application had for a step, the time in which the persona decided on it included. */
function elapsedBefore(entries: readonly EvidenceEntry[], position: number): number {
  const entry = entries[position]!;
  const before = entries[position - 1];
  const elapsed = before ? Date.parse(entry.timestamp) - Date.parse(before.timestamp) : (entry.durationMs ?? 0);
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
}

function moved(locators: Record<string, string>, move: MoveAddress): Record<string, string> {
  return Object.fromEntries(Object.entries(locators).map(([whole, lasting]) => [move(whole), move(lasting)]));
}
