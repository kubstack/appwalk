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

// One line of the tree: an optional YAML single-quoted wrapper around `role "name" [attributes]`, then an optional
// `: text` value. The value is plain, or YAML-quoted when it needs to be.
const TREE_LINE = /^-\s*('?)([a-z][\w-]*)(?: "((?:[^"\\]|\\.)*)")?((?: \[[^\]]*\])*)\1(?::\s*(.*))?$/;

function yamlScalar(value: string): string | undefined {
  try {
    if (value.startsWith('"')) return JSON.parse(value) as string;
    if (value.startsWith("'")) return value.endsWith("'") ? value.slice(1, -1).replaceAll("''", "'") : undefined;
    return value;
  } catch {
    return undefined;
  }
}

/**
 * The text a reader sees for one line of the accessibility tree: its value (`- status: Saved`) or else its accessible
 * name (`- heading "Order confirmed" [level=1]`). Undefined when the line carries neither or cannot be decoded.
 */
export function treeLineText(line: string): string | undefined {
  const match = TREE_LINE.exec(line.trim());
  if (!match) return undefined;
  const [, quote, , escapedName, , rawValue] = match;
  const value = rawValue?.trim() ? yamlScalar(rawValue.trim()) : undefined;
  if (value) return value;
  if (escapedName === undefined) return undefined;
  const name = quote === "'" ? escapedName.replaceAll("''", "'") : escapedName;
  try {
    return (JSON.parse(`"${name}"`) as string) || undefined;
  } catch {
    return undefined;
  }
}

/** The accessibility tree part of an observation, without the element inventory and frames that follow it. */
export function accessibilityTreeOf(snapshot: string): string {
  const end = snapshot.indexOf('\n\nInteractive elements:');
  return end === -1 ? snapshot : snapshot.slice(0, end);
}
