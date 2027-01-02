import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyConfig, parseArgs } from '../../src/cli/args.js';
import { generateTestSuite } from '../../src/execution/generation-step.js';
import type { ExplorationBatch, ExplorationRun } from '../../src/execution/orchestrate.js';
import { emptySafety } from '../../src/execution/run-summaries.js';
import type { ConfirmedFlow } from '../../src/execution/run-types.js';
import { writeExecutionReport } from '../../src/execution/report.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';
import { Redactor } from '../../src/security/redaction.js';

// What the user is left with when a suite cannot be generated in full: the report is written, says what is missing,
// and counts only the tests that exist.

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

const flow = (name: string, toolName: string): ConfirmedFlow => ({
  name,
  entries: [entry(toolName, toolName === 'click' ? { locator: '#buy' } : {})],
  origin: 'discovered',
});

function withBatch(
  runsOfFlows: ConfirmedFlow[][],
  run: (batch: ExplorationBatch, directory: string) => void,
  extraArgs: string[] = [],
): void {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-generation-step-'));
  try {
    const args = applyConfig(
      parseArgs([
        'run',
        'https://example.test',
        '--provider',
        'ollama',
        '--model',
        'm',
        '--output',
        directory,
        ...extraArgs,
      ]),
    );
    const runs = runsOfFlows.map((confirmedFlows, index): ExplorationRun => ({
      runId: `run-${index + 1}`,
      runName: `Run ${index + 1}`,
      args,
      evidencePath: join(directory, 'evidence.jsonl'),
      allEntries: [],
      confirmedFlows,
      replayConfirmedIds: [],
      findings: [],
      pageFaults: [],
      responseVariantAudits: [],
      safety: emptySafety(),
      runtimeErrors: [],
      replayFailures: {},
      repeatedWithout: {},
      uncheckedRepeats: {},
    }));
    run(
      {
        executionId: 'execution-1',
        args,
        evidencePath: join(directory, 'evidence.jsonl'),
        runs,
        confirmedFlows: runsOfFlows.flat(),
        evidenceIssues: [],
        redactor: new Redactor(),
      },
      directory,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const execution = { id: 'execution-1', startedAt: '2026-01-01T00:00:00.000Z' };

test('a flow that cannot be generated leaves a report with the others generated and the problem recorded', () => {
  withBatch([[flow('First', 'click'), flow('Broken', 'frobnicate')], [flow('Second', 'click')]], (batch, directory) => {
    const result = generateTestSuite(batch, { ...batch.args, output: directory });
    const report = writeExecutionReport(batch, 'run', execution, result.generation);

    assert.equal(result.suite?.tests.length, 2);
    assert.equal(report.summary.generatedTests, 2);
    assert.deepEqual(
      report.runs.map((run) => run.generatedTests),
      [1, 1],
      'each run counts only the tests it really has',
    );
    assert.equal(report.issues.length, 1);
    assert.match(report.issues[0]!.message, /Flow "Broken" was not generated: .*unknown tool/);
    assert.equal(report.issues[0]!.severity, 'warning');
    assert.equal(report.exitCode, 3);
    assert.equal(JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8')).summary.generatedTests, 2);
    assert.deepEqual(report.artifacts.tests, { pass: 'working.spec.ts' });
  });
});

test('what works and what is a problem go to files of their own, and a problem no check shows gets no test', () => {
  const input = { expectationIndex: 1, assertion: 'visible' as const, locator: 'role=navigation' };
  const withCheck = (name: string, sourceFlowIndex: number, status: 'met' | 'violated'): ConfirmedFlow => ({
    ...flow(name, 'click'),
    entries: [
      {
        ...entry('verifyExpectation', input),
        result: { url: 'https://example.test/', snapshot: '', expectation: { ...input, status, detail: '' } },
      },
    ],
    sourceFlowIndex,
    reportsProblem: true,
  });
  const works = { ...flow('Buy', 'click'), sourceFlowIndex: 0 };
  const flows = [works, withCheck('No menu', 1, 'violated'), withCheck('Odd total', 2, 'met')];
  withBatch([flows], (batch, directory) => {
    batch.runs[0]!.discovery = {
      stopReason: 'completed',
      flows: flows.map(({ name }) => ({ finalText: name, title: name, verified: true, outcome: 'problem' })),
    } as unknown as ExplorationRun['discovery'];
    batch.runs[0]!.replayConfirmedIds = [1, 2, 3];
    batch.runs[0]!.findings = [{ flowIndex: 2, status: 'suspected', summary: 'The total is odd.' }];
    const { generation } = generateTestSuite(batch, { ...batch.args, output: directory });
    const report = writeExecutionReport(batch, 'run', execution, generation);

    assert.deepEqual(report.artifacts.tests, { pass: 'working.spec.ts', fail: 'broken.spec.ts' });
    const titlesIn = (file: string) =>
      [...readFileSync(join(directory, file), 'utf8').matchAll(/^test\('([^']+)'/gm)].map(([, title]) => title);
    assert.deepEqual(titlesIn('working.spec.ts'), ['Buy']);
    assert.deepEqual(titlesIn('broken.spec.ts'), ['No menu']);
    assert.equal(report.summary.generatedTests, 2);
    assert.equal(report.issues.length, 0, 'a problem without a test is no fault of the run');
    const [buy, , odd] = report.runs[0]!.flows;
    assert.equal(buy!.noTest, undefined);
    assert.equal(odd!.test, undefined);
    assert.match(odd!.noTest!, /None of its checks fails/);

    const html = readFileSync(join(directory, 'report.html'), 'utf8');
    assert.match(html, /What works \(1\)[^]*playwright test working\.spec\.ts[^]*Problems \(1\)[^]*broken\.spec\.ts/);
    assert.match(html, /<b>No test<\/b><span>None of its checks fails/);
  });
});

test('each flow of the report carries the test generated from it, also after a flow that was left out', () => {
  const derived = (name: string): ConfirmedFlow => ({
    ...flow(name, 'click'),
    origin: 'derived',
    scenarioId: name,
    fixtureBaseId: name,
  });
  withBatch([[flow('Broken', 'frobnicate'), derived('First')], [derived('Second')]], (batch, directory) => {
    const result = generateTestSuite(batch, { ...batch.args, output: directory });
    const report = writeExecutionReport(batch, 'run', execution, result.generation);
    assert.deepEqual(
      report.runs.map((run) => run.flows.map(({ id, test }) => [id, test?.title, test?.skipped])),
      [[['First', 'First', false]], [['Second', 'Second', false]]],
    );
    assert.match(report.runs[1]!.flows[0]!.test!.code, /^test\('Second', [^]*#buy'\)\.click\(\);\n}\);$/);
  });
});

test('when nothing can be generated the report is still written and fails the execution', () => {
  withBatch(
    [[flow('First', 'click')]],
    (batch, directory) => {
      const result = generateTestSuite(batch, { ...batch.args, output: directory });
      const report = writeExecutionReport(batch, 'run', execution, result.generation);

      assert.equal(result.suite, undefined);
      assert.equal(report.summary.generatedTests, 0);
      assert.equal(report.runs[0]!.generatedTests, 0);
      assert.equal(report.artifacts.tests, undefined);
      assert.equal(report.issues[0]?.severity, 'error');
      assert.match(report.issues[0]!.message, /No tests were generated/);
      assert.equal(report.exitCode, 2);
      assert.ok(readFileSync(join(directory, 'report.html'), 'utf8').includes('No tests were generated'));
    },
    // A session file that cannot be read: a problem of the settings, shared by every flow.
    ['--storage-state', '/nonexistent/state.json'],
  );
});
