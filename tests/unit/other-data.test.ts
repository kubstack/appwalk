import assert from 'node:assert/strict';
import test from 'node:test';
import type { NetworkEntry } from '../../src/evidence/recorder.js';
import type { ExploredPage } from '../../src/verify/changed-data.js';
import { findOtherData } from '../../src/verify/other-data.js';

const SITE = 'https://example.test';
const saved = [{ method: 'POST', url: `${SITE}/api`, status: 200 }] as NetworkEntry[];

function page(texts: string[], { network, path = '/home' }: { network?: NetworkEntry[]; path?: string } = {}) {
  const snapshot = ['- main:', ...texts.map((text) => `  - text: ${text}`)].join('\n');
  return { url: SITE + path, snapshot, network } satisfies ExploredPage;
}

const press = { name: 'click', input: { locator: 'role=button[name="Save"]' } };
const open = { name: 'click', input: { locator: 'role=row[name="Household"]' } };
const TOTAL = { locator: '#total', value: 'Total 450 CZK' };

function find(pages: Partial<Parameters<typeof findOtherData>[0]>, failed: Record<string, unknown> = TOTAL) {
  return findOtherData({ explored: [], replayed: [], steps: [], freshPart: 'zzqqx', ...pages }, failed);
}

test('a number that differs before the flow saved anything is other data', () => {
  const pages = { explored: [page(['Orders', 'Total 500 CZK'])], replayed: [page(['Orders', 'Total 700 CZK'])] };
  assert.deepEqual(find(pages), {
    afterStep: 0,
    url: `${SITE}/home`,
    explored: 'Total 500 CZK',
    replayed: 'Total 700 CZK',
  });
});

test('a difference that has nothing to do with the failure explains nothing', () => {
  const pages = { explored: [page(['Tip: use tabs', 'Orders'])], replayed: [page(['Tip: use lists', 'Orders'])] };
  assert.equal(find(pages), undefined);
  assert.equal(find({ explored: pages.explored, replayed: pages.explored }), undefined);
});

test('what differs only after the flow saved something is its own doing', () => {
  const explored = [page(['Total 500 CZK']), page(['Total 450 CZK'], { network: saved })];
  const replayed = [page(['Total 500 CZK']), page(['Total 500 CZK'])];
  assert.equal(find({ explored, replayed, steps: [press] }), undefined);
});

test('a request that an application sends only to open something is no change', () => {
  const explored = [page(['Files']), page(['Total 500 CZK'], { network: saved })];
  const replayed = [page(['Files']), page(['Total 700 CZK'])];
  assert.equal(find({ explored, replayed, steps: [open] })?.afterStep, 1);
});

test('a record with another id in another copy of the application is on the same page', () => {
  const ids = ['16a471b0-2013-464b-8b36-baf3b6826cc7', '320b10b1-add9-4d73-9350-38aba23cb882'];
  const [explored, replayed] = [
    page(['Checking', 'Total 500 CZK'], { path: `/accounts/${ids[0]}` }),
    page(['Checking', 'Total 700 CZK'], { path: `/accounts/${ids[1]}` }),
  ];
  assert.ok(find({ explored: [explored], replayed: [replayed] }));
  const elsewhere = { ...replayed, url: `${SITE}/login` };
  assert.equal(find({ explored: [explored], replayed: [elsewhere] }), undefined, 'another page is not compared');
});

test('a record that is not there explains any failure on its page', () => {
  const failed = { locator: 'role=button[name="Pay"]' };
  const explored = [page(['Order 5', 'Two lamps', 'Paid by card', 'Shop'], { path: '/orders/5' })];
  assert.ok(find({ explored, replayed: [page(['Not found', 'Go back', 'Shop'], { path: '/orders/5' })] }, failed));
  const alike = page(['Order 5', 'Two lamps', 'Not paid', 'Shop'], { path: '/orders/5' });
  assert.equal(find({ explored, replayed: [alike] }, failed), undefined);
});
