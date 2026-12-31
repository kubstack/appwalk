import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { LoopResult } from '../../src/agent/loop.js';
import { writeDiscoveryArtifacts } from '../../src/execution/discovery-manifest-writer.js';
import { exploredBatch } from './explored-batch.js';

function manifestExhausted(change: (batch: ReturnType<typeof exploredBatch>) => void): boolean {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-exhausted-'));
  try {
    const batch = exploredBatch(directory, { runs: 1 });
    writeFileSync(join(directory, 'evidence.jsonl'), '');
    change(batch);
    const manifest = JSON.parse(readFileSync(writeDiscoveryArtifacts(batch), 'utf8')) as { exhausted: boolean };
    return manifest.exhausted;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('the manifest says the budget ran out only when it did, not when a run failed', () => {
  assert.equal(
    manifestExhausted(() => undefined),
    false,
  );
  assert.equal(
    manifestExhausted((batch) => {
      batch.runs[0]!.error = 'the browser crashed';
      batch.runs[0]!.discovery = undefined;
    }),
    false,
  );
  assert.equal(
    manifestExhausted((batch) => {
      (batch.runs[0]!.discovery as LoopResult).exhausted = true;
    }),
    true,
  );
});
