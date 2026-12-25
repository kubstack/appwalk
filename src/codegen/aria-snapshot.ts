// A heading line in Playwright's accessibility snapshot, e.g. `- heading "Order confirmed" [level=1]`.
// Playwright quotes the whole key in YAML single quotes when it needs it (a ": " in the text, a nested
// child), giving `- 'heading "…" [level=1]':`. Two escape layers can therefore be in play, outer first:
//   YAML single-quoted: only a literal ' is written as '' — and only on a wrapped line;
//   the accessible name inside: written like a JSON string, so " is \" and \ is \\.
const HEADING_LINE = /-\s*('?)heading "((?:[^"\\]|\\.)*)"/;

/**
 * The accessible name of the first heading in a snapshot, exactly as the page renders it, or undefined
 * when there is no named heading or its escaping cannot be read. Undefined means "no heading assertion":
 * a wrongly decoded name would generate a test that can never pass.
 */
export function firstHeadingName(snapshot: string): string | undefined {
  const match = HEADING_LINE.exec(snapshot);
  if (!match) return undefined;
  const [, quote, escaped] = match;
  const name = quote === "'" ? escaped!.replaceAll("''", "'") : escaped!;
  try {
    return JSON.parse(`"${name}"`) as string;
  } catch {
    return undefined;
  }
}
