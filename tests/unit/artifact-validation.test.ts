import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ARTIFACT_FILE_BYTES } from '../../src/artifacts/validation.js';
import { readEvidenceLog } from '../../src/evidence/log.js';
import { loadManifest } from '../../src/execution/manifest.js';

function withTempDirectory(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-artifact-validation-'));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('rejects structurally invalid evidence even when the JSON is valid', () => {
  withTempDirectory((directory) => {
    const path = join(directory, 'evidence.jsonl');
    writeFileSync(
      path,
      JSON.stringify({
        index: 0,
        flowIndex: 0,
        timestamp: '2026-01-01T00:00:00.000Z',
        network: 'not-an-array',
        console: [],
      }) + '\n',
    );

    const result = readEvidenceLog(path);
    assert.equal(result.entries.length, 0);
    assert.equal(result.issues.length, 1);
    assert.match(result.issues[0]!.reason, /evidence line 1\.network: must be an array/);
  });
});

test('an evidence file that cannot be read at all is an issue, not a failure of whoever reads it', () => {
  withTempDirectory((directory) => {
    const path = join(directory, 'evidence.jsonl');
    assert.match(readEvidenceLog(path).issues[0]!.reason, /ENOENT/);

    writeFileSync(path, '');
    truncateSync(path, MAX_ARTIFACT_FILE_BYTES + 1);
    const { entries, issues } = readEvidenceLog(path);
    assert.deepEqual([entries.length, issues.length, issues[0]!.line], [0, 1, undefined]);
    assert.match(issues[0]!.reason, /safety limit/);
  });
});

test('rejects a manifest with invalid flow references and unknown fields', () => {
  withTempDirectory((directory) => {
    const path = join(directory, 'discovery.json');
    writeFileSync(
      path,
      JSON.stringify({
        version: 3,
        url: 'https://example.test',
        createdAt: '2026-01-01T00:00:00.000Z',
        exhausted: false,
        intent: { expectations: [] },
        runs: [
          {
            id: 'run-1',
            account: 'default',
            auth: 'anonymous',
            name: 'Baseline',
            maxSteps: 10,
            expectations: [],
            exhausted: false,
            flowIds: [99],
          },
        ],
        flows: [
          {
            id: 1,
            runId: 'missing-run',
            name: 'Broken flow',
            verified: true,
            replayConfirmed: true,
            startIndex: 0,
            endIndex: 0,
            startUrl: 'https://example.test',
            unknownField: true,
          },
        ],
      }) + '\n',
    );

    assert.throws(
      () => loadManifest(path),
      /Invalid discovery manifest .*manifest\.flows\[0\]\.unknownField: unknown field.*must reference an existing run.*must reference an existing flow/,
    );
  });
});

test('accepts a structurally valid manifest', () => {
  withTempDirectory((directory) => {
    const path = join(directory, 'discovery.json');
    writeFileSync(
      path,
      JSON.stringify({
        version: 3,
        url: 'https://example.test',
        createdAt: '2026-01-01T00:00:00.000Z',
        exhausted: false,
        intent: { expectations: [] },
        runs: [
          {
            id: 'run-1',
            account: 'default',
            auth: 'anonymous',
            name: 'Baseline',
            maxSteps: 10,
            expectations: [],
            exhausted: false,
            flowIds: [1],
          },
        ],
        flows: [
          {
            id: 1,
            runId: 'run-1',
            runFlowIndex: 0,
            name: 'A real flow',
            verified: true,
            replayConfirmed: true,
            startIndex: 0,
            endIndex: 1,
            startUrl: 'https://example.test',
            origin: 'discovered',
          },
        ],
      }) + '\n',
    );

    assert.equal(loadManifest(path).flows[0]?.name, 'A real flow');
  });
});

test('rejects a manifest with a non-web target URL', () => {
  withTempDirectory((directory) => {
    const path = join(directory, 'discovery.json');
    writeFileSync(
      path,
      JSON.stringify({
        version: 3,
        url: 'file:///tmp/app.html',
        createdAt: '2026-01-01T00:00:00.000Z',
        exhausted: false,
        intent: { expectations: [] },
        flows: [],
      }) + '\n',
    );

    assert.throws(() => loadManifest(path), /manifest\.url: must be a valid absolute http or https URL/);
  });
});

