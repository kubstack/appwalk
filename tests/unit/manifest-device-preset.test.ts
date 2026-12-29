import assert from 'node:assert/strict';
import test from 'node:test';
import { generateBothWays } from './explored-batch.js';

// `explore` then `generate` goes through discovery.json, so a run's device profile and time zone have to survive that file.

test('a persona with a device profile gives the generated tests that device', () => {
  const { manifest, generateSpec } = generateBothWays({ persona: 'mia' });
  assert.equal(manifest.runs[0]!.devicePreset, 'iPhone 17');
  assert.match(generateSpec, /devices\['iPhone 17'\]/);
});

test('a persona with a time zone gives the generated tests that time zone', () => {
  const { manifest, generateSpec } = generateBothWays({ persona: 'theo' });
  assert.equal(manifest.runs[0]!.timezone, 'America/Los_Angeles');
  assert.match(generateSpec, /timezoneId: 'America\/Los_Angeles'/);
});

test('a persona without a device profile leaves the manifest and the generated tests without one', () => {
  const { manifest, generateSpec } = generateBothWays({ persona: 'freddie' });
  assert.equal(manifest.runs[0]!.devicePreset, undefined);
  assert.equal(manifest.runs[0]!.timezone, undefined);
  assert.doesNotMatch(generateSpec, /devices\[|timezoneId/);
});
