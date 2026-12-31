import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

/** Fares it held twice only the first time, seats it always holds twice, and a total it shows to nobody a second time. */
function travelApplication() {
  const held = { fares: 0, seats: 0 };
  let totals = 0;
  return createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.method === 'POST') {
      if (req.url === '/seats') held.seats += 2;
      else held.fares += held.fares === 0 ? 2 : 1;
      return res.end();
    }
    if (req.url === '/total') {
      totals += 1;
      if (totals === 1) return res.end('<main><h1>Total</h1><p id="total">100</p></main>');
      return res.writeHead(429).end('<main><h1>Too many requests</h1></main>');
    }
    const list = (name: 'fares' | 'seats') =>
      `<button onclick="fetch('/${name}', { method: 'POST' }).then(() => location.reload())">Hold ${name}</button>
      <ul id="${name}">${'<li>Held</li>'.repeat(held[name])}</ul>`;
    res.end(`<main><h1>Travel</h1>${list('fares')}${list('seats')}</main>`);
  });
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const check = (input: Record<string, unknown>) => call('verifyExpectation', { expectationIndex: 1, ...input });
const problem = (title: string) =>
  call('flowComplete', {
    title,
    summary: title,
    outcome: 'problem',
    problem: title,
    failedChecks: [1],
    brokenExpectations: [1],
    pageFault: 'none',
  });

test('a problem whose check fails in the replay for another reason is left to check, a repeated one is confirmed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-unrepeated-'));
  const server = travelApplication();
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    call('click', { locator: 'role=button[name="Hold fares"]' }),
    check({ assertion: 'count', locator: '#fares li', expectedCount: 1 }),
    problem('Fare held twice'),
    call('click', { locator: 'role=button[name="Hold seats"]' }),
    check({ assertion: 'count', locator: '#seats li', expectedCount: 1 }),
    problem('Seat held twice'),
    call('navigate', { url: `${base}/total` }),
    check({ assertion: 'containsText', locator: '#total', value: '120' }),
    problem('Wrong total'),
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '6', '--allow-destructive'],
        ...['--scope', 'Travel', '--expect', 'Everything is held once and the total is 120'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const { findings, runs } = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8'));
    const outcomes = findings.map(({ status, summary }: { status: string; summary: string }) => [summary, status]);
    assert.deepEqual(
      outcomes.sort(),
      [
        ['Fare held twice', 'suspected'],
        ['Seat held twice', 'confirmed'],
        ['Wrong total', 'suspected'],
      ],
      log,
    );
    assert.deepEqual(
      runs[0].flows.map(({ test: written }: { test?: unknown }) => written !== undefined),
      [false, true, false],
      'a test of a problem that did not repeat could fail for ever',
    );
    const html = readFileSync(join(execution, 'report.html'), 'utf8');
    assert.match(html, /the count of #fares li went from 2 to 3, which is the expected change/);
    assert.match(html, /the server answered it with HTTP 429/);
  } finally {
    server.closeAllConnections();
    model.closeAllConnections();
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