test('a fixture urlPattern left by earlier versions is ignored, not rejected', () => {
  withTempDirectory((directory) => {
    const path = join(directory, 'discovery.json');
    writeFileSync(
      path,
      JSON.stringify({
        version: 3,
        url: 'https://example.test',
        createdAt: '2026-01-01T00:00:00.000Z',
        exhausted: false,
        intent: { expectations: [] },
        runs: [
          {
            id: 'run-1',
            account: 'default',
            auth: 'anonymous',
            name: 'Baseline',
            maxSteps: 10,
            expectations: [],
            exhausted: false,
            flowIds: [1],
          },
        ],
        flows: [
          {
            id: 1,
            runId: 'run-1',
            runFlowIndex: 0,
            name: 'Old flow',
            verified: true,
            replayConfirmed: true,
            startIndex: 0,
            endIndex: 1,
            startUrl: 'https://example.test',
            origin: 'discovered',
            responseFixtures: [
              {
                method: 'GET',
                url: 'https://example.test/api/orders/42',
                urlPattern: 'https://example.test/api/orders/*',
                status: 200,
                body: {},
              },
            ],
          },
        ],
      }) + '\n',
    );

    assert.equal(loadManifest(path).flows[0]?.name, 'Old flow');
  });
});

test('rejects a manifest run whose device profile is not a string', () => {
  withTempDirectory((directory) => {
    const path = join(directory, 'discovery.json');
    writeFileSync(
      path,
      JSON.stringify({
        version: 3,
        url: 'https://example.test',
        createdAt: '2026-01-01T00:00:00.000Z',
        exhausted: false,
        intent: { expectations: [] },
        runs: [
          {
            id: 'run-1',
            account: 'default',
            auth: 'anonymous',
            name: 'Mobile',
            devicePreset: 5,
            maxSteps: 10,
            expectations: [],
            exhausted: false,
            flowIds: [],
          },
        ],
        flows: [],
      }) + '\n',
    );
    assert.throws(() => loadManifest(path), /runs\[0\]\.devicePreset/);
  });
});

const manifestWith = (changes: Record<string, unknown>, run: Record<string, unknown> = {}) => ({
  version: 3,
  url: 'https://example.test',
  createdAt: '2026-01-01T00:00:00.000Z',
  exhausted: false,
  intent: { expectations: [] },
  runs: [
    {
      id: 'run-1',
      account: 'default',
      auth: 'anonymous',
      name: 'Baseline',
      maxSteps: 10,
      expectations: [],
      exhausted: false,
      flowIds: [],
      ...run,
    },
  ],
  flows: [],
  ...changes,
});

function loadedFrom(manifest: unknown): void {
  withTempDirectory((directory) => {
    const path = join(directory, 'discovery.json');
    writeFileSync(path, JSON.stringify(manifest) + '\n');
    loadManifest(path);
  });
}

test('a manifest of an earlier version is refused with the way forward', () => {
  assert.throws(() => loadedFrom(manifestWith({ version: 2 })), /run explore again/);
});

test('a run records which account it signed in as and how, and a bad value is rejected', () => {
  loadedFrom(manifestWith({}, { account: 'bob', auth: 'storageState' }));
  assert.throws(() => loadedFrom(manifestWith({}, { account: 'Bob' })), /runs\[0\]\.account/);
  assert.throws(() => loadedFrom(manifestWith({}, { auth: 'magic' })), /runs\[0\]\.auth/);
  assert.throws(() => loadedFrom(manifestWith({}, { auth: undefined })), /runs\[0\]\.auth/);
});

test('a manifest no longer carries the login setup, so a stored one is rejected', () => {
  assert.throws(() => loadedFrom(manifestWith({ setup: { requiresLogin: true } })), /setup/);
});

test('a manifest keeps how the walk used the application, and refuses what it does not know there', () => {
  const rules = { allow: ['https://example.test/api'] };
  const conditions = { browserEngine: 'chromium', allowDestructive: false, allowOrigins: [], safetyRules: rules };
  const load = (changes: Record<string, unknown>) =>
    loadedFrom(manifestWith({ conditions: { ...conditions, ...changes } }));
  load({});
  assert.throws(() => load({ allowDestructive: 'yes' }), /conditions\.allowDestructive/);
  assert.throws(() => load({ browserEngine: 'netscape' }), /conditions\.browserEngine/);
  assert.throws(() => load({ safetyRules: { let: [] } }), /safetyRules\.let/);
});
