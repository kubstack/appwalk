import { flowOrigins, isSuccessfulStateChange } from '../agent/state-change.js';
import { onlyChecks } from '../agent/steps.js';
import type { NumbersAtFirst } from '../types.js';
import type { NamedStep } from './own-names.js';

/** The position among the steps of a flow after which it first saw the numbers of a check, or -1 for the page it started
 * on. Undefined when there are fewer actions than that. */
export function firstSeenAfter(steps: readonly NamedStep[], { after }: NumbersAtFirst): number | undefined {
  if (after === 0) return -1;
  return steps.flatMap(({ toolCall }, position) => (onlyChecks(toolCall!.name) ? [] : [position]))[after - 1];
}

/** Whether the flow saved something in these steps. Without that, nothing it did can add up in the application. */
export function savesSomething(steps: readonly NamedStep[]): boolean {
  return steps.some(({ network = [], result }) => {
    const origins = flowOrigins(result?.url ?? '', result?.url ?? '');
    return network.some((request) => isSuccessfulStateChange(request, origins));
  });
}
