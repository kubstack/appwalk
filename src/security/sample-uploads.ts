import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

/** Paths that begin with it name a sample file of Appwalk, not a file of the user. */
export const SAMPLE_UPLOADS_DIRECTORY = 'appwalk-samples';

const LARGE_FILE_BYTES = 20 * 1024 * 1024;

let root: string | undefined;

/**
 * The directory that holds `appwalk-samples`: files an upload field should take and files it should refuse. They are
 * written when they are first needed, the same in every process, so a later `generate` finds the ones a run used.
 */
export function sampleUploadsRoot(): string {
  if (root === undefined) {
    const created = mkdtempSync(join(tmpdir(), 'appwalk-samples-'));
    process.once('exit', () => rmSync(created, { recursive: true, force: true }));
    writeSamples(join(created, SAMPLE_UPLOADS_DIRECTORY));
    root = created;
  }
  return root;
}

function writeSamples(directory: string): void {
  mkdirSync(directory);
  // Different colours, because an application may take two files of the same content for one.
  const picture = samplePicture(160);
  const files: Record<string, string | Buffer> = {
    'valid.png': picture,
    'valid.pdf': samplePdf(),
    'valid.txt': 'A short sample text.\n',
    'valid.csv': 'name,amount\nFirst,10\nSecond,20\n',
    'empty.png': '',
    'text-named-as-picture.png': 'This is plain text, not a picture.\n',
    'cut-in-half.png': picture.subarray(0, picture.length / 2),
    'picture-with-script.svg':
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="teal"/><script>alert(1)</script></svg>\n',
    'Příliš žluťoučký kůň (1) & 100%.png': samplePicture(60),
    [`${'long-name-'.repeat(12)}.png`]: samplePicture(250),
  };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content);
  // A picture that opens, padded with zeros a decoder ignores.
  const large = join(directory, 'large-20-mb.png');
  writeFileSync(large, picture);
  truncateSync(large, LARGE_FILE_BYTES);
}

/** A PNG of 80 by 80 points with a gradient, mixed with the given amount of blue. */
function samplePicture(blue: number): Buffer {
  const side = 80;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8); // 8 bits per channel, RGB
  // Each row starts with a byte that says it is stored unfiltered.
  const rows = Array.from({ length: side }, (_, y) => [
    0,
    ...Array.from({ length: side }, (_, x) => [x * 3, y * 3, blue]).flat(),
  ]);
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.from(rows.flat()))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** A PDF of one page with one line of text. */
function samplePdf(): string {
  const text = 'BT /F1 18 Tf 40 100 Td (Sample document) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const size = objects.length + 1;
  return `${pdf}xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}
