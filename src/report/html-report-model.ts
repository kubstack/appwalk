import type { ExecutionReport, ReportFlow, ReportPageFault, ReportResponseScenario, ReportRun } from './contract.js';

/** How a flow ended, in the one word the whole report uses for it: its colour, its filter and its label. */
export type FlowState = 'bad' | 'check' | 'ok' | 'limited' | 'open';

export const FLOW_STATES: readonly FlowState[] = ['bad', 'check', 'ok', 'limited', 'open'];

export const FLOW_STATE_LABEL: Record<FlowState, string> = {
  bad: 'Confirmed problem',
  check: 'To check',
  ok: 'Confirmed to work',
  limited: 'Repeated, not all sent',
  open: 'Not confirmed',
};

/** A variant is confirmed to change the page as planned, which says nothing about whether its flow works. */
export function flowLabel({ flow, state }: FlowView): string {
  return flow.origin === 'derived' && state === 'ok' ? 'Variant confirmed' : FLOW_STATE_LABEL[state];
}

export function flowState(flow: ReportFlow): FlowState {
  if (flow.finding?.status === 'confirmed' || flow.pageFaults) return 'bad';
  if (flow.finding?.status === 'suspected') return 'check';
  if (flow.replayConfirmed) return 'ok';
  return flow.repeatedWithout ? 'limited' : 'open';
}

export interface ScenarioView {
  scenario: ReportResponseScenario;
  /** The address of the changed response, without the application's own origin. */
  address: string;
  /** The flow whose response the scenario changes. */
  base: FlowView;
  /** The derived flow it became, when it was confirmed. */
  flow?: FlowView;
}

export interface FlowView {
  flow: ReportFlow;
  run: RunView;
  state: FlowState;
  /** Set for a derived scenario that is shown under its baseline flow. */
  parent?: FlowView;
  scenarios: ScenarioView[];
}

export interface RunView {
  run: ReportRun;
  /** The fragment of the run's own page. */
  anchor: string;
  name: string;
  /** What tells the run apart in a list of all runs: its own name when another run has the same persona. */
  label: string;
  /** The persona's role, such as "the Form Breaker", or the name of the run when that says more. */
  role?: string;
  /** The flows a reader sees in lists: the discovered ones, and a derived one whose baseline is not in the report. */
  flows: FlowView[];
  /** Derived scenarios, reached from their baseline flow. */
  derived: FlowView[];
}

/** One thing that is wrong, with the flow that shows it. */
export interface ProblemView {
  state: Extract<FlowState, 'bad' | 'check'>;
  title: string;
  summary: string;
  flow: FlowView;
}

export interface ReportView {
  report: ExecutionReport;
  /** The data of the pictures, by their path. */
  pictures: ReadonlyMap<string, string>;
  runs: RunView[];
  flows: FlowView[];
  /** The confirmed ones first. A faulty page is one problem, on however many flows it is told. */
  problems: ProblemView[];
  scenarios: ScenarioView[];
  counts: Record<FlowState, number>;
}

function runRole(run: ReportRun, sharedPersona: boolean): string | undefined {
  // Two runs of one persona can only be told apart by the names the user gave them.
  if (sharedPersona && run.name !== run.persona) return run.name;
  return run.personaTitle?.replace(/^[^,]+,\s*/, '').replace(/^the /, 'The ');
}

function problemsOf(flows: readonly FlowView[]): ProblemView[] {
  // Its title names a faulty page, and where a page broke, only the action after which it did tells two problems apart.
  const keyOf = ({ title, summary, endsFlow }: ReportPageFault): string => (endsFlow ? `${title} ${summary}` : title);
  const pageFaults = new Map<string, ProblemView>();
  for (const view of flows)
    for (const fault of view.flow.pageFaults ?? [])
      if (!pageFaults.has(keyOf(fault))) pageFaults.set(keyOf(fault), { ...fault, state: 'bad', flow: view });
  const reported = flows.flatMap((view): ProblemView[] => {
    const { finding, title } = view.flow;
    if (!finding) return [];
    return [{ state: finding.status === 'confirmed' ? 'bad' : 'check', title, summary: finding.summary, flow: view }];
  });
  const problems = [...pageFaults.values(), ...reported];
  return [...problems.filter(({ state }) => state === 'bad'), ...problems.filter(({ state }) => state === 'check')];
}

/** Arranges the report the way its pages show it, so that every page agrees on what is a flow, a problem and a scenario. */
export function buildReportView(report: ExecutionReport, pictures: ReadonlyMap<string, string>): ReportView {
  const origin = URL.canParse(report.url) ? new URL(report.url).origin : undefined;
  const personaCounts = new Map<string, number>();
  for (const run of report.runs) {
    if (run.persona) personaCounts.set(run.persona, (personaCounts.get(run.persona) ?? 0) + 1);
  }
  const runs = report.runs.map((run): RunView => {
    const shared = run.persona !== undefined && personaCounts.get(run.persona)! > 1;
    const view: RunView = {
      run,
      anchor: `persona-${run.id}`,
      name: run.persona ?? run.name,
      label: shared ? run.name : (run.persona ?? run.name),
      role: run.persona ? runRole(run, shared) : undefined,
      flows: [],
      derived: [],
    };
    const views = run.flows.map((flow): FlowView => ({ flow, run: view, state: flowState(flow), scenarios: [] }));
    const baselines = new Map(
      views.filter(({ flow }) => flow.origin !== 'derived').map((item) => [item.flow.id, item]),
    );
    for (const item of views) {
      item.parent =
        item.flow.origin === 'derived' && item.flow.parentFlowId ? baselines.get(item.flow.parentFlowId) : undefined;
      (item.parent ? view.derived : view.flows).push(item);
    }
    for (const audit of run.responseVariants) {
      const base = [...baselines.values()].find(({ flow }) => flow.id.endsWith(`-flow-${audit.flowIndex + 1}`));
      if (!base) continue;
      base.scenarios = audit.scenarios.map((scenario) => ({
        scenario,
        address: scenario.url.startsWith(`${origin}/`) ? scenario.url.slice(origin!.length) : scenario.url,
        base,
        flow: views.find(({ flow }) => flow.id === scenario.flowId),
      }));
    }
    return view;
  });
  const flows = runs.flatMap((run) => run.flows);
  const inState = (state: FlowState): FlowView[] => flows.filter((flow) => flow.state === state);
  return {
    report,
    pictures,
    runs,
    flows,
    problems: problemsOf(flows),
    scenarios: flows.flatMap((flow) => flow.scenarios),
    counts: {
      bad: inState('bad').length,
      check: inState('check').length,
      ok: inState('ok').length,
      limited: inState('limited').length,
      open: inState('open').length,
    },
  };
}
