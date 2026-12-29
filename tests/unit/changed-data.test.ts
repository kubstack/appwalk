import assert from 'node:assert/strict';
import test from 'node:test';
import type { NetworkEntry } from '../../src/evidence/recorder.js';
import { findChangedData, type ComparedPages, type ExploredPage } from '../../src/verify/changed-data.js';

const URL_OF_PAGE = 'https://example.test/home';
const saved = [{ method: 'POST', url: 'https://example.test/api', status: 200 }] as NetworkEntry[];

function page(texts: string[], network?: NetworkEntry[], url = URL_OF_PAGE): ExploredPage {
  return { url, snapshot: ['- main:', ...texts.map((text) => `  - text: ${text}`)].join('\n'), network };
}

function find(pages: Partial<ComparedPages>) {
  return findChangedData({
    before: [],
    explored: [],
    after: [],
    earlierReplays: [],
    replayed: [],
    ownNames: [],
    ...pages,
  });
}

const STEP_1 = page(['Quests', 'Step 1 of 6', 'Bread']);
const STEP_2 = page(['Quests', 'Step 2 of 6', 'Bread']);

test('a replay that starts where the flow had ended names what differs', () => {
  const explored = [STEP_1, page(['Quests', 'Step 2 of 6', 'Bread'], saved)];
  assert.deepEqual(find({ explored, replayed: [STEP_2] }), {
    afterStep: 0,
    url: URL_OF_PAGE,
    texts: [{ explored: 'Step 1 of 6', replayed: 'Step 2 of 6' }],
  });
});

test('what a later flow or an earlier replay changed counts too', () => {
  const changed = { afterStep: 0, url: URL_OF_PAGE, texts: [{ explored: '470', replayed: '515' }] };
  const pages = { explored: [page(['470'])], replayed: [page(['515'])] };
  assert.deepEqual(find({ ...pages, after: [page(['515'], saved)] }), changed);
  assert.deepEqual(find({ ...pages, earlierReplays: [page(['515'])] }), changed);
});

test('a page that differs by itself is no changed data', () => {
  const explored = [page(['10:01']), page(['10:02'], saved)];
  assert.equal(find({ explored, replayed: [page(['10:09'])] }), undefined, 'a clock moves on past what was seen');
  const rotating = [page(['Tip B']), page(['Tip A']), page(['Tip B'], saved)];
  assert.equal(
    find({ before: [page(['Tip B'])], explored: rotating.slice(1), replayed: [page(['Tip B'])] }),
    undefined,
  );
});

test('without a write nothing was changed by exploring', () => {
  assert.equal(find({ explored: [STEP_1, STEP_2], replayed: [STEP_2] }), undefined);
});

test('another page than while exploring is not compared, the ones after it are', () => {
  const elsewhere = page(['Step 2 of 6'], undefined, 'https://example.test/home?page=shop');
  const explored = [STEP_1, STEP_1, page(['Quests', 'Step 2 of 6', 'Bread'], saved)];
  assert.equal(find({ explored, replayed: [elsewhere] }), undefined);
  assert.equal(find({ explored, replayed: [elsewhere, STEP_2] })?.afterStep, 1);
});

test('the symbols of an icon font and a record of the flow itself are left out', () => {
  const explored = [page(['Home', 'No notes']), page(['\uf015 Home', 'Buy milk'], saved)];
  assert.equal(find({ explored, replayed: [page(['\uf015 Home', 'Buy milk'])], ownNames: ['Buy milk'] }), undefined);
});
