import type { ReportExpectationResult, ReportRun } from './contract.js';

/** What of the user's request the runs did not verify. The outcome of the execution, every page of the report and the
 * answer in a chat tell it from here. */
export interface Unverified {
  /** The runs whose persona said what it did not finish. */
  notFinished: Array<ReportRun & { notFinished: string }>;
  /** The expectations that no run settled, each once: no check came to them, or none could tell. */
  expectations: ReportExpectationResult[];
}

const isSettled = ({ status }: ReportExpectationResult): boolean => status === 'met' || status === 'violated';

export function unverified(runs: readonly ReportRun[]): Unverified {
  const results = runs.flatMap(({ expectationResults }) => expectationResults);
  const settled = new Set(results.filter(isSettled).map(({ text }) => text));
  // Of several runs that did not settle one, a run that looked at it says more than one that did not come to it.
  const open = [
    ...results.filter(({ status }) => status === 'unchecked'),
    ...results.filter(({ status }) => status === 'unknown'),
  ];
  return {
    notFinished: runs.filter((run): run is ReportRun & { notFinished: string } => run.notFinished !== undefined),
    expectations: [
      ...new Map(open.filter(({ text }) => !settled.has(text)).map((result) => [result.text, result])).values(),
    ],
  };
}
