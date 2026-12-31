import assert from 'node:assert/strict';
import test from 'node:test';
import { generateSpec } from '../../src/codegen/spec.js';
import type { FlowEntries } from '../../src/codegen/suite-types.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';
import type { ExpectationObservation } from '../../src/types.js';

// Which numbers of a check a generated test keeps: the ones the flow can have brought about, not the ones it came across.

const HOME = 'https://example.test/';
const SERIES = `${HOME}series`;

function step(
  name: string,
  input: Record<string, unknown> = {},
  url = SERIES,
  extra: Partial<EvidenceEntry> = {},
): EvidenceEntry {
  return {
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name, input },
    result: { url, snapshot: '- main: Series' },
    network: [],
    console: [],
    ...extra,
  };
}

function check(
  input: Partial<ExpectationObservation>,
  status: ExpectationObservation['status'] = 'met',
): EvidenceEntry {
  const expectation = { expectationIndex: 1, status, detail: '', ...input } as ExpectationObservation;
  return step('verifyExpectation', { expectationIndex: 1, ...input }, SERIES, {
    result: { url: SERIES, snapshot: '- main: Series', expectation },
  });
}

const COUNTS = { assertion: 'containsText', locator: 'main', value: '1 active · 3 archived' } as const;
const OPENED = step('navigate', { url: SERIES });

function specOf(entries: EvidenceEntry[], flow: Partial<FlowEntries> = {}): string {
  return generateSpec([{ name: 'Series', startUrl: HOME, entries, ...flow }], { url: HOME });
}

const EXACT = /toContainText\('1 active · 3 archived'\)/;
const ANY = /locator\('main'\)\)\.toContainText\(new RegExp\('\\\\d\+\S*\\\\s\*active/;

test('a flow that only opened pages leaves the numbers of its checks open', () => {
  assert.match(specOf([OPENED, check(COUNTS)]), ANY);
  assert.match(specOf([step('click', { locator: 'text="Series"' }), step('scroll'), check(COUNTS)]), ANY);
});

test('an application that reads its data with a POST is no different', () => {
  const network = [{ method: 'POST', url: `${HOME}graphql`, status: 200 }];
  for (const [name, input] of [
    ['navigate', { url: SERIES }],
    ['click', { locator: 'role=link[name="Series"]' }],
  ] as const) {
    assert.match(specOf([step(name, input, SERIES, { network }), check(COUNTS)]), ANY, name);
  }
});

test('a number the flow can have brought about stays', () => {
  const written = [{ method: 'POST', url: `${HOME}api/series`, status: 201 }] as EvidenceEntry['network'];
  for (const [what, before] of Object.entries({
    typed: step('fill', { locator: '#amount', value: '3' }),
    chosen: step('select', { locator: '#state', value: 'active' }),
    'clicked without leaving the page': step('click', { locator: 'text="Add"' }),
    saved: step('click', { locator: 'text="Create"' }, `${SERIES}/new`, { network: written }),
    'put into the address': step('navigate', { url: `${SERIES}?amount=500` }, `${SERIES}?amount=500`),
  })) {
    assert.match(specOf([OPENED, before, check(COUNTS)]), EXACT, what);
  }
});

test('the numbers of a user expectation and of a check that shows a problem stay', () => {
  assert.match(specOf([OPENED, check(COUNTS)], { checksUserExpectations: true }), EXACT);
  assert.match(
    specOf([OPENED, check(COUNTS, 'violated')], { reportsProblem: true }),
    /toContainText\(new RegExp\('1\\\\s\*active\\\\s\*·\\\\s\*3\\\\s\*archived'\)\)/,
  );
});

test('the other ways to check a number are left open too', () => {
  const counted = specOf([OPENED, check({ assertion: 'count', locator: 'article', expectedCount: 4 })]);
  assert.match(counted, /locator\('article'\)\)\.not\.toHaveCount\(0\);/);
  const none = specOf([OPENED, check({ assertion: 'count', locator: '.error', expectedCount: 0 })]);
  assert.match(none, /locator\('\.error'\)\)\.toHaveCount\(0\);/);
  const seen = specOf([OPENED, check({ assertion: 'visible', locator: 'text="3 archived"' })]);
  assert.match(seen, /locator\('body'\)\)\.toContainText\(new RegExp\('\\\\d\+\S*\\\\s\*archived'\)\);/);
  const plain = specOf([OPENED, check({ assertion: 'visible', locator: 'text="Archived"' })]);
  assert.match(plain, /locator\('text="Archived"'\)\)\.toBeVisible\(\);/);
});
