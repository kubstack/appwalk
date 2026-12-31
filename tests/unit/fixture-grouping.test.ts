import assert from 'node:assert/strict';
import test from 'node:test';
import { generateSpecBundle } from '../../src/codegen/spec.js';
import { flowsFromManifest, type DiscoveryManifest, type DiscoveryManifestFlow } from '../../src/execution/manifest.js';
import { fixtureBaseId } from '../../src/execution/run-types.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';

// A base flow and the response variants derived from it are grouped by one id, and `run` and `generate` must form
// that id the same way: it decides which flows share a captured set of fixtures.

const fixture = (url: string) => ({ method: 'GET', url, occurrence: 1, status: 200, body: { status: 'pending' } });

const variantOf = (url: string) => ({
  name: 'Shipped',
  sourceMethod: 'GET',
  sourceUrl: url,
  sourceOccurrence: 1,
  patches: [{ path: '$.status', value: 'shipped' }],
  expectation: { assertion: 'containsText' as const, locator: 'text=Shipped', value: 'Shipped' },
});

function flow(
  id: number,
  runId: string,
  runFlowIndex: number,
  extra: Partial<DiscoveryManifestFlow> = {},
): DiscoveryManifestFlow {
  return {
    id,
    runId,
    runFlowIndex,
    name: `Flow ${id}`,
    verified: true,
    replayConfirmed: true,
    startIndex: 0,
    endIndex: 0,
    startUrl: 'https://example.test/',
    origin: 'discovered',
    ...extra,
  };
}

const run = (id: string, flowIds: number[]) => ({
  id,
  name: id,
  account: 'default',
  auth: 'anonymous' as const,
  maxSteps: 10,
  expectations: [],
  exhausted: false,
  flowIds,
});

const entryOf = (runId: string, flowIndex: number, scenarioId?: string): EvidenceEntry =>
  ({
    index: 0,
    flowIndex,
    runId,
    scenarioId,
    timestamp: new Date(0).toISOString(),
    toolCall: { name: 'click', input: { locator: '#go' } },
    network: [],
    console: [],
  }) as EvidenceEntry;

/** Two runs that each found a flow with a fixture, and one variant derived from the first flow of the second run. */
function manifestWithVariant(): { manifest: DiscoveryManifest; entries: EvidenceEntry[] } {
  const first = fixture('https://example.test/api/first');
  const second = fixture('https://example.test/api/second');
  const flows = [
    flow(1, 'run-1', 0, { responseFixtures: [first] }),
    flow(2, 'run-2', 0, { responseFixtures: [second] }),
    flow(3, 'run-2', 0, {
      origin: 'derived',
      sourceFlowId: 2,
      scenarioId: 'shipped',
      responseVariant: variantOf(second.url),
      responseFixtures: [{ ...second, body: { status: 'shipped' } }],
    }),
  ];
  return {
    manifest: {
      version: 3,
      url: 'https://example.test',
      createdAt: '2026-01-01T00:00:00.000Z',
      exhausted: false,
      intent: { expectations: [] },
      runs: [run('run-1', [1]), run('run-2', [2, 3])],
      flows,
    },
    entries: [entryOf('run-1', 0), entryOf('run-2', 0), entryOf('run-2', 0, 'shipped')],
  };
}

test('flows built from a manifest are grouped by the same id `run` gives them', () => {
  const { manifest, entries } = manifestWithVariant();
  const flows = flowsFromManifest(manifest, entries, manifest.flows);
  assert.deepEqual(
    flows.map((flow) => flow.fixtureBaseId),
    [fixtureBaseId('run-1', 0), fixtureBaseId('run-2', 0), fixtureBaseId('run-2', 0)],
  );
  assert.notEqual(flows[0]!.fixtureBaseId, flows[1]!.fixtureBaseId, 'the same position in another run is another flow');
});

test('a variant is patched onto the base flow of its own run, not onto a flow of the same position in another run', () => {
  const { manifest, entries } = manifestWithVariant();
  const bundle = generateSpecBundle(flowsFromManifest(manifest, entries, manifest.flows), {
    url: 'https://example.test',
  });
  const paths = bundle.artifacts.map((artifact) => artifact.relativePath);
  // Only a variant replays captured responses, so only its base is written: the second run's flow, not the first's.
  assert.deepEqual(
    paths.filter((path) => path.startsWith('fixtures/')),
    ['fixtures/flow-001.base.json', 'fixtures/flow-001-variant-001.json'],
  );
  const base = bundle.artifacts.find((artifact) => artifact.relativePath === 'fixtures/flow-001.base.json')!;
  assert.match(base.content, /api\/second/);
  assert.doesNotMatch(base.content, /api\/first/);
  const variant = bundle.artifacts.find((artifact) => artifact.relativePath.endsWith('variant-001.json'))!;
  assert.match(variant.content, /"base": "flow-001\.base\.json"/);
});

test('a variant selected without its base flow still finds its own run, and its base fixtures', () => {
  const { manifest, entries } = manifestWithVariant();
  const [variant] = flowsFromManifest(manifest, entries, [manifest.flows[2]!]);
  assert.equal(variant!.fixtureBaseId, fixtureBaseId('run-2', 0));
  assert.equal(variant!.baseResponseFixtures?.[0]?.url, 'https://example.test/api/second');
  const bundle = generateSpecBundle([variant!], { url: 'https://example.test' });
  const variantFile = bundle.artifacts.find((artifact) => artifact.relativePath.endsWith('variant-001.json'))!;
  assert.match(variantFile.content, /"base": "flow-001\.base\.json"/);
});
