import { pageKey, type PageFaultSighting } from '../verify/page-fault-sightings.js';
import { checksOf, checksOfProblem } from './flow-checks.js';
import type { LoopStep } from './loop-types.js';

/** What a persona saw. In memory only until the report is written. */
export interface PagePicture {
  /** A JPEG in base64. */
  jpeg: string;
  /** The step that left the page, counted from 1 among the steps of the flow, or 0 for the page the flow started on. */
  step: number;
  /** Whether that step was a check that failed. */
  failedCheck?: boolean;
}

/** Takes a picture of the page as it is now, if there is one to take. */
type Photograph = () => Promise<string | undefined>;

/**
 * The pictures of what is wrong in one flow. Which failed check shows the problem is known only when the flow is over,
 * and by then the page has moved on, so each one is photographed when it fails.
 */
export class ProblemPictures {
  /** The pictures of faulty pages, by `pageKey`. */
  readonly ofPageFaults = new Map<string, PagePicture>();
  private readonly ofChecks = new Map<LoopStep, PagePicture>();

  constructor(private readonly photograph: Photograph) {}

  /** To be called after every step of the flow, and before the first one. `faults` are those seen in the flow so far. */
  async stepDone(steps: readonly LoopStep[], faults: readonly PageFaultSighting[]): Promise<void> {
    const last = steps.at(-1);
    const failedCheck = last && checksOf([last])[0]?.result?.expectation?.status === 'violated';
    const added = faults.map(pageKey).filter((key) => !this.ofPageFaults.has(key));
    if (!failedCheck && added.length === 0) return;
    const jpeg = await this.photograph();
    if (jpeg === undefined) return;
    if (failedCheck) this.ofChecks.set(last, { jpeg, step: steps.length, failedCheck });
    for (const key of added) this.ofPageFaults.set(key, { jpeg, step: steps.length });
  }

  /** The picture of the problem the flow ended with: of the last failed check that shows it, or else of the page the
   * persona reported it on. */
  async ofProblem(
    steps: readonly LoopStep[],
    problemChecks: readonly number[] | undefined,
  ): Promise<PagePicture | undefined> {
    const shown = checksOfProblem(steps, problemChecks).at(-1);
    const picture = shown && this.ofChecks.get(shown);
    if (picture) return picture;
    const jpeg = await this.photograph();
    return jpeg === undefined ? undefined : { jpeg, step: steps.length };
  }
}
