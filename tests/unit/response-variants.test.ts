import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyResponseVariant,
  extractResponseFixtures,
  parseResponseVariantsDetailed,
  selectFixture,
} from '../../src/response/variants.js';
import { validateResponseVariant } from '../../src/artifacts/manifest-validation.js';
import type { ArtifactValidationIssue } from '../../src/artifacts/validation-primitives.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';
import { createOriginPolicy } from '../../src/safety/origin-policy.js';

const parseResponseVariants = (...args: Parameters<typeof parseResponseVariantsDetailed>) =>
  parseResponseVariantsDetailed(...args).variants;

const applicationUrl = 'https://example.test';
const apiUrl = `${applicationUrl}/api/orders/42`;
const applicationOrigins = createOriginPolicy(applicationUrl).allowed;

function evidence(): EvidenceEntry[] {
  return [
    {
      index: 0,
      flowIndex: 0,
      timestamp: new Date(0).toISOString(),
      network: [
        { method: 'GET', url: apiUrl, status: 200, body: { status: 'pending', total: 10 } },
        { method: 'GET', url: apiUrl, status: 200, body: { status: 'shipped', total: 10 } },
      ],
      console: [],
    },
  ];
}

test('keeps repeated responses and assigns occurrences', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  assert.equal(fixtures.length, 2);
  assert.deepEqual(
    fixtures.map((fixture) => fixture.occurrence),
    [1, 2],
  );
  assert.equal('urlPattern' in fixtures[0]!, false, 'a fixture answers only its exact URL');
});

test('applies a variant to the selected response occurrence', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  const variants = parseResponseVariants(
    JSON.stringify([
      {
        name: 'Second response is cancelled',
        sourceMethod: 'GET',
        sourceUrl: apiUrl,
        sourceOccurrence: 2,
        patches: [{ path: '$.status', value: 'cancelled' }],
        expectation: { assertion: 'containsText', locator: 'text=Cancelled', value: 'Cancelled' },
      },
    ]),
    fixtures,
  );

  assert.equal(variants.length, 1);
  const changed = applyResponseVariant(fixtures, variants[0]!);
  assert.equal(changed?.[0]?.body && (changed[0].body as { status: string }).status, 'pending');
  assert.equal(changed?.[1]?.body && (changed[1].body as { status: string }).status, 'cancelled');
});

test('does not silently choose an ambiguous response', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  const variants = parseResponseVariants(
    JSON.stringify([
      {
        name: 'Ambiguous response',
        sourceUrl: apiUrl,
        patches: [{ path: '$.status', value: 'cancelled' }],
        expectation: { assertion: 'urlContains', value: '/orders/42' },
      },
    ]),
    fixtures,
  );
  assert.equal(variants.length, 0);
});

test('explains when the planner returns no proposals', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  const result = parseResponseVariantsDetailed(
    JSON.stringify({
      variants: [],
      reason: 'No observable alternate order state was available.',
    }),
    fixtures,
    5,
  );
  assert.deepEqual(result.variants, []);
  assert.equal(result.candidates, 0);
  assert.equal(result.rejected, 0);
  assert.equal(result.plannerReason, 'No observable alternate order state was available.');
  assert.equal(
    result.reason,
    'Planner returned no variant proposals: No observable alternate order state was available.',
  );
});

test('explains proposals rejected by validation', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  const result = parseResponseVariantsDetailed(
    JSON.stringify([
      {
        name: 'Invalid patch',
        sourceMethod: 'GET',
        sourceUrl: apiUrl,
        sourceOccurrence: 1,
        patches: [{ path: '$.missing', value: 'cancelled' }],
        expectation: { assertion: 'urlContains', value: '/orders/42' },
      },
    ]),
    fixtures,
    5,
  );
  assert.deepEqual(result.variants, []);
  assert.equal(result.candidates, 1);
  assert.equal(result.rejected, 1);
  assert.equal(result.reason, 'All planner proposals were rejected by Appwalk validation.');
  assert.deepEqual(result.rejectionReasons, ['patch did not apply to the captured response']);
});

