import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { executeToolCall, type ToolCallResult } from '../../../src/agent/tools.js';
import { configurePageTimeouts } from '../../../src/browser/actions.js';
import { UploadInputPolicy } from '../../../src/security/upload-inputs.js';

const PAGE = `
  <p id="out">Nothing</p>
  <input id="field" type="file" hidden>
  <button id="button" onclick="field.click()">Import</button>
  <label id="label">Attach<input type="file" hidden></label>
  <button id="detached">Import into nothing</button>
  <button id="late" onclick="setTimeout(() => field.click(), 700)">Prepare and import</button>
  <button id="dead">Broken import</button>
  <script>
    const show = (text) => { document.querySelector('#out').textContent = text; };
    const listen = (field) => {
      field.addEventListener('change', () => show([...field.files].map(({ name }) => name).join()));
      field.addEventListener('cancel', () => show('Cancelled'));
    };
    document.querySelectorAll('input').forEach(listen);
    document.querySelector('#detached').addEventListener('click', () => {
      const field = Object.assign(document.createElement('input'), { type: 'file', multiple: true });
      listen(field);
      field.click();
    });
  </script>`;

type Act = (name: string, input: Record<string, unknown>) => Promise<ToolCallResult>;

async function onPage(run: (act: Act, out: () => Promise<string | null>, page: Page) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-file-window-'));
  mkdirSync(join(directory, 'uploads'));
  for (const name of ['a.csv', 'b.csv']) writeFileSync(join(directory, 'uploads', name), name);
  const uploadInputs = new UploadInputPolicy(join(directory, 'uploads'));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    configurePageTimeouts(page);
    await page.setContent(PAGE);
    await run(
      (name, input) => executeToolCall(page, { id: '1', name, input }, undefined, { uploadInputs }),
      () => page.locator('#out').textContent(),
      page,
    );
  } finally {
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const NOTE = /\n\nFile window: a window for choosing a file opened/;

test('a file is chosen in the window that a button, a label or a slow control opens', () =>
  onPage(async (act, out) => {
    for (const locator of ['#button', '#label', '#late']) {
      const result = await act('uploadFile', { locator, filePaths: ['a.csv'] });
      assert.equal(await out(), 'a.csv', locator);
      assert.equal(result.throughFileWindow, true);
      assert.doesNotMatch(result.snapshot, NOTE, 'the window that got the file is not told as closed');
      await act('uploadFile', { locator, filePaths: ['b.csv'] });
      assert.equal(await out(), 'b.csv', locator);
    }
    await act('uploadFile', { locator: '#detached', filePaths: ['a.csv', 'b.csv'] });
    assert.equal(await out(), 'a.csv,b.csv', 'the field is on no page, so only its button leads to it');
  }));

test('a file field named itself gets the files straight, also a hidden one', () =>
  onPage(async (act, out) => {
    const result = await act('uploadFile', { locator: '#field', filePaths: ['a.csv'] });
    assert.equal(await out(), 'a.csv');
    assert.equal(result.throughFileWindow, undefined);
  }));

test('a control that opens no window fails the upload', () =>
  onPage(async (act, out) => {
    await assert.rejects(
      act('uploadFile', { locator: '#dead', filePaths: ['a.csv'] }),
      /no window for choosing a file/,
    );
    assert.equal(await out(), 'Nothing');
    assert.match((await act('click', { locator: '#button' })).snapshot, NOTE, 'the next window is told again');
  }));

test('a window nobody chooses in is told once, and the page learns that it was closed', () =>
  onPage(async (act, out) => {
    for (const [name, input] of [
      ['click', { locator: '#button' }],
      ['pressKey', { locator: '#detached', key: 'Enter' }],
      ['click', { locator: '#label' }],
    ] as const) {
      assert.match((await act(name, input)).snapshot, NOTE);
      assert.equal(await out(), 'Cancelled');
      assert.doesNotMatch((await act('click', { locator: '#dead' })).snapshot, NOTE);
    }
  }));

test('a window in a tab the application opened is watched too', () =>
  onPage(async (act, _out, page) => {
    const [tab] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => void window.open('about:blank'))]);
    await tab.setContent(
      '<button onclick="document.querySelector(\'input\').click()">Import</button><input type="file">',
    );
    const click = { id: '1', name: 'click', input: { locator: 'role=button[name="Import"]' } };
    assert.match((await executeToolCall(tab, click)).snapshot, NOTE);
    assert.doesNotMatch((await act('click', { locator: '#dead' })).snapshot, NOTE);
  }));
