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

const opened = (path: string, notSent: string[] = []): Partial<ObservedAction> => ({
  toolCall: { id: '1', name: 'navigate', input: { url: `${APP}${path}` } },
  notSent,
  after: { url: `${APP}${path}`, snapshot: `- heading "${path}"` },
});

test('a page that itself sends to the address as it opens does not speak against it', () => {
  const shared = create();
  for (const path of ['/a', '/b', '/c', '/d']) assert.equal(observe(shared, path, opened(path, [UPDATE])), undefined);
  observe(shared, 'Done');
  observe(shared, 'Search');
  assert.equal(observe(shared, 'Delete'), UPDATE);
});

test('a page that a service worker passes on is not an answer to a script', () => {
  const shared = create();
  for (const path of ['/a', '/b', '/c', '/d']) {
    const document = { method: 'GET', url: `${APP}${path}`, status: 200 };
    const network = [document, { ...document, fromScript: true }];
    observe(shared, path, { ...opened(path, [UPDATE]), network });
  }
  observe(shared, 'Done');
  observe(shared, 'Search');
  assert.equal(observe(shared, 'Delete'), UPDATE);
});

test('a page that a script fetches by itself is an answer', () => {
  const shared = create();
  const network = [{ method: 'GET', url: page.url, status: 200, fromScript: true }];
  for (const name of ['Open', 'Done', 'All']) observe(shared, name, { network });
  for (const name of ['Add', 'Rename', 'Delete']) assert.equal(observe(shared, name), undefined);
});

test('pages that open without the address speak against it, as in a shop with one address for its cart', () => {
  const shared = create();
  for (const path of ['/a', '/b', '/c', '/d']) observe(shared, path, opened(path));
  for (const name of ['Add one', 'Add two', 'Add three']) assert.equal(observe(shared, name), undefined);
});

test('statistics sent as a page opens and with every action are not taken for the address', () => {
  const own = `POST ${APP}/collect`;
  const shared = create();
  for (const path of ['/a', '/b', '/c', '/d']) observe(shared, path, opened(path, [own]));
  for (const name of ['Add one', 'Add two', 'Add three']) {
    assert.equal(observe(shared, name, { notSent: [`POST ${APP}/cart`, own] }), undefined);
  }
  const others = 'POST https://statistics.test/collect';
  const other = create();
  for (const path of ['/a', '/b', '/c', '/d']) observe(other, path, opened(path, [others]));
  for (const name of ['Menu', 'Help', 'More']) assert.equal(observe(other, name, { notSent: [others] }), undefined);
});

test('statistics of another site do not hide the address', () => {
  const shared = create();
  const notSent = [UPDATE, 'POST https://statistics.test/collect'];
  observe(shared, 'Done', { notSent });
  observe(shared, 'Search', { notSent });
  assert.equal(observe(shared, 'Delete', { notSent }), UPDATE);
});

const OWN_STATISTICS = `POST ${APP}/collect`;
const changed = (name: string, notSent: string[]): Partial<ObservedAction> => ({
  notSent,
  after: { ...page, snapshot: `- heading "${name}"` },
});

test('an address that the page goes on without is not the one it needs, even if some clicks show nothing', () => {
  const shared = create();
  for (const path of ['/a', '/b', '/c', '/d']) observe(shared, path, opened(path, [OWN_STATISTICS]));
  for (const name of ['Menu', 'Prices', 'More']) observe(shared, name, changed(name, [OWN_STATISTICS]));
  for (const name of ['Copy link', 'Copy code', 'Copy address']) {
    assert.equal(observe(shared, name, { notSent: [OWN_STATISTICS] }), undefined);
  }
});

test('what a step puts into the page itself does not show that the page goes on', () => {
  const shared = create();
  for (const [name, input] of Object.entries({
    fill: { locator: '#search', value: 'lamp' },
    select: { locator: '#sort', value: 'price' },
    check: { locator: '#new' },
  })) {
    const toolCall = { id: '1', name, input };
    observe(shared, name, { ...changed(name, [UPDATE]), toolCall });
  }
  observe(shared, 'Done');
  observe(shared, 'Search');
  assert.equal(observe(shared, 'Delete'), UPDATE);
});

test('statistics that go along with every action do not hide the address', () => {
  const shared = create();
  const both = [OWN_STATISTICS, UPDATE];
  for (const path of ['/a', '/b', '/c', '/d']) observe(shared, path, opened(path, both));
  observe(shared, 'Menu', changed('Menu', [OWN_STATISTICS]));
  observe(shared, 'Done', { notSent: both });
  observe(shared, 'Search', { notSent: both });
  assert.equal(observe(shared, 'Delete', { notSent: both }), UPDATE);
});

test('of two addresses that always go together, nobody can tell which one the actions need', () => {
  const shared = create();
  for (const name of ['Done', 'Search', 'Delete', 'Archive']) {
    assert.equal(observe(shared, name, { notSent: [OWN_STATISTICS, UPDATE] }), undefined);
  }
});

test('a step that only looks at the page needs nothing, so what is stopped meanwhile does not count', () => {
  const shared = create();
  for (const [name, input] of Object.entries({
    verifyExpectation: { locator: 'h1' },
    waitFor: { locator: 'h1' },
    hover: { locator: '#menu' },
    scroll: { y: 400 },
  })) {
    assert.equal(observe(shared, name, { toolCall: { id: '1', name, input } }), undefined);
  }
});
