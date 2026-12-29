import { parseTextFilter, parseTextLocator } from '../locator-syntax.js';

const ROLE_PATTERN = /^role=([a-z]+)\[name="([^"]*)"\](?:\s*>>\s*nth=(\d+))?$/i;
const ROLE_REGEX_PATTERN = /^role=([a-z]+)\[name=\/(.+)\/\](?:\s*>>\s*nth=(\d+))?$/i;
const TEXT_REGEX_PATTERN = /^text=\/(.+)\/([a-z]*)$/;

export function escapeJsString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Serializes a JSON-compatible value for generated JavaScript, including legacy line terminators. */
export function serializeJsValue(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error('Cannot serialize value into generated JavaScript.');
  return serialized.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function assertValidRegExp(pattern: string, flags: string): void {
  try {
    new RegExp(pattern, flags);
  } catch (error) {
    throw new Error(
      `Invalid text locator regular expression: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** Turns one of our internal Playwright locator strings into readable generated-test source. */
export function toLocatorExpression(locator: string): string {
  const filter = parseTextFilter(locator);
  if (filter.hasText !== undefined) {
    return `${toLocatorExpression(filter.locator)}.filter({ hasText: '${escapeJsString(filter.hasText)}' })`;
  }
  const frameSeparator = locator.indexOf(' >> ');
  if (locator.startsWith('frame=') && frameSeparator > 'frame='.length) {
    const frameSelector = locator.slice('frame='.length, frameSeparator);
    const innerLocator = locator.slice(frameSeparator + ' >> '.length);
    return toLocatorExpressionFromRoot(innerLocator, `page.frameLocator('${escapeJsString(frameSelector)}')`);
  }
  return toLocatorExpressionFromRoot(locator, 'page');
}

function toLocatorExpressionFromRoot(locator: string, root: string): string {
  const roleMatch = locator.match(ROLE_PATTERN);
  if (roleMatch) {
    const [, role, name, nth] = roleMatch;
    // A quoted name in a `role=` selector matches the whole name, case-sensitively; getByRole does that only with
    // `exact`, and otherwise matches any name that contains it in any case.
    let expr = `${root}.getByRole('${role}', { name: '${escapeJsString(name!)}', exact: true })`;
    if (nth !== undefined) expr += `.nth(${nth})`;
    return expr;
  }

  const roleRegexMatch = locator.match(ROLE_REGEX_PATTERN);
  if (roleRegexMatch) {
    const [, role, pattern, nth] = roleRegexMatch;
    assertValidRegExp(pattern!, '');
    const expr = `${root}.getByRole('${role}', { name: new RegExp(${serializeJsValue(pattern)}) })`;
    return nth === undefined ? expr : `${expr}.nth(${nth})`;
  }

  const textLocator = parseTextLocator(locator);
  if (textLocator) {
    const { text } = textLocator;
    if (text.kind === 'string') return `${root}.${textLocator.method}('${escapeJsString(text.text)}')`;
    assertValidRegExp(text.pattern, text.flags);
    return `${root}.${textLocator.method}(new RegExp(${serializeJsValue(text.pattern)}, ${serializeJsValue(text.flags)}))`;
  }

  const textRegexMatch = locator.match(TEXT_REGEX_PATTERN);
  if (textRegexMatch) {
    const pattern = textRegexMatch[1]!;
    const flags = textRegexMatch[2]!;
    assertValidRegExp(pattern, flags);
    return `${root}.getByText(new RegExp(${serializeJsValue(pattern)}, ${serializeJsValue(flags)}))`;
  }

  // A quoted `text=` stays as it is too: it also finds an element that holds other elements beside that text, which
  // `getByText` with `exact` does not.
  // Not a shape we constrain the agent to (e.g. a raw [data-test="..."] fallback) — pass through as-is.
  return `${root}.locator('${escapeJsString(locator)}')`;
}
