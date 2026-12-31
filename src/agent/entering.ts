import type { ToolCall } from '../providers/provider.js';

/**
 * Whether an action puts something of the agent's own into the page: a text or a file. A click, a choice the page
 * offers, or a key that writes nothing does not.
 */
export function entersData({ name, input }: Pick<ToolCall, 'name' | 'input'>): boolean {
  if (name === 'fill' || name === 'uploadFile') return true;
  if (name === 'handleDialog') return input.text !== undefined;
  return (name === 'pressKey' || name === 'burst') && writesText(input.key);
}

/** `a` and `Shift+A` write a letter; `Enter`, `Control+a` and `ArrowDown` do not. */
function writesText(key: unknown): boolean {
  return typeof key === 'string' && /^(?:Shift\+)?(?:.|Key[A-Z]|Digit\d)$/su.test(key);
}
