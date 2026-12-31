/** Escapes text so a regular expression matches it literally. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Like `escapeRegExp`, for a pattern that matches the text in any letter case while the rest of the pattern does not. */
export function anyCase(value: string): string {
  return [...value]
    .map((character) => {
      const cases = new Set([character, character.toLowerCase(), character.toUpperCase()]);
      return cases.size === 1 ? escapeRegExp(character) : `(?:${[...cases].map(escapeRegExp).join('|')})`;
    })
    .join('');
}

/**
 * A pattern for a text that may go over several elements. What a page shows with a gap can be two elements next to each
 * other, and their text has no space between them. Between two digits the space has to be there: "1 5" is not "15".
 */
export function acrossElements(text: string): string {
  return escapeRegExp(text.trim())
    .replace(/(?<=\d)\s+(?=\d)/g, '\\s+')
    .replace(/\s+/g, '\\s*');
}
