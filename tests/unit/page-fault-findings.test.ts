import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExplorationRun } from '../../src/execution/orchestrate.js';
import { pageFaultFindings } from '../../src/execution/page-fault-findings.js';
import { problemChecksInScenario } from '../../src/execution/response-variant-support.js';
import type { ConfirmedPageFault } from '../../src/execution/run-types.js';

const wide = (flowIndex: number, url: string, reported?: string): ConfirmedPageFault => ({
  flowIndex,
  sighting: { fault: 'wide', url, detail: `Seen at ${url}.` },
  reported,
});
const run = (pageFaults: ConfirmedPageFault[], flowsWithFinding: number[] = []): ExplorationRun =>
  ({
    pageFaults,
    findings: flowsWithFinding.map((flowIndex) => ({ flowIndex, status: 'suspected', summary: 'Odd' })),
  }) as unknown as ExplorationRun;

test('a faulty page is one finding for all runs, told on a flow without a problem of its own', () => {
  const kai = run([wide(0, 'https://a.test/tasks/7')], [0]);
  const noah = run([wide(0, 'https://a.test/tasks/8'), wide(1, 'https://a.test/tasks/8'), wide(1, 'https://a.test/')]);
  const results = pageFaultFindings([kai, noah]);
  assert.deepEqual(results.get(kai)!.findings, []);
  assert.equal(results.get(kai)!.byFlow.size, 0);
  assert.deepEqual(
    results.get(noah)!.findings.map(({ flowIndex, title }) => [flowIndex, title]),
    [
      [0, 'The page /tasks/8 is wider than the screen'],
      [1, 'The page / is wider than the screen'],
    ],
  );
  const alone = pageFaultFindings([kai]).get(kai)!;
  assert.equal(alone.findings.length, 1, 'it is told even when every flow has a problem of its own');
});

test('a faulty page is told on every flow whose persona reported it, and is still one finding', () => {
  const noah = run([wide(0, 'https://a.test/')]);
  const mia = run([wide(2, 'https://a.test/', 'It scrolls.')]);
  const hana = run([wide(1, 'https://a.test/', 'It is cut.')]);
  const results = pageFaultFindings([noah, mia, hana]);
  assert.deepEqual(
    [noah, mia, hana].map((each) => results.get(each)!.findings.map(({ summary }) => summary)),
    [[], ['Seen at https://a.test/. The persona reported: It scrolls.'], []],
  );
  assert.match(results.get(hana)!.byFlow.get(1)![0]!.summary, /It is cut\.$/);
  assert.equal(results.get(noah)!.byFlow.size, 0, 'a flow that only came across it keeps its own result');
});

test('a flow tells a faulty page with what was measured on its own screen', () => {
  const measured = (detail: string): ConfirmedPageFault => ({
    flowIndex: 0,
    sighting: { fault: 'wide', url: 'https://a.test/hours', detail },
    reported: 'It scrolls.',
  });
  const audrey = run([measured('On a screen 1280 px wide.')]);
  const mia = run([measured('On a screen 402 px wide.')]);
  const results = pageFaultFindings([audrey, mia]);
  const [desktop, phone] = [audrey, mia].map((each) => results.get(each)!.byFlow.get(0)![0]!);
  assert.match(desktop!.summary, /1280 px/);
  assert.match(phone!.summary, /402 px/);
  assert.equal(phone!.title, desktop!.title, 'it is still the same problem');
  assert.equal(results.get(mia)!.findings.length, 0);
});

test('a page that breaks after two actions has two problems, and one action breaks it for every persona alike', () => {
  const broken = (flowIndex: number, fault: 'crashed' | 'frozen', action: string): ConfirmedPageFault => ({
    flowIndex,
    sighting: { fault, url: 'https://a.test/', detail: `The last action was: ${action}.` },
  });
  const noah = run([broken(0, 'crashed', 'Click Export'), broken(1, 'crashed', 'Click Import')]);
  const mia = run([broken(0, 'frozen', 'Click Export')]);
  const results = pageFaultFindings([noah, mia]);
  assert.deepEqual(
    results.get(noah)!.findings.map(({ flowIndex, title, summary }) => [flowIndex, title, summary]),
    ['Export', 'Import'].map((name, at) => [
      at,
      'The page / crashed',
      `The browser could not show it any more. The last action was: Click ${name}.`,
    ]),
  );
  assert.deepEqual(results.get(mia)!.findings, []);
});

test('a scenario counts its own check among those of its flow', () => {
  const actions = ['click', 'verifyExpectation', 'click', 'verifyExpectation'].map((name) => ({
    id: name,
    name,
    input: {},
  }));
  assert.deepEqual(problemChecksInScenario([1, 2], actions, -1), [2, 3]);
  assert.deepEqual(problemChecksInScenario([1, 2], actions, 2), [1, 3]);
  assert.deepEqual(problemChecksInScenario([1, 2], actions, 3), [1, 2]);
  assert.deepEqual(problemChecksInScenario([1, 2], actions), [1, 2]);
  assert.equal(problemChecksInScenario(undefined, actions), undefined);
});
