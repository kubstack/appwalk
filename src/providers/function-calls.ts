import type { ToolCall } from './provider.js';

/** What the Responses API (OpenAI, Grok) says of one call the model wants made. */
export interface FunctionCallItem {
  call_id?: string;
  name?: string;
  arguments?: string;
}

/** The output given for a call the program did not run. Said once, in one place, so the model reads the same thing
 * from both providers. */
const NOT_EXECUTED_OUTPUT = 'not executed: only one action is taken per turn';

/** The arguments the model wrote, as JSON text. Text that is not JSON gives an empty input rather than an error that
 * ends the run: the tool's own validation then says what is missing and the model tries again. */
export function parseToolArguments(raw: string | undefined): { input: Record<string, unknown>; malformed: boolean } {
  if (!raw) return { input: {}, malformed: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { input: parsed as Record<string, unknown>, malformed: false };
    }
  } catch {
    // Falls through to the empty input below.
  }
  return { input: {}, malformed: true };
}

/** The call to act on (the first), and the ids of the others: the server keeps the conversation, so each call it
 * recorded must be answered before the next request is accepted. */
export function chooseToolCall(
  calls: FunctionCallItem[],
): { toolCall: ToolCall; malformed: boolean; unanswered: string[] } | undefined {
  const [first, ...others] = calls;
  if (!first) return undefined;
  const { input, malformed } = parseToolArguments(first.arguments);
  return {
    toolCall: { id: first.call_id ?? '', name: first.name ?? '', input },
    malformed,
    unanswered: others.map((call) => call.call_id ?? '').filter(Boolean),
  };
}

/** The request items that answer calls which were not run. */
export function unansweredCallOutputs(
  ids: string[],
): Array<{ type: 'function_call_output'; call_id: string; output: string }> {
  return ids.map((id) => ({ type: 'function_call_output' as const, call_id: id, output: NOT_EXECUTED_OUTPUT }));
}
