import assert from 'node:assert/strict';
import test from 'node:test';
import type { Page } from 'playwright';
import { CreatedNumberReader, findCreatedNumbers, replaceNumbers } from '../../src/verify/created-numbers.js';
import type { NamedStep } from '../../src/verify/own-names.js';

// A record the flow creates gets a new number on every run, so a step that names the explored number would work with
// an old record when the flow is replayed.

const APP = 'https://shop.test';
const NEW_NAME = 'kq7x';
const start = { startUrl: `${APP}/`, startSnapshot: '- link "Order #1002"\n- contentinfo: Server time 2026' };

const state = (snapshot: string, path = '/') => ({ url: `${APP}${path}`, snapshot });

function step(name: string, input: Record<string, unknown>, snapshot: string, { path = '/', wrote = false } = {}) {
  return {
    toolCall: { name, input },
    result: { actionResult: '', ...state(snapshot, path), consoleErrors: [], networkFailures: [] },
    network: wrote ? [{ url: `${APP}/api/orders`, method: 'POST', status: 201, resourceType: 'fetch' }] : [],
  } as unknown as NamedStep;
}

const click = (locator: string, snapshot: string, options = {}) => step('click', { locator }, snapshot, options);
const found = (steps: NamedStep[]) => findCreatedNumbers(steps, start, NEW_NAME).map(({ number }) => number);
const reader = (steps: NamedStep[], ...known: string[]) =>
  new CreatedNumberReader(findCreatedNumbers(steps, start, NEW_NAME), NEW_NAME, [
    ...steps.map(({ result }) => result!),
    ...known.map((snapshot) => state(snapshot)),
  ]);
const place = (snapshot: string, options = {}) =>
  click('role=button[name="Place"]', snapshot, { wrote: true, ...options });

test('a number that first appears after the flow wrote something, and that a later step names, is a created record', () => {
  assert.deepEqual(found([place('- status: Order #1010 confirmed'), click('text="Order #1010"', '')]), ['1010']);
  assert.deepEqual(found([place('- status: Order #1010 confirmed'), click('a[href="/orders/1010"]', '')]), ['1010']);
  assert.deepEqual(found([place('- status: Order #1010 confirmed'), click('text="Close"', '')]), []);
});

test('a number already on a page before the write is an existing record, not a created one', () => {
  const steps = [click('text="Orders"', '- link "Order #1005"'), place('- link "Order #1005"')];
  assert.deepEqual(found([...steps, click('text="Order #1005"', '')]), []);
  assert.deepEqual(found([place('- link "Order #1002"'), click('text="Order #1002"', '')]), []);
});

test('nothing is created before the flow writes, and a number no page showed is not a record', () => {
  assert.deepEqual(found([click('text="Show"', '- link "Order #1010"'), click('text="Order #1010"', '')]), []);
  assert.deepEqual(found([place('- status: Saved'), step('navigate', { url: `${APP}/orders/1001` }, '')]), []);
});

test('counts, amounts, dates and positions are values, and a check of a plain value stays as it is', () => {
  const page = '- status: Page 2 of 12 saved\n- text: 1500 Kč\n- text: 2027-01-15\n- text: 250 results';
  for (const locator of ['text="Page 2" >> nth=12', 'text="1500 Kč"', 'text="2027-01-15"'])
    assert.deepEqual(found([place(page), click(locator, '')]), [], locator);
  assert.deepEqual(found([place(page), step('verifyExpectation', { locator: 'text="250 results"' }, '')]), []);
});

test('the replay takes the new number from the message, also when other new records are listed', () => {
  const read = reader([place('- status: Order #1010 was placed'), click('text="Order #1010"', '')]);
  read.observe(state('- link "Order #1010"'), -1);
  read.observe(state('- link "Order #1010"\n- link "Order #1011"\n- status: Order #1012 was placed'), 0);
  assert.deepEqual(read.fill({ locator: 'text="Order #1010"' }), { locator: 'text="Order #1012"' });
  assert.equal(read.asExplored('- link "Order #1012"'), '- link "Order #1010"');
  const [source] = read.sourcesForTest();
  assert.equal(source!.afterStep, 0);
  assert.equal(new RegExp(source!.pattern!, 'mu').exec('- status: Order #77 was placed')?.[1], '77');
});

test('without a message, the name the flow typed tells its record', () => {
  const row = (number: string, name: string) => `- row "INV-2027-${number} ${name} pending"`;
  const read = reader([place(row('0003', `Garden ${NEW_NAME}`)), click('role=button[name="Pay INV-2027-0003"]', '')]);
  read.observe(state(`${row('0003', 'Garden')}\n${row('0004', 'Bakery')}\n${row('0005', `Garden ${NEW_NAME}`)}`), 0);
  assert.equal(read.fill('Pay INV-2027-0003'), 'Pay INV-2027-0005');
  const [source] = read.sourcesForTest();
  assert.ok(source!.pattern && !source!.pattern.includes(NEW_NAME), 'a generated test types a name of its own');
});

test('a record told only by being new is used in the replay, but a generated test has no place to read it', () => {
  const read = reader([place('- link "#1010"'), click('text="#1010"', '')]);
  read.observe(state('- link "#1010"\n- link "#1011"'), 0);
  assert.equal(read.fill('text="#1010"'), 'text="#1011"');
  assert.deepEqual(read.sourcesForTest(), [{ number: '1010', afterStep: 0 }]);
});

test('a step fails rather than use the old record when several new ones could be the one', async () => {
  const read = reader([place('- link "#1010"'), click('text="#1010"', '')]);
  const page = state('- link "#1010"\n- link "#1011"\n- link "#1012"');
  read.observe(page, 0);
  await assert.rejects(
    read.renew({ locator: 'text="#1010"' }, {} as Page, async () => page),
    /several new numbers \(1011, 1012\)/,
  );
});

test('an application that gives the same number again keeps the explored one', async () => {
  const steps = [place('- status: Order #1010 was placed'), click('text="Order #1010"', '')];
  const read = reader(steps);
  read.observe(state('- status: Order #1010 was placed'), 0);
  const input = { locator: 'text="Order #1010"' };
  assert.deepEqual(await read.renew(input, {} as Page, async () => state('- status: Order #1010 was placed')), input);
  assert.deepEqual(read.sourcesForTest(), []);
});

test('a number is replaced only where it names the record', () => {
  const numbers = new Map([['1010', '1012']]);
  assert.equal(replaceNumbers('Order #1010 for 1010 Kč, 21010', numbers), 'Order #1012 for 1010 Kč, 21010');
});
