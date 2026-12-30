import { extname } from 'node:path';
import type { DownloadedFile } from '../browser/downloaded-file.js';
import type { ExpectationMatcher } from '../expectation-matchers.js';
import type { CheckOutcome } from './tools.js';

/**
 * Whether the newest file of the flow holds a text, or leaves it out.
 *
 * A file can write the same text another way than the page (`\u00e9` in JSON, `&amp;` in HTML, a doubled quote in CSV), so
 * a text that is not found is no proof that it is missing. It becomes one when an earlier file of the same type has it.
 */
export function checkDownloadedFile(
  files: readonly DownloadedFile[],
  text: string,
  { negated }: ExpectationMatcher,
): CheckOutcome {
  const unknown = (detail: string): CheckOutcome => ({ status: 'unknown', detail });
  const newest = files.at(-1);
  if (!newest) return unknown('No file was downloaded in this flow. Use the download action first.');
  const { name, content } = newest;
  if (!content) return unknown(`${name} could not be read, so it cannot be searched.`);
  if (content.text === undefined) return unknown(`${name} is ${content.kind}, so it cannot be searched for a text.`);

  if (content.text.includes(text)) {
    return { status: negated ? 'violated' : 'met', detail: `${name} contains the text.` };
  }
  if (!content.whole) return unknown(`Only the beginning of ${name} was read, and the text is not in it.`);
  if (!negated) {
    return unknown(
      `${name} does not contain the text as you gave it. The file may write it another way, so this alone does not show that it is missing.`,
    );
  }
  const earlier = files
    .slice(0, -1)
    .find((file) => extname(file.name) === extname(name) && file.content?.text?.includes(text));
  return earlier
    ? { status: 'met', detail: `${name} does not contain the text, although ${earlier.name} does.` }
    : unknown(
        `${name} does not contain the text, but no earlier file of this type in the flow does either, so it may only be written another way. Download one that has it first and confirm it there with fileContains.`,
      );
}
