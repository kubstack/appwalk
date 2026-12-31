import assert from 'node:assert/strict';
import test from 'node:test';
import type { Persona } from '../../src/agent/personas.js';
import { selectFlowsForReplay } from '../../src/execution/run-summaries.js';

const flow = (verified: boolean) => ({ verified }) as Parameters<typeof selectFlowsForReplay>[0][number];
const acted = [{ toolCall: { name: 'click' } }];
const failedOnly = [{ toolCall: { name: 'click' }, error: 'Timeout' }];
const challenge = { intent: 'challenge' } as Persona;
const journey = { intent: 'journey' } as Persona;

test('only verified flows are replayed for a journey persona', () => {
  const flows = [flow(true), flow(false)];
  const selected = selectFlowsForReplay(flows, journey, () => acted);
  assert.deepEqual(
    selected.map((entry) => entry.index),
    [0],
  );
});

test('a challenge persona also replays unverified flows, because an unmet condition can be a finding', () => {
  const flows = [flow(true), flow(false)];
  const selected = selectFlowsForReplay(flows, challenge, () => acted);
  assert.deepEqual(
    selected.map((entry) => entry.index),
    [0, 1],
  );
});

test('a flow in which no action succeeded is never replayed, so it cannot be confirmed or reported as a finding', () => {
  const flows = [flow(false), flow(true), flow(false)];
  const entries = [failedOnly, acted, []];
  const selected = selectFlowsForReplay(flows, challenge, (index) => entries[index]!);
  assert.deepEqual(
    selected.map((entry) => entry.index),
    [1],
  );
});

test("an unverified challenge flow is replayed only if it performed the persona's defining action", () => {
  const rusher = { intent: 'challenge', coreActionTypes: ['burst'] } as Persona;
  const flows = [flow(false), flow(false), flow(true)];
  const entries = [[{ toolCall: { name: 'burst' } }], acted, acted];
  const selected = selectFlowsForReplay(flows, rusher, (index) => entries[index]!);

  // 0: unverified but performed its burst — a possible finding. 1: unverified and never burst — nothing to
  // report and nothing to confirm. 2: verified.
  assert.deepEqual(
    selected.map((entry) => entry.index),
    [0, 2],
  );
});

test('an unverified flow in which the persona tested nothing is replayed only for a faulty page', () => {
  const flows = [{ ...flow(false), outcome: 'not_tested' as const }];
  assert.equal(selectFlowsForReplay(flows, challenge, () => acted).length, 0);
  assert.equal(
    selectFlowsForReplay(
      flows,
      challenge,
      () => acted,
      () => true,
    ).length,
    1,
  );
});
