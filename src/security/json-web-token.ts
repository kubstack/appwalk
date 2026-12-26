/**
 * Finds JSON Web Tokens in free text: `eyJ` (the base64url start of a JSON header), then two more dot-separated
 * segments. It is a scanner, not a regular expression, on purpose. The expression that does the same
 * (`\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b`) rescans everything after each `eyJ` when no dot follows,
 * which takes time quadratic in the length of the text, and the text is whatever the page chose to write to its
 * console. This one reads every character a bounded number of times.
 *
 * What counts as a token is exactly what that expression matched: a case-insensitive `eyJ` that is not preceded by a
 * word character and is followed by at least one more token character in its segment, a non-empty second segment, and
 * a third segment that ends on a word character (trailing hyphens are not part of the token).
 */

const isWord = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
const isRunCharacter = (code: number): boolean => isWord(code) || code === 45 || code === 46;
const isEyJ = (text: string, at: number): boolean =>
  (text.charCodeAt(at) | 32) === 101 &&
  (text.charCodeAt(at + 1) | 32) === 121 &&
  (text.charCodeAt(at + 2) | 32) === 106;

/** Where the earliest `eyJ` that can start a token begins inside `[start, end)` (one segment), or -1. */
function tokenStart(text: string, start: number, end: number): number {
  for (let at = start; at + 3 < end; at += 1) {
    if (isEyJ(text, at) && (at === start || !isWord(text.charCodeAt(at - 1)))) return at;
  }
  return -1;
}

/** The end of the last word character in `[start, end)`, or -1 when the segment has none. */
function tokenEnd(text: string, start: number, end: number): number {
  for (let at = end - 1; at >= start; at -= 1) {
    if (isWord(text.charCodeAt(at))) return at + 1;
  }
  return -1;
}

/** The `[start, end)` of every token in `text`, in order. */
export function findJsonWebTokens(text: string): Array<[number, number]> {
  const tokens: Array<[number, number]> = [];
  let at = 0;
  while (at < text.length) {
    if (!isRunCharacter(text.charCodeAt(at))) {
      at += 1;
      continue;
    }
    // A run of token characters and dots; a token never reaches beyond one.
    let runEnd = at;
    while (runEnd < text.length && isRunCharacter(text.charCodeAt(runEnd))) runEnd += 1;

    const segments: Array<[number, number]> = [];
    let segmentStart = at;
    for (let i = at; i <= runEnd; i += 1) {
      if (i === runEnd || text.charCodeAt(i) === 46) {
        segments.push([segmentStart, i]);
        segmentStart = i + 1;
      }
    }
    for (let i = 0; i + 2 < segments.length; i += 1) {
      const [firstStart, firstEnd] = segments[i]!;
      const [secondStart, secondEnd] = segments[i + 1]!;
      const [thirdStart, thirdEnd] = segments[i + 2]!;
      if (secondEnd === secondStart) continue;
      const start = tokenStart(text, firstStart, firstEnd);
      if (start < 0) continue;
      const end = tokenEnd(text, thirdStart, thirdEnd);
      if (end < 0) continue;
      tokens.push([start, end]);
      // The rest of the third segment is only hyphens, so no token can begin in it.
      i += 2;
    }
    at = runEnd;
  }
  return tokens;
}

export function containsJsonWebToken(text: string): boolean {
  return findJsonWebTokens(text).length > 0;
}

/** `text` with every token replaced by `replacement`. */
export function replaceJsonWebTokens(text: string, replacement: string): string {
  let result = '';
  let copied = 0;
  for (const [start, end] of findJsonWebTokens(text)) {
    result += text.slice(copied, start) + replacement;
    copied = end;
  }
  return result + text.slice(copied);
}
