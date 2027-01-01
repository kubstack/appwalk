import { credentialKind, credentialReferencePattern, parameterOf } from '../security/credential-references.js';

const QUOTES = new Set(["'", '"', '`']);

/** Index of the quote that closes the string literal opened at `start`, honouring backslash escapes. */
function closingQuote(statement: string, start: number): number {
  const quote = statement[start]!;
  for (let i = start + 1; i < statement.length; i += 1) {
    if (statement[i] === '\\') i += 1;
    else if (statement[i] === quote) return i;
  }
  throw new Error(`Cannot generate a credential reference: unterminated string literal in: ${statement.slice(0, 120)}`);
}

/** The code for one reference: an encoded one sits in an address, so its value is encoded too. A key always sits in one,
 * and `addressKey` returns it encoded. */
function credentialExpression(reference: string, kind: string, account: string): string {
  const parameter = parameterOf(credentialKind(kind));
  if (parameter !== undefined) return `addressKey('${parameter}')`;
  const value = `credentials('${account}').${credentialKind(kind)}`;
  return reference.startsWith('%') ? `encodeURIComponent(${value})` : value;
}

/** Rewrites one string literal so each reference inside it becomes the credential, leaving the text around it. */
function rewriteLiteral(quote: string, body: string, account: string): string {
  if (quote === '`') {
    return `\`${body.replace(credentialReferencePattern(), (match, kind: string) => `\${${credentialExpression(match, kind, account)}}`)}\``;
  }
  const pieces: string[] = [];
  let last = 0;
  for (const match of body.matchAll(credentialReferencePattern())) {
    if (match.index > last) pieces.push(`${quote}${body.slice(last, match.index)}${quote}`);
    pieces.push(credentialExpression(match[0], match[1]!, account));
    last = match.index + match[0].length;
  }
  if (last < body.length) pieces.push(`${quote}${body.slice(last)}${quote}`);
  return pieces.join(' + ');
}

/**
 * Turns the credential references in one generated statement into code that reads the credential when the test
 * runs: `credentials('<account>')`, exported by the generated `auth.ts`, for the account the flow signs in as, or
 * `addressKey('<parameter>')` of `address-key.ts`. A reference is text inside a string literal; the
 * literal is split around it, keeping its quote style. A reference anywhere else (in a regular expression, in
 * code) cannot be turned into a value safely, so generation fails there rather than emit a placeholder as if it
 * were real text.
 */
export function resolveCredentialReferences(statement: string, account: string): string {
  if (!credentialReferencePattern().test(statement)) return statement;

  let result = '';
  let index = 0;
  while (index < statement.length) {
    if (QUOTES.has(statement[index]!)) {
      const end = closingQuote(statement, index);
      result += rewriteLiteral(statement[index]!, statement.slice(index + 1, end), account);
      index = end + 1;
      continue;
    }
    let next = index;
    while (next < statement.length && !QUOTES.has(statement[next]!)) next += 1;
    const code = statement.slice(index, next);
    if (credentialReferencePattern().test(code)) {
      throw new Error(
        `Cannot generate a credential reference outside a string literal (for example inside a regular expression) in: ${statement.slice(0, 120)}`,
      );
    }
    result += code;
    index = next;
  }
  return result;
}
