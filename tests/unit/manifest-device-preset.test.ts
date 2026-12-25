import assert from 'node:assert/strict';
import test from 'node:test';
import { generateBothWays } from './explored-batch.js';

// `explore` then `generate` goes through discovery.json, so a run's device profile has to survive that file.

test('a persona with a device profile gives the generated tests that device', () => {
  const { manifest, generateSpec } = generateBothWays({ persona: 'mia' });
  assert.equal(manifest.runs[0]!.devicePreset, 'iPhone 17');
  assert.match(generateSpec, /devices\['iPhone 17'\]/);
});

test('a persona without a device profile leaves the manifest and the generated tests without one', () => {
  const { manifest, generateSpec } = generateBothWays({ persona: 'freddie' });
  assert.equal(manifest.runs[0]!.devicePreset, undefined);
  assert.doesNotMatch(generateSpec, /devices\[/);
});
