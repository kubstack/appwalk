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

/** What is in a file: the text of a text file, or what kind of file it is otherwise. */
export type FileContent = { text: string; encoding: string; whole: boolean } | { text?: undefined; kind: string };

/** A file a flow downloaded. Its content is missing when the saved file could not be read. */
export interface DownloadedFile {
  name: string;
  content?: FileContent;
}

export async function readFileContent(path: string): Promise<FileContent> {
  const { bytes, whole } = await readStart(path);
  const start = bytes.subarray(0, 8).toString('latin1');
  const kind = SIGNATURES.find(([signature]) => start.startsWith(signature))?.[1];
  if (kind) return { kind };
  const decoded = decode(bytes, whole);
  return decoded ? { ...decoded, whole } : { kind: 'binary, of an unknown kind' };
}

/**
 * What is in a downloaded file, for the model to compare with the page: the kind of a binary file, or the text of
 * another one with its beginning and its end. Every line of the text starts with `> `, so that it is not taken for the
 * page.
 */
export function describeFileContent(content: FileContent): string {
  if (content.text === undefined) return `The file is ${content.kind}. Its content cannot be shown.`;
  const { text, encoding, whole } = content;
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  const size = whole ? `${lines.length} line${lines.length === 1 ? '' : 's'}` : 'only its beginning was read';
  return `The file is text (${encoding}, ${size}):\n${excerpt(lines.map((line) => `> ${line}`).join('\n'))}`;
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
function decode(bytes: Buffer, whole: boolean): { text: string; encoding: string } | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16' };
  }
  if (bytes.includes(0)) return undefined;
  try {
    // A character cut in half at the end of the part that was read is left out, not an error.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: !whole });
    return { text, encoding: 'UTF-8' };
  } catch {
    const text = new TextDecoder('windows-1252').decode(bytes);
    return { text, encoding: 'not UTF-8, so letters with accents may be shown wrong' };
  }
}

function excerpt(text: string): string {
  if (text.length <= SHOWN_START_CHARS + SHOWN_END_CHARS) return text;
  const omitted = text.length - SHOWN_START_CHARS - SHOWN_END_CHARS;
  const [start, end] = [text.slice(0, SHOWN_START_CHARS), text.slice(-SHOWN_END_CHARS)];
  return `${start}\n> [${omitted} characters are left out here, not missing in the file: fileContains searches them too]\n> ${end}`;
}
