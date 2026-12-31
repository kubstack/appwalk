import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeDiscoveryArtifacts } from '../../src/execution/discovery-manifest-writer.js';
import { loadManifest } from '../../src/execution/manifest.js';
import { exploredBatch } from './explored-batch.js';

test('a manifest whose flow carries a finding is read back by generate', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-finding-'));
  try {
    const batch = exploredBatch(directory, { runs: 1 });
    writeFileSync(join(directory, 'evidence.jsonl'), '');
    batch.runs[0]!.findings = [{ flowIndex: 0, status: 'suspected', summary: 'The listing was reachable.' }];
    const manifest = loadManifest(writeDiscoveryArtifacts(batch));
    assert.deepEqual(manifest.flows[0]!.finding, { status: 'suspected', summary: 'The listing was reachable.' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
