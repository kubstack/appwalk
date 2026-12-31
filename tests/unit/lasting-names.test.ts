import assert from 'node:assert/strict';
import test from 'node:test';
import { findLastingLocators, withLastingLocators } from '../../src/verify/lasting-names.js';

const URL = 'http://app.test/';
const page = (names: string[], url = URL, role = 'button') => ({
  url,
  snapshot: names.map((name) => `- ${role} "${name}"`).join('\n'),
});

/** The locator of a click as it runs again, when the walk saw these pages. */
function looksFor(locator: string, pages: Array<ReturnType<typeof page>>, tool = 'click'): unknown {
  const step = { toolCall: { name: tool, input: { locator } } };
  return withLastingLocators([step], findLastingLocators([step], pages))[0]!.toolCall.input.locator;
}

/** The pattern for the name of a button on a page with these others, or the name itself when it stays. */
function clicked(name: string, others: string[] = [], ...later: string[][]): string {
  const pages = [page([name, ...others]), ...later.map((names) => page(names))];
  const locator = String(looksFor(`role=button[name="${name}"]`, pages));
  return /^role=button\[name=(?:"(.*)"|\/\^(.*)\$\/)\]$/.exec(locator)!.slice(1).find(Boolean)!;
}

const N = '\\d+(?:[.,]\\d+)*';

test('an element named by a relative time is looked for by the rest of its name', () => {
  assert.equal(clicked('Due date in 3 minutes'), 'Due date .+');
  assert.equal(clicked('Due date in a month'), 'Due date .+');
  assert.equal(clicked('Edited 3m ago (you) 1/2'), 'Edited .+ \\(you\\) 1\\/2');
  assert.equal(clicked('Termín za 3 minuty'), 'Termín .+');
  assert.equal(clicked('Fällig vor einer Stunde'), 'Fällig .+');
});

test('a number written as a count may be any other', () => {
  assert.equal(clicked('Tasks (1)'), `Tasks \\(${N}\\)`);
  assert.equal(clicked('Orders (1,204)'), `Orders \\(${N}\\)`);
  assert.equal(clicked('1204 comments'), `${N} comments`);
  assert.equal(clicked('Topic 4 open · 2 done'), `Topic ${N} open · ${N} done`);
  assert.equal(clicked('Notes 2 new, seen 5 minutes ago'), `Notes ${N} new, seen .+`);
});

test('a number that says which element it is stays', () => {
  const names = [
    ...['Page 2', 'Order #12 open', 'INV-12 open', 'Order 1010 details', 'Pay INV-2026-0005', 'Remove e01'],
    ...['28 Feb 2026', 'Sat 28 Feb open', 'února 5 volno', 'Slot 9 AM free', 'Report (2026)', 'Buy for 5 USD now'],
    ...['Pay 5 Kč now', '$ 5 off', 'Call (555) 123', 'rubric_v2.csv', '12:30 start', 'Sign in with Google', '(5)'],
  ];
  for (const name of names) assert.equal(clicked(name), name);
});

test('what the walk saw change may change again', () => {
  assert.equal(clicked('Inbox 5', [], ['Inbox 6']), `Inbox ${N}`);
  assert.equal(clicked('Topic 4 open + item', [], ['Topic 3 open · 1 done + item']), `Topic ${N}(?:\\D.*)?`);
  assert.equal(clicked('Topic 4 open', [], ['Topic 5 open']), `Topic ${N} open`);
  assert.equal(clicked('Order #12', [], ['Order #13']), 'Order #12');
});

test('a name stays when a page of that address has another element the rest of it fits', () => {
  assert.equal(clicked('Remind in 5 minutes', ['Remind in 10 minutes']), 'Remind in 5 minutes');
  assert.equal(clicked('Image 1', ['Image 2'], ['Image 3']), 'Image 1');
  assert.equal(clicked('Room 1 free', [], ['Room 1 free', 'Room 2 free']), 'Room 1 free');
  const elsewhere = [page(['Tasks (1)']), page(['Tasks (2)', 'Tasks (3)'], `${URL}all`)];
  assert.equal(looksFor('role=button[name="Tasks (1)"]', elsewhere), `role=button[name=/^Tasks \\(${N}\\)$/]`);
  // Other roles are no other choice, and neither is what the walk never saw.
  const link = [page(['Tasks (1)']), page(['Tasks (2)'], URL, 'link')];
  assert.equal(looksFor('role=button[name="Tasks (1)"]', link), `role=button[name=/^Tasks \\(${N}\\)$/]`);
  assert.equal(looksFor('role=button[name="Tasks (1)"]', [page(['Other'])]), 'role=button[name="Tasks (1)"]');
});

test('an element is found so by its text, by its position and in a frame too', () => {
  assert.equal(
    looksFor('text="Apply 2 covers"', [page(['Apply 2 covers'])]),
    `text=/^\\s*Apply\\s+${N}\\s+covers\\s*$/`,
  );
  const twice = looksFor('role=button[name="Tasks (1)"] >> nth=1', [page(['Tasks (1)', 'Tasks (1)'])]);
  assert.equal(twice, `role=button[name=/^Tasks \\(${N}\\)$/] >> nth=1`);
  const framed = { url: URL, snapshot: '- iframe\n\nInside frame=#app:\n- button "Tasks (1)"' };
  const inFrame = 'frame=#app >> role=button[name="Tasks (1)"]';
  assert.equal(looksFor(inFrame, [framed]), `frame=#app >> role=button[name=/^Tasks \\(${N}\\)$/]`);
  assert.equal(looksFor(inFrame, [page(['Tasks (1)'])]), inFrame, 'the page itself is another place');
});

test('what a check looks for stays as it was', () => {
  const locator = 'role=button[name="Tasks (1)"]';
  assert.equal(looksFor(locator, [page(['Tasks (1)'])], 'verifyExpectation'), locator);
});
