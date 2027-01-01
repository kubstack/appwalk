import assert from 'node:assert/strict';
import test from 'node:test';
import { describeRecheck } from '../../src/chat/recheck-text.js';
import { planCheck } from '../../src/chat/setup.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { moveAddress } from '../../src/recheck/address.js';
import type { RecheckedItem, RecheckResult } from '../../src/recheck/result.js';
import { recheckExitCode } from '../../src/recheck/start.js';
import { renderRecheckPage } from '../../src/report/recheck-page.js';

const item = (verdict: RecheckedItem['verdict'], more: Partial<RecheckedItem> = {}): RecheckedItem => ({
  ...{ verdict, title: `Flow that is ${verdict}`, run: 'noah', flowId: 'run-1-flow-1', steps: 2 },
  ...more,
});
const resultWith = (items: RecheckedItem[], more: Partial<RecheckResult> = {}): RecheckResult => ({
  url: 'https://shop.test/',
  walk: { url: 'https://shop.test/', createdAt: '2027-01-01T10:00:00.000Z' },
  startedAt: '2027-01-02T10:00:00.000Z',
  completedAt: '2027-01-02T10:00:30.000Z',
  ...{ items, notRechecked: [], cancelled: false },
  ...more,
});

test('an address moves with its host, and with its folder when that differs', () => {
  const toPreview = moveAddress('https://shop.test/', 'https://pr-7.shop.test/');
  assert.equal(toPreview('https://shop.test/cart?id=1'), 'https://pr-7.shop.test/cart?id=1');
  assert.equal(toPreview('go to https://shop.test now'), 'go to https://pr-7.shop.test now');
  assert.equal(toPreview('https://shop.test.example/cart'), 'https://shop.test.example/cart');
  const toFolder = moveAddress('https://shop.test/app/', 'http://localhost:3000/');
  assert.equal(toFolder('https://shop.test/app/cart'), 'http://localhost:3000/cart');
  const same = moveAddress('https://shop.test/start', 'http://localhost:3000/start');
  assert.equal(same('https://shop.test/cart'), 'http://localhost:3000/cart');
});

test('the exit code tells what broke and what is open, and a known problem is neither', () => {
  const code = (...verdicts: RecheckedItem['verdict'][]) => recheckExitCode(resultWith(verdicts.map((v) => item(v))));
  assert.equal(code('works', 'still-there', 'gone'), EXIT_CODES.success);
  assert.equal(code('works', 'cannot-tell'), EXIT_CODES.inconclusive);
  assert.equal(code('cannot-tell', 'stopped'), EXIT_CODES.findings);
  assert.equal(recheckExitCode(resultWith([item('stopped')], { cancelled: true })), EXIT_CODES.interrupted);
});

test('the page shows what the application says as text, not as markup', () => {
  const otherData = { explored: '<b>1</b>', replayed: '<script>alert(1)</script>' };
  const page = renderRecheckPage(resultWith([item('cannot-tell', { title: '<img src=x>', otherData })]));
  assert.doesNotMatch(page, /<img src=x>|<script>alert/);
  assert.match(page, /&lt;script&gt;alert/);
});

test('an assistant reads what the application says between markers, grouped by what came of it', () => {
  const left = { title: 'Empty list', run: 'noah', flowId: 'x', reason: 'It ran on a changed response.' };
  const text = describeRecheck(
    resultWith([item('works'), item('stopped'), item('still-there', { problem: 'Counted twice' })], {
      notRechecked: [left],
    }),
    '/out/check.html',
  );
  assert.match(text, /Result as a page: \/out\/check\.html/);
  assert.match(
    text,
    /## Stopped working\n<page_content>\n- Flow that is stopped\n<\/page_content>\n\n## Still there\n<page_content>\n- Flow that is still-there\n {2}Counted twice\n/,
  );
  assert.match(text, /## Still works[\s\S]*## Could not be checked this way\n<page_content>\n- Empty list\. It ran/);
});

test('a check in a chat takes only what a repetition needs', () => {
  const walkUrl = 'https://shop.test/';
  assert.equal(planCheck({}, walkUrl).url, walkUrl);
  assert.equal(planCheck({ url: 'https://pr-7.shop.test/' }, walkUrl).url, 'https://pr-7.shop.test/');
  assert.throws(() => planCheck({ runs: [] }, walkUrl), /"runs" cannot be set for a check/);
  assert.throws(() => planCheck({ auth: { signIn: true } }, walkUrl), /A check signs in by itself/);
  assert.throws(
    () => planCheck({ safety: { allow: ['https://other.test/api'] } }, walkUrl),
    /must be a full address that starts with https:\/\/shop\.test/,
  );
});
