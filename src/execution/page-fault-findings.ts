import type { PagePicture } from '../agent/problem-pictures.js';
import type { ReportPageFault } from '../report/contract.js';
import { describePageFault, pageKey } from '../verify/page-fault-sightings.js';
import type { ExplorationRun } from './orchestrate.js';
import type { ConfirmedPageFault, FlowFinding } from './run-types.js';

/** A faulty page as a flow tells it, with the picture its persona took of it. */
export interface ToldPageFault extends Omit<ReportPageFault, 'picture'> {
  picture?: PagePicture;
}

/** What the report says about faulty pages in one run. */
export interface RunPageFaults {
  findings: FlowFinding[];
  /** The faults that are told on the page of a flow, by its position in the run. */
  byFlow: Map<number, ToldPageFault[]>;
}

interface Sighted extends ConfirmedPageFault {
  run: ExplorationRun;
}

/**
 * One finding for each faulty page, however many personas came across it: it is one thing to repair. It is told on the
 * flows whose persona reported it, or else on the first flow that came across it, if possible one without a problem of
 * its own. Every other flow keeps the result it came to.
 */
export function pageFaultFindings(runs: readonly ExplorationRun[]): Map<ExplorationRun, RunPageFaults> {
  const results = new Map(
    runs.map((run): [ExplorationRun, RunPageFaults] => [run, { findings: [], byFlow: new Map() }]),
  );
  const sighted = runs.flatMap((run) => run.pageFaults.map((fault): Sighted => ({ ...fault, run })));
  const keyOf = ({ sighting }: Sighted): string => pageKey(sighting);
  for (const key of new Set(sighted.map(keyOf))) {
    const told = flowsToTellItOn(sighted.filter((candidate) => keyOf(candidate) === key));
    // One title names the problem everywhere, but each flow tells what was measured on its own screen.
    const { title } = describePageFault(told[0]!.sighting);
    told.forEach(({ run, flowIndex, sighting, reported }, position) => {
      const { summary } = describePageFault(sighting);
      const words = reported === undefined ? summary : `${summary} The persona reported: ${reported}`;
      const { findings, byFlow } = results.get(run)!;
      const picture = run.discovery?.flows[flowIndex]?.pageFaultPictures?.get(key);
      byFlow.set(flowIndex, [...(byFlow.get(flowIndex) ?? []), { title, summary: words, picture }]);
      if (position === 0) findings.push({ flowIndex, status: 'confirmed', title, summary: words });
    });
  }
  return results;
}

function flowsToTellItOn(sightings: Sighted[]): Sighted[] {
  const reported = sightings.filter((sighting) => sighting.reported !== undefined);
  if (reported.length > 0) return reported;
  const withoutFinding = sightings.find(
    ({ run, flowIndex }) => !run.findings.some((finding) => finding.flowIndex === flowIndex),
  );
  return [withoutFinding ?? sightings[0]!];
}
