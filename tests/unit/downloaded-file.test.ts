import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { successLines } from '../../src/agent/success.js';
import { describeFileContent, readFileContent } from '../../src/browser/downloaded-file.js';
import { UploadInputPolicy } from '../../src/security/upload-inputs.js';

async function describe(content: string | Buffer): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-downloaded-'));
  try {
    writeFileSync(join(directory, 'file'), content);
    return describeFileContent(await readFileContent(join(directory, 'file')));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a text file is shown with its number of lines, each marked as the content of a file', async () => {
  assert.equal(
    await describe('name,amount\r\nŽofie,1.50\r\n'),
    'The file is text (UTF-8, 2 lines):\n> name,amount\n> Žofie,1.50',
  );
  assert.deepEqual(successLines(await describe('Order confirmed')), [], 'a file reports no success of the page');
});

test('a long text file keeps its first and its last records', async () => {
  const rows = Array.from({ length: 2000 }, (_, index) => `row ${index}`);
  const shown = await describe(rows.join('\n'));
  assert.match(shown, /2000 lines\):\n> row 0\n/);
  assert.match(shown, /characters are left out here/);
  assert.match(shown, /> row 1999$/);
  assert.ok(shown.length < 5000);
});

test('text in another encoding is shown and said to be in it', async () => {
  assert.match(await describe(Buffer.from('caf\xe9', 'latin1')), /not UTF-8.*\n> café/);
  assert.match(await describe(Buffer.from('\ufeffcafé', 'utf16le')), /UTF-16, 1 line\):\n> café/);
});

test('a binary file is named by what it is, whatever its name says', async () => {
  const kindOfSample = async (name: string) =>
    describeFileContent(
      await readFileContent(new UploadInputPolicy('missing').resolve([`appwalk-samples/${name}`])[0]!.absolutePath),
    );
  assert.match(await kindOfSample('valid.pdf'), /a PDF document/);
  assert.match(await kindOfSample('large-20-mb.png'), /a PNG picture/);
  assert.match(await kindOfSample('text-named-as-picture.png'), /The file is text/);
  assert.match(await describe(Buffer.from([1, 0, 2])), /binary, of an unknown kind/);
});
