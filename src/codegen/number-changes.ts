import { checksOf, checksOfProblem } from '../agent/flow-checks.js';
import { flowOrigins, isSuccessfulStateChange } from '../agent/state-change.js';
import { onlyChecks } from '../agent/steps.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { checkedNumbers, expectedChange, type CheckedNumbers } from '../verify/checked-numbers.js';
import { escapeJsString, toLocatorExpression } from './locator.js';
import type { FlowEntries } from './suite-types.js';

/**
 * A number that a flow changes is another one when its test runs, so the test reads it before the change and looks for
 * the change. The replay has told which checks those are. The check of a problem did not hold there either and tells
 * nothing about it, so its test takes the change or the number itself for right.
 */
export interface NumberChanges {
  /** The lines that read the numbers after the step at this position, or before the first one for -1. */
  readAfter(position: number): string[];
  /** The line that checks the change, or undefined for a check that is made as it is. */
  statementOf(entry: EvidenceEntry): string | undefined;
}

interface NumberChange {
  entry: EvidenceEntry;
  checked: CheckedNumbers;
  change: number[];
  /** The position of the step after which the flow first saw the numbers. */
  seenAfter: number;
  variable: string;
}

export function numberChangesOf(flow: FlowEntries, toolCalls: readonly EvidenceEntry[]): NumberChanges {
  const changes = findChanges(flow, toolCalls);
  return {
    readAfter: (position) =>
      changes.filter(({ seenAfter }) => seenAfter === position).map((change) => readStatement(change)),
    statementOf: (entry) => {
      const change = changes.find((candidate) => candidate.entry === entry);
      return change && checkStatement(change);
    },
  };
}

/** Whether the test of a flow looks for a change of numbers. */
export function checksNumberChanges(flow: FlowEntries): boolean {
  return findChanges(flow, flow.entries.filter(isStep)).length > 0;
}

/** Whether the test of a flow repeats this entry: a browser action or a check that worked. */
export function isStep({ toolCall, error }: EvidenceEntry): boolean {
  return toolCall !== undefined && !error && toolCall.name !== 'flowComplete';
}

function findChanges(flow: FlowEntries, toolCalls: readonly EvidenceEntry[]): NumberChange[] {
  // Captured responses hold the same numbers every time.
  if (flow.origin === 'derived') return [];
  const checks = checksOf(toolCalls);
  const actions = toolCalls.flatMap(({ toolCall }, position) => (onlyChecks(toolCall!.name) ? [] : [position]));
  const ofProblem = flow.reportsProblem ? checksOfProblem(toolCalls, flow.problemChecks) : [];
  const repeated = (flow.changeChecks ?? []).flatMap((number) => checks[number - 1] ?? []);
  return [...repeated, ...ofProblem].flatMap((entry) => {
    const observation = entry.result!.expectation!;
    const { numbersAtFirst } = observation;
    const checked = checkedNumbers(observation);
    const change = expectedChange(observation, numbersAtFirst);
    if (!numbersAtFirst || !checked || !change) return [];
    const seenAfter = numbersAtFirst.after === 0 ? -1 : actions[numbersAtFirst.after - 1];
    if (seenAfter === undefined) return [];
    if (ofProblem.includes(entry) && !savesSomething(toolCalls.slice(seenAfter + 1, toolCalls.indexOf(entry))))
      return [];
    const number = checks.indexOf(entry) + 1;
    return [{ entry, checked, change, seenAfter, variable: `numbers${number}` }];
  });
}

/** Without that, nothing the flow did can add up in the application. */
function savesSomething(steps: readonly EvidenceEntry[]): boolean {
  return steps.some(({ network, result }) => {
    const origins = flowOrigins(result?.url ?? '', result?.url ?? '');
    return network.some((request) => isSuccessfulStateChange(request, origins));
  });
}

function readStatement({ checked, variable }: NumberChange): string {
  const { locator, pattern, inName } = checked;
  const source =
    pattern === undefined ? '' : `, { pattern: '${escapeJsString(pattern)}'${inName ? ', inName: true' : ''} }`;
  return `const ${variable} = await NumberChange.from(${toLocatorExpression(locator)}${source});`;
}

function checkStatement({ entry, checked, change, variable }: NumberChange): string {
  const orExactly = entry.result!.expectation!.status === 'violated' ? `, [${checked.expected.join(', ')}]` : '';
  return `await ${variable}.expectBy(${toLocatorExpression(checked.locator)}, [${change.join(', ')}]${orExactly});`;
}
