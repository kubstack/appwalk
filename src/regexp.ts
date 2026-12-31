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