// Paths a planner could propose that name something the response does not contain as its own data.
const FOREIGN_PATHS = [
  '$.items.length',
  '$.constructor',
  '$.toString',
  '$.__proto__',
  '$.items.constructor',
  '$.items.0',
];
const BODY = { items: [1, 2, 3], name: 'a' };

test('a patch only reaches data the response itself holds', () => {
  const fixtures = [{ method: 'GET', url: apiUrl, occurrence: 1, status: 200, body: BODY }];
  const variant = (path: string, value: unknown) => ({
    name: 'v',
    sourceUrl: apiUrl,
    patches: [{ path, value }],
    expectation: { assertion: 'visible' as const },
  });

  for (const path of FOREIGN_PATHS) {
    assert.equal(applyResponseVariant(fixtures, variant(path, 0)), null, path);
  }
  assert.equal(applyResponseVariant(fixtures, variant('$.items[3]', 0)), null, 'past the end of the array');
  assert.equal(applyResponseVariant(fixtures, variant('$.name[0]', 0)), null, 'an index into an object');
  assert.deepEqual(applyResponseVariant(fixtures, variant('$.items[1]', 9))?.[0]?.body, {
    items: [1, 9, 3],
    name: 'a',
  });
});

test('a variant with any unusable patch is rejected whole, and the reason names the patch', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  const proposal = (patches: unknown[]) => ({
    name: 'Mixed',
    sourceMethod: 'GET',
    sourceUrl: apiUrl,
    sourceOccurrence: 1,
    patches,
    expectation: { assertion: 'urlContains', value: '/orders/42' },
  });
  const good = { path: '$.status', value: 'cancelled' };
  const reasonFor = (...patches: unknown[]) => {
    const result = parseResponseVariantsDetailed(JSON.stringify([proposal(patches)]), fixtures, 5);
    assert.deepEqual(result.variants, [], JSON.stringify(patches));
    return result.rejectionReasons;
  };

  assert.deepEqual(reasonFor(good, { path: '$.total[', value: 0 }), ['patch 2 had an unsupported path: "$.total["']);
  assert.deepEqual(reasonFor(good, { path: '$.constructor', value: 0 }), [
    'patch 2 had an unsupported path: "$.constructor"',
  ]);
  assert.deepEqual(reasonFor(good, { path: '$.total' }), ['patch 2 had no value']);
  assert.deepEqual(reasonFor(good, { value: 1 }), ['patch 2 had no path']);
  assert.deepEqual(reasonFor(good, 'oops'), ['patch 2 was not an object']);
  assert.deepEqual(reasonFor(good, null), ['patch 2 was not an object']);

  const whole = parseResponseVariantsDetailed(
    JSON.stringify([proposal([good, { path: '$.total', value: 0 }])]),
    fixtures,
    5,
  );
  assert.equal(whole.variants.length, 1, 'a proposal whose patches are all usable still passes');
  assert.equal(whole.variants[0]!.patches.length, 2);
});

test('occurrences count every response for a request, so a response left out leaves a gap', () => {
  const url = `${applicationUrl}/api/cart`;
  const network = [
    { method: 'GET', url, status: 200, body: { n: 'too big', pad: 'x'.repeat(500) } },
    { method: 'GET', url, status: 500, body: { n: 'failed' } },
    { method: 'GET', url, status: 200, body: { n: 'second' } },
    { method: 'GET', url, status: 200, body: { n: 'third' } },
    { method: 'POST', url, status: 200, body: { n: 'other method' } },
  ];
  const fixtures = extractResponseFixtures(
    [{ index: 0, flowIndex: 0, timestamp: new Date(0).toISOString(), network, console: [] }],
    applicationOrigins,
    100,
  );
  assert.deepEqual(
    fixtures.map((fixture) => [fixture.method, fixture.occurrence, (fixture.body as { n: string }).n]),
    [
      ['GET', 3, 'second'],
      ['GET', 4, 'third'],
      ['POST', 1, 'other method'],
    ],
  );
});

