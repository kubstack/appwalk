import type { ReportFlowTest } from './contract.js';
import type { FlowView, ProblemView, ReportView } from './html-report-model.js';

export const SKIPPED_TEST_NOTE = 'Skipped until you fill in what Appwalk could not: a comment in the test says what.';

/** What a test should do when it is run now. */
export const EXPECTED_RESULT: Record<ReportFlowTest['expected'], string> = {
  pass: 'should pass',
  fail: 'should fail until fixed',
  unsure: 'does not check the problem',
};

const TEST_NOTE: Record<ReportFlowTest['expected'], string> = {
  pass: 'From these steps. It should pass.',
  fail: 'From these steps. It should fail until the problem is fixed.',
  unsure: 'It only repeats these steps and does not check the problem, so it may pass while the problem is there.',
};

function isReproduced({ flow, state }: FlowView): boolean {
  if (flow.pageFaults?.some(({ endsFlow }) => endsFlow)) return true;
  return flow.replayConfirmed || (flow.finding ? flow.finding.status === 'confirmed' : state === 'bad');
}

/** How far a problem got, in a few words for a list. */
export function proofFacts(view: FlowView, state: ProblemView['state']): string[] {
  return [
    // A faulty page is confirmed by itself, also on a flow whose own problem is still to be checked.
    state === 'bad' || isReproduced(view)
      ? 'reproduced'
      : view.flow.repeatedWithout
        ? 'repeated, not all sent'
        : 'not reproduced',
    view.flow.test ? 'test written, not run yet' : 'no test',
  ];
}

/**
 * What a flow rests on, one after the other: whether Appwalk repeated it, whether a test was written from it, and that
 * nobody has run the test yet. A flow that is neither confirmed nor a problem has none of it, and its page says why.
 */
export function renderProof(view: FlowView, { report }: ReportView): string {
  const { flow, state } = view;
  if (state === 'open') return '';
  const item = (mark: 'done' | 'open' | 'none', title: string, note: string): string =>
    `<li class="${mark}"><b>${title}</b><span>${note}</span></li>`;
  const same =
    flow.origin === 'derived'
      ? 'Appwalk repeated the flow with the changed response, and the page showed what was expected.'
      : 'Appwalk repeated the steps in a clean browser and got the same result.';
  const reproduced = isReproduced(view)
    ? item('done', 'Reproduced', same)
    : flow.repeatedWithout
      ? item('open', 'Repeated, not all sent', `${same} Something was not sent, see below.`)
      : flow.pageFaults
        ? item(
            'open',
            'Reproduced in part',
            'Appwalk came across the confirmed problem again, but not across the rest.',
          )
        : item('none', 'Not reproduced', 'The reason is below.');
  const { test } = flow;
  const tests = test
    ? [
        item('done', 'Test written', test.skipped ? SKIPPED_TEST_NOTE : TEST_NOTE[test.expected]),
        item(
          'open',
          'Test not run yet',
          'Appwalk writes tests but does not run them. <a href="#tests">How to run it</a>',
        ),
      ]
    : [
        item(
          'none',
          'No test',
          report.command === 'explore'
            ? '<code>explore</code> does not write tests.'
            : flow.repeatedWithout
              ? 'Only a confirmed flow becomes a test.'
              : 'This flow did not become a test.',
        ),
      ];
  return `<ol class="proof">${[reproduced, ...tests].join('')}</ol>`;
}
