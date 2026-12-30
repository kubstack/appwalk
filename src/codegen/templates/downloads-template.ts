// Follows the rules of `readFileContent` and `checkDownloadedFile`, so a check of the test says what it said in the run.
export const GENERATED_DOWNLOADS_HELPER = `import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

interface DownloadedFile {
  name: string;
  text: string;
}

/** The files a test has downloaded, as texts. */
export class Downloads {
  private readonly files: DownloadedFile[] = [];

  async add(name: string, path: string): Promise<void> {
    this.files.push({ name, text: textOf(await readFile(path)) });
  }

  newest(): string {
    return this.files.at(-1)?.text ?? '';
  }

  /** The earlier files of the same type as the newest one, which write a text the same way. */
  earlierOfSameType(): string {
    const type = extname(this.files.at(-1)?.name ?? '');
    return this.files
      .slice(0, -1)
      .filter(({ name }) => extname(name) === type)
      .map(({ text }) => text)
      .join('\\n');
  }
}

function textOf(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
`;