test('selectFixture serves the n-th request its own occurrence, repeats the last past the end, and skips gaps', () => {
  const fixture = (occurrence: number | undefined, tag: string) => ({
    method: 'GET',
    url: apiUrl,
    occurrence,
    status: 200,
    body: tag,
  });
  const captured = [fixture(3, 'c'), fixture(4, 'd')];
  const tagOf = (requestNumber: number) => selectFixture(captured, requestNumber)?.body;
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(tagOf), [undefined, undefined, 'c', 'd', 'd', 'd']);

  const unnumbered = [fixture(undefined, 'x'), fixture(undefined, 'y')];
  assert.deepEqual(
    [1, 2, 3].map((n) => selectFixture(unnumbered, n)?.body),
    ['x', 'y', 'y'],
    'fixtures without occurrences are taken in order',
  );
});

// A variant that is stored is read back by the manifest validator. A planner that fills an optional field with an
// empty string must not leave a manifest that `generate` then refuses to read.
test('a variant from a sloppy planner answer is rejected or satisfies the manifest contract', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  const base = {
    name: 'Cancelled',
    sourceUrl: apiUrl,
    sourceOccurrence: 2,
    patches: [{ path: '$.status', value: 'x' }],
  };
  const containsText = { assertion: 'containsText', locator: 'text=Cancelled', value: 'Cancelled' };
  const cases: Array<{ label: string; proposal: Record<string, unknown>; stored: boolean }> = [
    { label: 'blank reason', proposal: { ...base, reason: '  ', expectation: containsText }, stored: true },
    { label: 'empty sourceMethod', proposal: { ...base, sourceMethod: '', expectation: containsText }, stored: true },
    {
      label: 'empty locator on a URL check',
      proposal: { ...base, expectation: { assertion: 'urlContains', locator: '', value: '/orders' } },
      stored: true,
    },
    {
      label: 'empty value on containsText',
      proposal: { ...base, expectation: { ...containsText, value: '' } },
      stored: false,
    },
    {
      label: 'empty value on urlEquals',
      proposal: { ...base, expectation: { assertion: 'urlEquals', value: '' } },
      stored: false,
    },
    {
      label: 'empty locator where one is required',
      proposal: { ...base, expectation: { ...containsText, locator: '' } },
      stored: false,
    },
  ];
  for (const { label, proposal, stored } of cases) {
    const { variants } = parseResponseVariantsDetailed(JSON.stringify([proposal]), fixtures);
    assert.equal(variants.length, stored ? 1 : 0, label);
    for (const variant of variants) {
      const issues: ArtifactValidationIssue[] = [];
      validateResponseVariant(JSON.parse(JSON.stringify(variant)), 'variant', issues);
      assert.deepEqual(issues, [], label);
    }
  }
});

test('a blank reason is dropped and a reason keeps its surrounding text trimmed', () => {
  const fixtures = extractResponseFixtures(evidence(), applicationOrigins);
  const expectation = { assertion: 'containsText', locator: 'text=Cancelled', value: ' Cancelled ' };
  const base = {
    name: 'Cancelled',
    sourceUrl: apiUrl,
    sourceOccurrence: 2,
    patches: [{ path: '$.status', value: 'x' }],
  };
  const [variant] = parseResponseVariantsDetailed(
    JSON.stringify([{ ...base, reason: '  because  ', expectation }]),
    fixtures,
  ).variants;
  assert.equal(variant?.reason, 'because');
  assert.equal(variant?.expectation.value, ' Cancelled ', 'an expected value is kept exactly as the planner gave it');
});

// An application whose API runs on a sibling origin names it in allowOrigins; its JSON is the application's own and
// can be varied. JSON from any other origin (analytics, a CDN, a widget) is not.
test('captures JSON from the origins the run allows, not from another site', () => {
  const entries: EvidenceEntry[] = [
    {
      index: 0,
      flowIndex: 0,
      timestamp: new Date(0).toISOString(),
      network: [
        { method: 'GET', url: 'https://api.example.test/products', status: 200, body: { items: ['Hammer'] } },
        { method: 'GET', url: 'https://widgets.other.test/config', status: 200, body: { theme: 'dark' } },
      ],
      console: [],
    },
  ];
  const origins = createOriginPolicy(applicationUrl, ['https://api.example.test']).allowed;
  assert.deepEqual(
    extractResponseFixtures(entries, origins).map((fixture) => fixture.url),
    ['https://api.example.test/products'],
  );
});
