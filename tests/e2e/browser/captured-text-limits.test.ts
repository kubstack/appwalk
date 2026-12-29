import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { MAX_CAPTURED_TEXT_CHARS, EvidenceRecorder } from '../../../src/evidence/recorder.js';
import { Redactor } from '../../../src/security/redaction.js';

// A page writes to its console as it pleases. What the recorder keeps of it is bounded, redacted before it is
// cut, and costs the run no more than a moment.

async function recorded(
  secrets: string[],
  write: () => void,
): Promise<{ texts: string[]; errors: string[]; milliseconds: number }> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const recorder = new EvidenceRecorder(page.context(), undefined, { redactor: new Redactor(secrets) });
    const started = Date.now();
    await page.evaluate(write);
    await page.waitForTimeout(100);
    const milliseconds = Date.now() - started;
    const drained = recorder.drain();
    return {
      texts: drained.console.map((entry) => entry.text),
      errors: drained.runtimeErrors.map((error) => error.message),
      milliseconds,
    };
  } finally {
    await browser.close();
  }
}

test('a console message of any length is kept to a bound, with its real length said', async () => {
  const { texts } = await recorded([], () => console.log('x'.repeat(500_000)));
  assert.equal(texts.length, 1);
  assert.ok(texts[0]!.length < MAX_CAPTURED_TEXT_CHARS + 100, `kept ${texts[0]!.length} characters`);
  assert.match(texts[0]!, /… \[truncated, 500000 characters in all\]$/);
});

test('a message under the bound is kept whole', async () => {
  const { texts } = await recorded([], () => console.log('short and sweet'));
  assert.deepEqual(texts, ['short and sweet']);
});

test('a secret that straddles the cut is blanked first, so no part of it is kept', async () => {
  const secret = 'zq9-hidden-credential';
  const { texts, errors } = await recorded([secret], () => {
    const padding = 'a'.repeat(19_990);
    console.error(`${padding}${'zq9-hidden-credential'}${'b'.repeat(5_000)}`);
  });
  for (const text of [...texts, ...errors]) {
    assert.doesNotMatch(text, /zq9|hidden|credential/, 'a piece of the secret survived the cut');
  }
  assert.match(texts[0]!, /\[REDACTED\]|a{19_990}$|truncated/);
});

test('a page that writes a long run of token starts does not hold the run up', async () => {
  const { texts, milliseconds } = await recorded([], () => console.log('eyJ-'.repeat(200_000)));
  assert.equal(texts.length, 1);
  assert.ok(milliseconds < 5_000, `the page's console message took ${milliseconds} ms to record`);
});

test('an uncaught error with a huge message is kept to the same bound', async () => {
  const { errors } = await recorded([], () => {
    setTimeout(() => {
      throw new Error('y'.repeat(300_000));
    }, 0);
  });
  assert.equal(errors.length, 1);
  assert.ok(errors[0]!.length < MAX_CAPTURED_TEXT_CHARS + 100);
  assert.match(errors[0]!, /truncated/);
});

test('a WebSocket frame is kept to the same bound, redacted before it is cut', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const recorder = new EvidenceRecorder(context, undefined, { redactor: new Redactor(['zq9-hidden-credential']) });
    recorder.recordWebSocketFrame({
      url: 'wss://example.test/socket',
      direction: 'received',
      payload: `${'a'.repeat(19_990)}zq9-hidden-credential${'b'.repeat(5_000)}`,
    });
    const [frame] = recorder.drain().webSocketFrames;
    assert.ok(frame!.payload.length < MAX_CAPTURED_TEXT_CHARS + 100);
    assert.match(frame!.payload, /truncated/);
    assert.doesNotMatch(frame!.payload, /zq9|hidden|credential/);
  } finally {
    await browser.close();
  }
});
