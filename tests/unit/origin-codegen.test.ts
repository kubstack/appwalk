import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeGeneratedSuite } from '../../src/execution/generated-suite.js';
import { generateSpecBundle } from '../../src/codegen/spec.js';
import { generateSpec, specText } from '../generated-spec.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';
import { generateBothWays } from './explored-batch.js';

// A step that sends a generated test to another origin is refused with the policy the run applied: evidence is a
// file, and the test runs in CI.

const TARGET = 'https://app.example.com';

const stepEntry = (name: string, input: Record<string, unknown>): EvidenceEntry =>
  ({
    index: 0,
    flowIndex: 0,
    timestamp: new Date(0).toISOString(),
    toolCall: { name, input },
    network: [],
    console: [],
  }) as EvidenceEntry;

const flowWith = (name: string, input: Record<string, unknown>) => ({
  name: `Flow with ${name}`,
  entries: [stepEntry(name, input)],
});

test('a navigate to another origin is refused, a navigate to the target is generated', () => {
  assert.throws(
    () =>
      generateSpecBundle([flowWith('navigate', { url: 'http://169.254.169.254/latest/meta-data/' })], { url: TARGET }),
    /navigate: http:\/\/169\.254\.169\.254 is outside the allowed origins \(https:\/\/app\.example\.com\)/,
  );
  const spec = generateSpec([flowWith('navigate', { url: `${TARGET}/orders` })], { url: TARGET });
  assert.match(spec, /await page\.goto\('https:\/\/app\.example\.com\/orders'\);/);
});

test('an apiRequest to another origin is refused, and an allowed origin makes it generate', () => {
  const flow = flowWith('apiRequest', { method: 'GET', url: 'https://api.example.com/v1/items' });
  assert.throws(
    () => generateSpecBundle([flow], { url: TARGET }),
    /apiRequest: https:\/\/api\.example\.com is outside/,
  );
  const allowed = generateSpecBundle([flow], { url: TARGET, allowedOrigins: ['https://api.example.com'] });
  assert.match(specText(allowed), /page\.request\.fetch\('https:\/\/api\.example\.com\/v1\/items'/);
});

test('a step that is not a web URL at all keeps its own error', () => {
  assert.throws(
    () => generateSpecBundle([flowWith('navigate', { url: 'javascript:alert(1)' })], { url: TARGET }),
    /Generated navigate URL must be a valid absolute http or https URL\./,
  );
});

test('only the flow with the refused step is left out of the suite, and the reason says why', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-origin-codegen-'));
  try {
    const output = writeGeneratedSuite(
      directory,
      [flowWith('navigate', { url: `${TARGET}/ok` }), flowWith('navigate', { url: 'https://evil.example.net/' })],
      { url: TARGET },
    );
    assert.equal(output.skippedFlows.length, 1);
    assert.equal(output.skippedFlows[0]!.name, 'Flow with navigate');
    assert.equal(output.skippedFlows[0]!.index, 1);
    assert.match(output.skippedFlows[0]!.reason, /https:\/\/evil\.example\.net is outside the allowed origins/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const OFF_ORIGIN = { name: 'apiRequest', input: { method: 'GET', url: 'https://api.example.com/v1/items' } };

test('run and generate apply the same origin rule to the same exploration', () => {
  // The exploration was allowed to reach the API origin, so `run` generated the test. `generate` must be told the
  // same, by the flag-free way a config carries it, or it refuses a flow the run confirmed.
  const allowed = generateBothWays({
    step: OFF_ORIGIN,
    allowOrigins: ['https://api.example.com'],
    configAllowOrigins: ['https://api.example.com'],
  });
  assert.match(allowed.runSpec, /page\.request\.fetch\('https:\/\/api\.example\.com\/v1\/items'/);
  assert.match(allowed.generateSpec, /page\.request\.fetch\('https:\/\/api\.example\.com\/v1\/items'/);

  assert.throws(
    () => generateBothWays({ step: OFF_ORIGIN, allowOrigins: ['https://api.example.com'] }),
    /apiRequest: https:\/\/api\.example\.com is outside the allowed origins/,
  );
});
