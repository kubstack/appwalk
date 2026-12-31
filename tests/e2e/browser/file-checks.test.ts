import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { executeToolCall } from '../../../src/agent/tools.js';
import { BrowserTracker, createBrowserLifecycle } from '../../../src/execution/browser-lifecycle.js';
import { EvidenceRecorder } from '../../../src/evidence/recorder.js';
import { replay } from '../../../src/verify/replay.js';

type Files = Record<string, string | Buffer>;
type FileAssertion = 'fileContains' | 'fileLacks';

/** Serves each file as a download, behind a link whose id is the name without its ending. */
async function withFiles(files: Files, run: (open: () => Promise<Page>) => Promise<void>): Promise<void> {
  const server = createServer((request, response) => {
    const name = request.url!.slice(1);
    if (name in files) {
      response.writeHead(200, { 'content-disposition': `attachment; filename=${name}` });
      response.end(files[name]);
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      Object.keys(files)
        .map((file) => `<a id="${file.split('.')[0]}" href="/${file}">${file}</a>`)
        .join(' '),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    await run(async () => {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
      return page;
    });
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const download = (page: Page, id: string) =>
  executeToolCall(page, { id: '1', name: 'download', input: { locator: `#${id}` } });

async function check(page: Page, assertion: FileAssertion, value: string) {
  const input = { expectationIndex: 1, assertion, value };
  return (await executeToolCall(page, { id: '1', name: 'verifyExpectation', input })).expectation!;
}

test('a check searches the whole newest file, also where the agent was not shown it', () => {
  const rows = Array.from({ length: 3000 }, (_, index) => `row ${index}`).join('\n');
  return withFiles({ 'rows.csv': rows, 'other.csv': 'nothing' }, async (open) => {
    const page = await open();
    assert.match((await check(page, 'fileContains', 'row 1500')).detail, /^No file was downloaded/);

    const shown = await download(page, 'rows');
    assert.doesNotMatch(shown.snapshot, /row 1500/);
    assert.ok(!('file' in shown), 'the content of a file stays out of the result, which becomes evidence');
    assert.equal((await check(page, 'fileContains', 'row 1500')).status, 'met');
    assert.equal((await check(page, 'fileLacks', 'row 1500')).status, 'violated');
    assert.match((await check(page, 'fileContains', '')).detail, /empty value/);

    await download(page, 'other');
    assert.equal((await check(page, 'fileContains', 'row 1500')).status, 'unknown', 'only the newest file counts');
  });
});

test('a text that is not found is unknown, as a file can write it another way', () =>
  withFiles(
    {
      'json.json': '"Jo\\u00e3o"',
      'html.html': '<p>Tom &amp; Eva</p>',
      'csv.csv': '"Joe ""Fox"""',
      'latin.csv': Buffer.from('João', 'latin1'),
      'utf16.csv': Buffer.from('\ufeffJoão', 'utf16le'),
      'pdf.pdf': '%PDF-1.4 João',
      'long.csv': `${'a,b\n'.repeat(1_400_000)}João`,
    },
    async (open) => {
      const page = await open();
      const statusIn = async (id: string, text: string) => {
        await download(page, id);
        return (await check(page, 'fileContains', text)).status;
      };
      assert.equal(await statusIn('json', 'João'), 'unknown');
      assert.equal(await statusIn('html', 'Tom & Eva'), 'unknown');
      assert.equal(await statusIn('csv', 'Joe "Fox"'), 'unknown');
      assert.equal(await statusIn('latin', 'João'), 'met');
      assert.equal(await statusIn('utf16', 'João'), 'met');
      assert.equal(await statusIn('pdf', 'João'), 'unknown');
      assert.equal(await statusIn('long', 'João'), 'unknown');
      assert.match((await check(page, 'fileLacks', 'João')).detail, /^Only the beginning of long\.csv was read/);
    },
  ));

test('a file leaves a text out only when an earlier file of the same type has it, also from a context before', () =>
  withFiles({ 'private.html': 'Ana, Iara', 'public.html': 'Ana', 'list.csv': 'Ana, Iara' }, async (open) => {
    const alone = await open();
    await download(alone, 'list');
    await download(alone, 'public');
    assert.equal((await check(alone, 'fileLacks', 'Iara')).status, 'unknown', 'another type may write it another way');

    const page = await open();
    await download(page, 'private');
    const browserLifecycle = createBrowserLifecycle({
      browserEngine: 'chromium',
      browsers: new BrowserTracker(),
      prepareContext: () => Promise.resolve(),
    });
    const { activePage } = await executeToolCall(page, { id: '1', name: 'openInNewTab', input: {} }, undefined, {
      browserLifecycle,
    });
    await download(activePage!, 'public');
    const left = await check(activePage!, 'fileLacks', 'Iara');
    assert.equal(left.status, 'met', left.detail);
    assert.equal(left.detail, 'public.html does not contain the text, although private.html does.');
  }));

test('a replay confirms what a file held, and does not when it is gone', () => {
  const files: Files = { 'orders.csv': 'id,total\n1,10\n2,35\n' };
  return withFiles(files, async (open) => {
    const input = { expectationIndex: 1, assertion: 'fileContains', value: '2,35' } as const;
    const again = async () => {
      const page = await open();
      const steps = [
        { id: '1', name: 'download', input: { locator: '#orders' } },
        { id: '2', name: 'verifyExpectation', input },
      ];
      const recorded = [{ ...input, status: 'met', detail: '' } as const];
      return replay(page, steps, { recorder: new EvidenceRecorder(page.context()), expectedExpectations: recorded });
    };
    assert.equal((await again()).reproduced, true);
    files['orders.csv'] = 'id,total\n1,10\n';
    assert.equal((await again()).reproduced, false);
  });
});
