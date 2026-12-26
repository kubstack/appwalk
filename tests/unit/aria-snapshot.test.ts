import assert from 'node:assert/strict';
import test from 'node:test';
import { firstHeadingName, treeLineText } from '../../src/codegen/aria-snapshot.js';

test('reads a plain heading', () => {
  assert.equal(firstHeadingName('- heading "Order confirmed" [level=1]'), 'Order confirmed');
});

test('keeps double quotes and backslashes the snapshot escapes', () => {
  assert.equal(firstHeadingName('- heading "Order \\"Deluxe\\" confirmed" [level=1]'), 'Order "Deluxe" confirmed');
  assert.equal(firstHeadingName('- heading "C:\\\\temp\\\\new" [level=2]'), 'C:\\temp\\new');
  assert.equal(firstHeadingName('- heading "a\\\\\\"b" [level=2]'), 'a\\"b');
});

test('undoes the YAML apostrophe doubling only when the whole line is wrapped in single quotes', () => {
  // Wrapped (Playwright does this when the key needs YAML quoting, e.g. it contains ": "): '' is one '.
  assert.equal(firstHeadingName(`- 'heading "mine: It''s \\"ok\\"" [level=2]'`), 'mine: It\'s "ok"');
  // Not wrapped: two apostrophes in a row are just two apostrophes.
  assert.equal(firstHeadingName(`- heading "Rock ''n'' roll" [level=2]`), "Rock ''n'' roll");
  assert.equal(firstHeadingName(`- heading "It's done" [level=2]`), "It's done");
});

test('reads the first heading, wrapped or not, and ignores lines that are not headings', () => {
  const snapshot = [
    '- paragraph: "not a heading"',
    `- 'heading "first: one" [level=1]':`,
    '  - text: x',
    '- heading "second" [level=2]',
  ].join('\n');
  assert.equal(firstHeadingName(snapshot), 'first: one');
  assert.equal(firstHeadingName('- link "home"\n- button "go"'), undefined);
});

test('a heading without a name or with an unreadable escape yields no assertion instead of a wrong one', () => {
  assert.equal(firstHeadingName('- heading [level=1]'), undefined);
  assert.equal(firstHeadingName('- heading "bad \\q escape" [level=1]'), undefined);
});

test('the text of a tree line is its value, else its name, decoded from either quoting', () => {
  assert.equal(treeLineText('- status: Profile saved.'), 'Profile saved.');
  assert.equal(treeLineText('  - alert: "Saved: all 3 items"'), 'Saved: all 3 items');
  assert.equal(treeLineText("- paragraph: 'It''s done'"), "It's done");
  assert.equal(treeLineText('- heading "Thank you for your order" [level=1]'), 'Thank you for your order');
  assert.equal(treeLineText(`- 'heading "Done: it''s \\"ok\\"" [level=2]':`), 'Done: it\'s "ok"');
  assert.equal(treeLineText('- text: Added to your cart.'), 'Added to your cart.');
  assert.equal(treeLineText('- separator'), undefined);
  assert.equal(treeLineText('not a tree line'), undefined);
});
