/**
 * The part of Appwalk's locator syntax that has no Playwright selector engine behind it. `label=`, `placeholder=`, `alt=`
 * and `title=` exist in Playwright only as methods of a locator, so both what runs the agent's locator and what writes
 * it into a generated test read this one table and this one reading of the text after the `=`.
 */
export const TEXT_LOCATOR_METHODS = {
  'label=': 'getByLabel',
  'placeholder=': 'getByPlaceholder',
  'alt=': 'getByAltText',
  'title=': 'getByTitle',
} as const;

export type TextLocatorMethod = (typeof TEXT_LOCATOR_METHODS)[keyof typeof TEXT_LOCATOR_METHODS];

/** What to look for: a plain string (matched as a substring), or a regular expression. */
export type LocatorText = { kind: 'string'; text: string } | { kind: 'regexp'; pattern: string; flags: string };

/**
 * Same convention as Playwright's own `text=` engine: `"quoted"` or bare matches as a string, a `/pattern/flags` value is
 * a regular expression. Unlike `text=`, the quotes are only a convention for the model to follow (the locator methods do
 * not parse them), so they are taken off before the text is searched for.
 */
export function parseLocatorText(value: string): LocatorText {
  const regexp = /^\/(.*)\/([a-z]*)$/.exec(value);
  if (regexp) return { kind: 'regexp', pattern: regexp[1]!, flags: regexp[2]! };
  const quoted = /^"(.*)"$/.exec(value) ?? /^'(.*)'$/.exec(value);
  return { kind: 'string', text: quoted ? quoted[1]! : value };
}

/** The locator method and search text a `label=`, `placeholder=`, `alt=` or `title=` locator stands for. */
export function parseTextLocator(locator: string): { method: TextLocatorMethod; text: LocatorText } | undefined {
  for (const [prefix, method] of Object.entries(TEXT_LOCATOR_METHODS)) {
    if (locator.startsWith(prefix)) return { method, text: parseLocatorText(locator.slice(prefix.length)) };
  }
  return undefined;
}
