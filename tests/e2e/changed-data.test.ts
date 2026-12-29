import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from './scripted-model.js';

/** A shop with a welcome gift that each customer can take once, and a clock that is different on every visit. */
function giftApplication() {
  let isTaken = false;
  let visits = 0;
  return createServer((req, res) => {
    if (req.method === 'POST') {
      isTaken = true;
      res.writeHead(303, { location: '/' });
      return res.end();
    }
    visits += 1;
    res.setHeader('content-type', 'text/html');
    if (req.url === '/clock') return res.end(`<main><h1>Clock</h1><p>Visit number ${visits}</p></main>`);
    res.end(
      `<main><h1>Your account</h1><p>Balance: ${isTaken ? 150 : 100} points</p>${
        isTaken
          ? '<p>Your welcome gift was added</p>'
          : '<p>A welcome gift is waiting for you</p><form method="post"><button>Take the gift</button></form>'
      }</main>`,
    );
  });
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
const sees = (locator: string) => call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator });
const done = (title: string) => call('flowComplete', { title, summary: title, outcome: 'as_expected' });

test('a flow that used up something says that its data had changed, a page that differs by itself does not', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-changed-data-'));
  const server = giftApplication();
  const base = `http://127.0.0.1:${await listen(server)}`;
  const model = scriptedModel([
    call('click', { locator: 'role=button[name="Take the gift"]' }),
    sees('text="Balance: 150 points"'),
    done('Take the welcome gift'),
    call('navigate', { url: `${base}/clock` }),
    // The start pages of the two flows and the gift were visits 1 to 3.
    sees('text=/Visit number [1-6]$/'),
    done('Look at the clock'),
  ]);
  try {
    const { log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', 'noah'],
        ...['--output', join(directory, 'out'), '--max-steps', '4', '--allow-destructive'],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(directory, 'out', readdirSync(join(directory, 'out'))[0]!);
    const [gift, clock] = JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')).runs[0].flows;
    assert.equal(gift.replayConfirmed, false, log);
    assert.deepEqual(gift.replayFailure.changedData, {
      afterStep: 0,
      url: `${base}/`,
      texts: [
        { explored: 'Balance: 100 points', replayed: 'Balance: 150 points' },
        { explored: 'A welcome gift is waiting for you', replayed: 'Your welcome gift was added' },
      ],
    });
    assert.match(log, /had probably changed since it was explored/);
    assert.equal(clock.replayConfirmed, false, log);
    assert.equal(clock.replayFailure.changedData, undefined, JSON.stringify(clock.replayFailure));
    const html = readFileSync(join(execution, 'report.html'), 'utf8');
    assert.match(html, /The data had probably already changed/);
    assert.match(html, /Balance: <mark>100<\/mark> points/);
  } finally {
    server.closeAllConnections();
    model.closeAllConnections();
    server.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
