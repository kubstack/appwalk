import { FRESH, FRESH_LENGTH, FRESH_LETTERS } from '../verify/own-names.js';
import { escapeJsString } from './locator.js';

const MARK = new RegExp(`${FRESH}|[\\uE100-\\uE1FF]`);
const STRING_LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;

/** Stands for the number of the n-th record a test creates, as `FRESH` stands for the letters of its names. */
export function createdNumberMark(index: number): string {
  return String.fromCharCode(0xe100 + index);
}

function createdNumberVariable(index: number): string {
  return index === 0 ? 'recordNumber' : `recordNumber${index + 1}`;
}

/** The statement that reads the number of a created record for the statements after it. */
export function readCreatedNumber(index: number, pattern: string): string {
  return `const ${createdNumberVariable(index)} = await createdNumber(page, '${escapeJsString(pattern)}');`;
}

/** The records whose number a statement needs, by their index. */
export function createdNumbersIn(code: string): number[] {
  return [...code.matchAll(/[\uE100-\uE1FF]/g)].map(([mark]) => mark.charCodeAt(0) - 0xe100);
}

/**
 * Writes the marked parts of a test's strings as variables: `'Buy milk <FRESH>'` becomes `` `Buy milk ${unique}` ``.
 * Works on finished code because every kind of statement can hold such a string.
 */
export function useTestVariables(code: string): string {
  return code.replace(STRING_LITERAL, (literal, single?: string, double?: string) => {
    const content = single ?? double ?? '';
    if (!MARK.test(content)) return literal;
    const template = content.replace(/\\.|`|\$(?=\{)/gs, (part) => (part.length === 2 ? part : `\\${part}`));
    const filled = template.replace(new RegExp(MARK, 'g'), (mark) =>
      mark === FRESH ? '${unique}' : `\${${createdNumberVariable(mark.charCodeAt(0) - 0xe100)}}`,
    );
    return `\`${filled}\``;
  });
}

export const UNIQUE_VARIABLE = [
  '// Records this test creates get a new name on every run, so the ones earlier runs left behind are not in the way.',
  `const unique = Array.from({ length: ${FRESH_LENGTH} }, () => '${FRESH_LETTERS}'[Math.floor(Math.random() * ${FRESH_LETTERS.length})]).join('');`,
];
