import assert from 'node:assert/strict';
import test from 'node:test';
import type { FlowResult } from '../../src/agent/loop-types.js';
import { suspectedFindings, unconfirmedFindingReason } from '../../src/execution/run-summaries.js';
import type { ReplayResult } from '../../src/verify/replay.js';

const flow = (overrides: Partial<FlowResult> = {}): FlowResult => ({
  startIndex: 0,
  endIndex: 1,
  finalText: 'Did something',
  verified: true,
  outcome: 'as_expected',
  startSnapshot: '',
  startUrl: 'https://example.test/',
  startAddress: 'https://example.test/',
  ...overrides,
});
const problem = (text: string, overrides: Partial<FlowResult> = {}) =>
  flow({ outcome: 'problem', problem: text, ...overrides });
const nothing = { settled: new Set<number>(), replayConfirmed: new Set<number>(), unconfirmedReasons: {} };

test('a flow is suspected only when the agent reported a problem in it', () => {
  const flows = [flow(), flow({ outcome: 'not_tested', verified: false }), problem('The first save was lost.')];
  assert.deepEqual(
    suspectedFindings(flows, nothing).map(({ flowIndex, status, summary }) => ({ flowIndex, status, summary })),
    [{ flowIndex: 2, status: 'suspected', summary: 'The first save was lost.' }],
  );
});

test('a problem that replay confirmed as a finding is not listed again as a suspicion', () => {
  assert.deepEqual(suspectedFindings([problem('Leak')], { ...nothing, settled: new Set([0]) }), []);
});

test('a suspicion says what replay made of its flow', () => {
  const flows = [problem('A'), problem('B'), problem('C')];
  const reasons = suspectedFindings(flows, {
    ...nothing,
    replayConfirmed: new Set([0]),
    unconfirmedReasons: { 1: 'step 1, fill: Timeout' },
  }).map((finding) => finding.failure);
  assert.match(reasons[0]!, /Replay reached the same result/);
  assert.equal(reasons[1], 'step 1, fill: Timeout');
  assert.match(reasons[2]!, /not replayed/);
});

test('replay confirms a reported problem only when it reproduced it and holds evidence for it', () => {
  const replay = (overrides: Partial<ReplayResult> = {}) =>
    ({ blockedRequests: [], expectationsReproduced: true, verificationPassed: false, ...overrides }) as ReplayResult;
  const saved = { method: 'POST', url: 'https://shop.test/save', reason: 'method' as const };
  assert.equal(unconfirmedFindingReason(replay(), true), undefined);
  assert.match(unconfirmedFindingReason(replay(), false)!, /not enough evidence/);
  assert.match(unconfirmedFindingReason(replay({ verificationPassed: true }), true)!, /defended/);
  assert.match(unconfirmedFindingReason(replay({ expectationsReproduced: false }), true)!, /did not reproduce/);
  assert.match(
    unconfirmedFindingReason(replay({ blockedRequests: [saved, saved] }), true)!,
    /did not send: POST https:\/\/shop\.test\/save\.$/,
  );
  assert.match(
    unconfirmedFindingReason(replay({ failedAt: { step: 2, action: 'click', error: 'gone' } }), true)!,
    /step 2, click: gone/,
  );
});
