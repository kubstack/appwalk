import { open } from 'node:fs/promises';

/** Larger files are described by their beginning alone. */
const MAX_READ_BYTES = 5 * 1024 * 1024;
const SHOWN_START_CHARS = 3000;
const SHOWN_END_CHARS = 1000;

/** How files that are not text begin. A name can promise something else than the file is. */
const SIGNATURES: Array<[bytes: string, kind: string]> = [
  ['%PDF-', 'a PDF document'],
  ['PK\x03\x04', 'a ZIP archive, which is also what Word, Excel and similar documents are'],
  ['\x89PNG', 'a PNG picture'],
  ['\xff\xd8\xff', 'a JPEG picture'],
  ['GIF8', 'a GIF picture'],
  ['\x1f\x8b', 'a gzip archive'],
];

/**
 * What is in a downloaded file, for the model to compare with the page: the kind of a binary file, or the text of
 * another one with its beginning and its end. Every line of the text starts with `> `, so that it is not taken for the
 * page.
 */
export async function describeFileContent(path: string): Promise<string> {
  const { bytes, whole } = await readStart(path);
  const start = bytes.subarray(0, 8).toString('latin1');
  const kind = SIGNATURES.find(([signature]) => start.startsWith(signature))?.[1];
  if (kind) return `The file is ${kind}. Its content cannot be shown.`;
  const text = decode(bytes, whole);
  if (text === undefined) return 'The file is binary, of an unknown kind. Its content cannot be shown.';

  const lines = text.value.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  const size = whole ? `${lines.length} line${lines.length === 1 ? '' : 's'}` : 'only its beginning was read';
  return `The file is text (${text.encoding}, ${size}):\n${excerpt(lines.map((line) => `> ${line}`).join('\n'))}`;
}

async function readStart(path: string): Promise<{ bytes: Buffer; whole: boolean }> {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(size, MAX_READ_BYTES));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return { bytes: bytes.subarray(0, bytesRead), whole: bytesRead === size };
  } finally {
    await file.close();
  }
}

/** The text of a file, or nothing when it is not text. UTF-16 is recognised by its byte order mark. */
function decode(bytes: Buffer, whole: boolean): { value: string; encoding: string } | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { value: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16' };
  }
  if (bytes.includes(0)) return undefined;
  try {
    // A character cut in half at the end of the part that was read is left out, not an error.
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: !whole });
    return { value, encoding: 'UTF-8' };
  } catch {
    const value = new TextDecoder('windows-1252').decode(bytes);
    return { value, encoding: 'not UTF-8, so letters with accents may be shown wrong' };
  }
}

function excerpt(text: string): string {
  if (text.length <= SHOWN_START_CHARS + SHOWN_END_CHARS) return text;
  const omitted = text.length - SHOWN_START_CHARS - SHOWN_END_CHARS;
  const [start, end] = [text.slice(0, SHOWN_START_CHARS), text.slice(-SHOWN_END_CHARS)];
  return `${start}\n> [${omitted} characters are left out here]\n> ${end}`;
}
