import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCoverage } from '../../src/report/coverage.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';

/** Every request below goes to the application at example.test. */
const coverageOf = (runs: Parameters<typeof buildCoverage>[0]) => buildCoverage(runs, 'https://example.test/');

function entry(network: EvidenceEntry['network']): EvidenceEntry {
  return { index: 0, flowIndex: 0, timestamp: '2026-01-01T00:00:00.000Z', network, console: [] };
}

test('aggregates visits by method+path, tracks personas and error statuses', () => {
  const coverage = coverageOf([
    {
      persona: 'noah',
      entries: [
        entry([{ method: 'GET', url: 'https://example.test/catalog', status: 200 }]),
        entry([{ method: 'GET', url: 'https://example.test/catalog', status: 200 }]),
        entry([{ method: 'GET', url: 'https://example.test/checkout', status: 503 }]),
      ],
    },
    {
      persona: 'owen',
      entries: [entry([{ method: 'GET', url: 'https://example.test/catalog', status: 200 }])],
    },
  ]);

  assert.equal(coverage.totalVisits, 4);
  assert.equal(coverage.totalEndpoints, 2);
  assert.equal(coverage.totalErrorVisits, 1);

  const catalogEndpoint = coverage.groups
    .flatMap((group) => group.endpoints)
    .find((endpoint) => endpoint.path === '/catalog');
  assert.ok(catalogEndpoint);
  assert.equal(catalogEndpoint!.visits, 3);
  assert.deepEqual(catalogEndpoint!.personas, ['noah', 'owen']);
  assert.equal(catalogEndpoint!.errorVisits, 0);

  const checkoutEndpoint = coverage.groups
    .flatMap((group) => group.endpoints)
    .find((endpoint) => endpoint.path === '/checkout');
  assert.equal(checkoutEndpoint!.errorVisits, 1);
  assert.deepEqual(checkoutEndpoint!.statuses, [503]);
});

test('groups endpoints by their first path segment', () => {
  const coverage = coverageOf([
    {
      persona: 'noah',
      entries: [
        entry([{ method: 'GET', url: 'https://example.test/products/desk-lamp', status: 200 }]),
        entry([{ method: 'GET', url: 'https://example.test/products/mug', status: 200 }]),
        entry([{ method: 'GET', url: 'https://example.test/', status: 200 }]),
      ],
    },
  ]);

  const productsGroup = coverage.groups.find((group) => group.prefix === 'products');
  assert.ok(productsGroup);
  assert.equal(productsGroup!.endpoints.length, 2);
  assert.equal(productsGroup!.visits, 2);

  const rootGroup = coverage.groups.find((group) => group.prefix === '(root)');
  assert.ok(rootGroup);
  assert.equal(rootGroup!.visits, 1);
});

test('excludes same-origin infrastructure beacons from coverage', () => {
  const coverage = coverageOf([
    {
      persona: 'noah',
      entries: [entry([{ method: 'POST', url: 'https://example.test/cdn-cgi/rum', status: 204 }])],
    },
  ]);
  assert.equal(coverage.totalVisits, 0);
  assert.equal(coverage.totalEndpoints, 0);
});

test('a request that failed without any response counts as a visit and an error for its endpoint', () => {
  const coverage = coverageOf([
    {
      persona: 'gabe',
      entries: [
        entry([{ method: 'GET', url: 'https://example.test/api/items', status: 200 }]),
        {
          ...entry([]),
          runtimeErrors: [
            {
              kind: 'request_failed',
              message: 'net::ERR_CONNECTION_RESET',
              method: 'get',
              url: 'https://example.test/api/items',
            },
          ],
        },
      ],
    },
  ]);

  const items = coverage.groups.flatMap((group) => group.endpoints).find((endpoint) => endpoint.path === '/api/items');
  assert.equal(items!.visits, 2);
  assert.equal(items!.errorVisits, 1);
  assert.deepEqual(items!.statuses, [200], 'no status is invented for a request that got none');
  assert.equal(coverage.totalErrorVisits, 1);
});

test('failed requests that the application did not cause are not counted: a safety block or a navigation cancel', () => {
  const failed = (extra: { safetyRelated?: boolean; lifecycle?: boolean }) => ({
    ...entry([]),
    runtimeErrors: [
      {
        kind: 'request_failed' as const,
        message: 'x',
        method: 'POST',
        url: 'https://example.test/api/order',
        ...extra,
      },
    ],
  });
  const coverage = coverageOf([
    { persona: 'noah', entries: [failed({ safetyRelated: true }), failed({ lifecycle: true })] },
  ]);

  assert.equal(coverage.totalEndpoints, 0);
  assert.equal(coverage.totalErrorVisits, 0);
});

test('a runtime error that is not a failed request, or that has no address, adds nothing to coverage', () => {
  const coverage = coverageOf([
    {
      persona: 'noah',
      entries: [
        {
          ...entry([]),
          runtimeErrors: [
            { kind: 'console_error', message: 'boom', method: 'GET', url: 'https://example.test/a' },
            { kind: 'request_failed', message: 'x' },
          ],
        },
      ],
    },
  ]);

  assert.equal(coverage.totalEndpoints, 0);
});

test('a failure Appwalk staged is a visit of its endpoint, not an error of it', () => {
  const staged = entry([{ method: 'GET', url: 'https://example.test/api/orders', status: 503, simulated: true }]);
  staged.runtimeErrors = [
    {
      kind: 'request_failed',
      message: 'net::ERR_INTERNET_DISCONNECTED',
      method: 'POST',
      url: 'https://example.test/api/orders',
      simulated: true,
    },
  ];
  const coverage = coverageOf([{ persona: 'gabe', entries: [staged] }]);
  const endpoints = coverage.groups.flatMap((group) => group.endpoints);
  assert.equal(coverage.totalErrorVisits, 0);
  assert.deepEqual(
    endpoints.map(({ method, path, visits, errorVisits, statuses }) => ({
      method,
      path,
      visits,
      errorVisits,
      statuses,
    })),
    [
      { method: 'GET', path: '/api/orders', visits: 1, errorVisits: 0, statuses: [] },
      { method: 'POST', path: '/api/orders', visits: 1, errorVisits: 0, statuses: [] },
    ],
  );
});

test('leaves out what a page of another site asked for, and keeps what the application asked another site for', () => {
  const coverage = coverageOf([
    {
      persona: 'paige',
      entries: [
        {
          ...entry([
            { method: 'GET', url: 'https://elsewhere.test/', status: 200 },
            { method: 'GET', url: 'https://elsewhere.test/app.js', status: 404, foreignPage: true },
          ]),
          runtimeErrors: [
            { kind: 'request_failed', message: 'x', method: 'GET', url: 'https://cdn.test/a.js', foreignPage: true },
            { kind: 'request_failed', message: 'x', method: 'GET', url: 'https://api.test/prices' },
          ],
        },
      ],
    },
  ]);
  assert.deepEqual(
    coverage.groups.flatMap(({ endpoints }) => endpoints.map(({ origin, path }) => `${origin}${path}`)).sort(),
    ['https://api.test/prices', 'https://elsewhere.test/'],
  );
  assert.equal(coverage.totalErrorVisits, 1);
});
