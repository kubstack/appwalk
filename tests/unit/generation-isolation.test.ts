import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeGeneratedSuite } from '../../src/execution/generated-suite.js';
import type { FlowEntries } from '../../src/codegen/suite-types.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';

// One flow that cannot be turned into a test must not take the others, or the report of the whole run, with it.

function entry(toolName: string, input: Record<string, unknown>): EvidenceEntry {
  return {
    index: 0,
    flowIndex: 0,
    timestamp: new Date(0).toISOString(),
    toolCall: { name: toolName, input },
    network: [],
    console: [],
  };
}

const good = (name: string): FlowEntries => ({ name, entries: [entry('click', { locator: '#buy' })] });
// An action the generator has no translation for.
const bad = (name: string): FlowEntries => ({ name, entries: [entry('frobnicate', {})] });
const options = { url: 'https://example.test' };

function inDirectory(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-generation-'));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a flow that cannot be generated is skipped and the others are generated', () => {
  inDirectory((directory) => {
    const output = writeGeneratedSuite(
      directory,
      [good('First order'), bad('Broken order'), good('Second order')],
      options,
    );

    assert.deepEqual(
      output.skippedFlows.map(({ index, name }) => ({ index, name })),
      [{ index: 1, name: 'Broken order' }],
    );
    assert.match(output.skippedFlows[0]!.reason, /unknown tool/);
    const spec = readFileSync(output.specs[0]!.path, 'utf8');
    assert.match(spec, /First order/);
    assert.match(spec, /Second order/);
    assert.doesNotMatch(spec, /Broken order/);
  });
});

test('when every flow fails the generation fails with the reason, and writes no spec', () => {
  inDirectory((directory) => {
    assert.throws(
      () => writeGeneratedSuite(directory, [bad('One'), bad('Two')], options),
      /No flow could be generated.*unknown tool/s,
    );
    assert.equal(existsSync(join(directory, 'working.spec.ts')), false);
  });
});

test('a problem with the generation settings fails it as a whole and names the cause', () => {
  inDirectory((directory) => {
    assert.throws(
      () => writeGeneratedSuite(directory, [good('Order')], { url: 'not a url' }),
      /No flow could be generated.*valid absolute http or https URL/s,
    );
  });
});

test('a response variant whose base flow was skipped is skipped with it', () => {
  inDirectory((directory) => {
    const base: FlowEntries = { ...bad('Order'), fixtureBaseId: 'run-1-flow-1', origin: 'discovered' };
    const variant: FlowEntries = {
      ...good('Order, cancelled'),
      fixtureBaseId: 'run-1-flow-1',
      origin: 'derived',
      responseFixtures: [{ method: 'GET', url: 'https://example.test/api/o', status: 200, body: { s: 'x' } }],
    };
    const other = good('Other');

    const output = writeGeneratedSuite(directory, [base, variant, other], options);

    assert.deepEqual(
      output.skippedFlows.map((flow) => flow.index),
      [0, 1],
    );
    assert.match(output.skippedFlows[1]!.reason, /base flow/);
    assert.match(readFileSync(output.specs[0]!.path, 'utf8'), /Other/);
  });
});
