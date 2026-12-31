import assert from 'node:assert/strict';
import test from 'node:test';
import { SharedAddress, type ObservedAction } from '../../src/agent/shared-address.js';

const APP = 'https://app.test';
const UPDATE = `POST ${APP}/update`;
const page = { url: `${APP}/`, snapshot: '- heading "Tasks"' };

function observe(shared: SharedAddress, locator: string, change: Partial<ObservedAction> = {}): string | undefined {
  shared.observe({
    toolCall: { id: '1', name: 'click', input: { locator } },
    notSent: [UPDATE],
    network: [],
    before: page,
    after: page,
    ...change,
  });
  return shared.found;
}

const create = () => new SharedAddress(new Set([APP]));

test('three different actions stopped at one address, none of which moved the page, show it', () => {
  const shared = create();
  assert.equal(observe(shared, 'text="Done"'), undefined);
  assert.equal(observe(shared, 'text="Done"'), undefined, 'the same action again says nothing new');
  assert.equal(observe(shared, 'text="Search"'), undefined);
  assert.equal(observe(shared, 'text="Delete"'), UPDATE);
});

test('statistics sent while the page goes on do not count', () => {
  const shared = create();
  const after = { ...page, snapshot: '- heading "Done tasks"' };
  for (const name of ['Open', 'Done', 'All', 'Mine']) assert.equal(observe(shared, name, { after }), undefined);
});

test('an application that answers most of its actions does not have such an address', () => {
  const shared = create();
  const network = [{ method: 'GET', url: `${APP}/api/tasks`, status: 200, fromScript: true }];
  for (const name of ['Open', 'Done', 'All']) observe(shared, name, { notSent: [], network });
  for (const name of ['Add', 'Rename', 'Delete']) assert.equal(observe(shared, name), undefined);
  assert.equal(observe(shared, 'Archive'), UPDATE);
});

test('what another site answers says nothing about the application', () => {
  const shared = create();
  const network = [{ method: 'GET', url: 'https://statistics.test/hit', status: 200, fromScript: true }];
  observe(shared, 'Open', { network });
  observe(shared, 'Done', { network });
  assert.equal(observe(shared, 'All', { network }), UPDATE);
});

test('actions stopped at addresses of their own do not add up', () => {
  const shared = create();
  for (const name of ['add', 'rename', 'delete']) {
    assert.equal(observe(shared, name, { notSent: [`POST ${APP}/api/${name}`] }), undefined);
  }
});
