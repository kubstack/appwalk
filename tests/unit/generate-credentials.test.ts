import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseArgs } from '../../src/cli/args.js';
import { writeDiscoveryArtifacts } from '../../src/execution/discovery-manifest-writer.js';
import { generateFromManifest } from '../../src/cli/generate.js';
import { exploredBatch } from './explored-batch.js';

test('generate refuses an e-mail without a password, as run does', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-generate-pair-'));
  try {
    const batch = exploredBatch(directory, { runs: 1 });
    writeFileSync(
      join(directory, 'evidence.jsonl'),
      batch.runs
        .flatMap((run) => run.allEntries)
        .map((entry) => JSON.stringify(entry))
        .join('\n') + '\n',
    );
    writeDiscoveryArtifacts(batch);
    for (const credentials of [
      ['-e', 'qa@example.test'],
      ['-p', 'secret'],
    ]) {
      assert.throws(
        () => generateFromManifest(parseArgs(['generate', directory, '-o', join(directory, 'out'), ...credentials])),
        /email and password must be provided together/,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
