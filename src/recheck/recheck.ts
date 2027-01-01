import type { Browser, BrowserContext, LaunchOptions } from 'playwright';
import { checksOfProblem } from '../agent/flow-checks.js';
import {
  closeBrowserWithTimeout,
  closeTrackedContexts,
  runningBrowser,
  type FlowBaselineState,
} from '../execution/browser-lifecycle.js';
import type { DiscoveryManifestFlow, DiscoveryManifestRun } from '../execution/manifest.js';
import { createPersonaRuns } from '../execution/orchestrate.js';
import { endsSession, executeReplay } from '../execution/replay-execution.js';
import type { RunOptions } from '../execution/run-options.js';
import { navigateOrLogin, RunSession } from '../execution/run-session.js';
import { signInName } from '../execution/run-types.js';
import type { StoredWalk } from '../execution/stored-walk.js';
import { logError } from '../logging/logger.js';
import { appLogger } from '../logging/logger-state.js';
import type { Redactor } from '../security/redaction.js';
import type { StepResult } from '../types.js';
import type { ReplayResult } from '../verify/replay.js';
import { withExploredNames } from '../verify/own-names.js';
import { pageKey } from '../verify/page-fault-sightings.js';
import { moveAddress, type MoveAddress } from './address.js';
import { judgeFlow, judgePageFault, type Judgement } from './judge.js';
import { VERDICT_LABEL, type NotRechecked, type RecheckedItem, type RecheckResult } from './result.js';
import { entriesOf, flowIdOf, needsSecret, storedFlow, titleOf, type StoredFlow } from './stored-flow.js';

export interface RecheckOptions {
  /** How to reach the application and what may be changed on it. Its `url` is the one to check. */
  args: RunOptions;
  /** Which flows, by their number in the manifest; every one that a repetition can judge when not given. */
  selection?: readonly number[];
  redactor: Redactor;
  launchOptions?: LaunchOptions;
  signal?: AbortSignal;
}

/** What a repetition of a flow can judge. */
interface PlannedFlow {
  flow: DiscoveryManifestFlow;
  /** Whether the flow itself can be judged, or only the faulty pages it came across. */
  judgesFlow: boolean;
}

interface Plan {
  repeated: PlannedFlow[];
  left: Array<{ flow: DiscoveryManifestFlow; reason: string }>;
}

/** Repeats what a walk had confirmed, without a model, and says what of it is still so. */
export async function recheck(walk: StoredWalk, options: RecheckOptions): Promise<RecheckResult> {
  const { manifest } = walk;
  const { args, selection, signal } = options;
  const startedAt = new Date().toISOString();
  const { repeated, left } = planRecheck(walk, selection);
  if (repeated.length === 0) throw new Error('This walk has confirmed nothing that could be checked again.');
  const move = moveAddress(manifest.url, args.url);
  const items: FoundItem[] = [];
  const runs = manifest.runs.filter(({ id }) => repeated.some(({ flow }) => flow.runId === id));
  for (const run of runs) {
    if (signal?.aborted) break;
    const flows = repeated.filter(({ flow }) => flow.runId === run.id);
    items.push(...(await new RunRecheck(walk, run, move, options).repeat(flows)));
  }
  return options.redactor.redact(
    {
      url: args.url,
      walk: { url: manifest.url, createdAt: manifest.createdAt },
      startedAt,
      completedAt: new Date().toISOString(),
      items: withoutRepeatedFaults(items),
      notRechecked: left.map(({ flow, reason }): NotRechecked => ({
        title: titleOf(flow),
        run: runNameOf(manifest.runs.find(({ id }) => id === flow.runId)!),
        flowId: flow.origin === 'derived' ? flow.scenarioId! : flowIdOf(flow),
        reason,
      })),
      cancelled: signal?.aborted ?? false,
    },
    { preserveToolInputs: true },
  ) as RecheckResult;
}

const runNameOf = ({ persona, name }: DiscoveryManifestRun): string => persona ?? name;

const CHANGED_RESPONSE = 'It ran on a response of the server that Appwalk had changed.';
const NO_CHECK = 'No check of the walk shows this problem, so only a person can tell.';
const SECRET_VALUE = 'It needs a value that the walk did not store, because it was secret.';

/** What the walk had confirmed: the flows that work, the problems and the faulty pages. */
function planRecheck(walk: StoredWalk, selection: readonly number[] | undefined): Plan {
  const { flows } = walk.manifest;
  const unknown = selection?.filter((id) => !flows.some((flow) => flow.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`Unknown flow id(s): ${unknown.join(', ')}. Available: 1-${flows.length}.`);
  const plan: Plan = { repeated: [], left: [] };
  for (const flow of flows) {
    const confirmed = flow.replayConfirmed || flow.finding?.status === 'confirmed';
    if ((selection && !selection.includes(flow.id)) || (!confirmed && !flow.pageFaults)) continue;
    const entries = entriesOf(walk, flow);
    if (flow.origin === 'derived') plan.left.push({ flow, reason: CHANGED_RESPONSE });
    else if (needsSecret(entries)) plan.left.push({ flow, reason: SECRET_VALUE });
    else {
      const showsNothing = flow.finding !== undefined && checksOfProblem(entries, flow.problemChecks).length === 0;
      const toldWithPage = flow.pageFaults?.some(({ reported }) => reported) ?? false;
      if (confirmed && showsNothing && !toldWithPage) plan.left.push({ flow, reason: NO_CHECK });
      const judgesFlow = confirmed && !showsNothing;
      if (judgesFlow || flow.pageFaults) plan.repeated.push({ flow, judgesFlow });
    }
  }
  return plan;
}

/** An item that may be told by another flow too. */
type FoundItem = RecheckedItem & { faultKey?: string };

/** A faulty page that several flows came across is one problem. The flow that says the most about it tells of it. */
function withoutRepeatedFaults(items: readonly FoundItem[]): RecheckedItem[] {
  const clarity = ['still-there', 'gone', 'cannot-tell'];
  const best = new Map<string, RecheckedItem>();
  for (const item of items) {
    if (item.faultKey === undefined) continue;
    const other = best.get(item.faultKey);
    if (!other || clarity.indexOf(item.verdict) < clarity.indexOf(other.verdict)) best.set(item.faultKey, item);
  }
  return items
    .filter((item) => item.faultKey === undefined || best.get(item.faultKey) === item)
    .map(({ faultKey: _, ...item }) => item);
}

/** The repetition of what one persona had confirmed, in a browser and with the login of its own. */
class RunRecheck {
  private readonly session: RunSession;
  private readonly contexts = new Set<BrowserContext>();
  private readonly repeatedPages: Array<Pick<StepResult, 'url' | 'snapshot'>> = [];

  constructor(
    private readonly walk: StoredWalk,
    private readonly run: DiscoveryManifestRun,
    private readonly move: MoveAddress,
    private readonly options: RecheckOptions,
  ) {
    const { args, redactor, launchOptions } = options;
    const { persona, name, account, scope, expectations } = run;
    const [own] = createPersonaRuns({ ...args, runs: [{ name, persona, account, scope, expect: expectations }] });
    const logger = appLogger.child({ runId: run.id, persona: runNameOf(run) });
    this.session = new RunSession(run.id, own!.args, redactor, logger, launchOptions);
    this.session.phase = 'replay';
  }

  /** What the flows came to. An application that could not be opened or signed in to is an error. */
  async repeat(flows: readonly PlannedFlow[]): Promise<FoundItem[]> {
    const { session } = this;
    const items: FoundItem[] = [];
    session.logger.phase(`Repeating ${flows.length} flow(s)`);
    try {
      let browser = await session.lifecycle.launchBrowser();
      const { page, baselineStorageState } = await session.prepareApplication(browser);
      await page.context().close();
      for (const planned of flows) {
        if (this.options.signal?.aborted) break;
        browser = await runningBrowser(browser, session.lifecycle);
        const found = await this.repeatFlow(planned, browser, baselineStorageState);
        browser = found.browser;
        items.push(...found.items);
      }
      await closeTrackedContexts(this.contexts, session.logger, 'the check');
      await closeBrowserWithTimeout(browser, session.logger, 'the check');
    } finally {
      await session.close();
    }
    return items;
  }

  private async repeatFlow(
    planned: PlannedFlow,
    browser: Browser,
    baseline: FlowBaselineState,
  ): Promise<{ items: FoundItem[]; browser: Browser }> {
    const { flow } = planned;
    const { session, walk, move, repeatedPages } = this;
    const stored = storedFlow(flow, { walk, move, secrets: session.secrets, repeatedPages });
    try {
      const { replayResult, replayBrowser } = await this.replay(stored, browser, baseline);
      const pages = [replayResult.start, ...replayResult.steps];
      repeatedPages.push(...pages.map(({ url, snapshot }) => ({ url, snapshot })));
      const items = this.itemsOf(planned, stored, this.withoutSecrets(replayResult));
      for (const { verdict, title } of items) session.logger.info(`${VERDICT_LABEL[verdict]}: ${title}`);
      return { items, browser: replayBrowser };
    } catch (error) {
      // What went wrong here says nothing about the other flows.
      const reason = `It could not be repeated: ${logError(error)}`;
      session.logger.warn(`${stored.title}: ${reason}`);
      const problem = flow.finding?.summary;
      return { items: [this.item(stored, { verdict: 'cannot-tell', title: stored.title, problem, reason })], browser };
    }
  }

  private async replay(stored: StoredFlow, replayBrowser: Browser, baselineStorageState: FlowBaselineState) {
    const { session } = this;
    const { flow, startAddress, actions, checks, createdNumbers, title } = stored;
    return executeReplay(
      {
        replayBrowser,
        flow: { startAddress, outcome: flow.finding ? 'problem' : 'as_expected' },
        flowIndex: flow.runFlowIndex,
        args: session.args,
        persona: session.persona,
        redactor: session.redactor,
        flowLogger: session.logger.child({ flowIndex: flow.runFlowIndex + 1 }),
        guardOptions: session.guardOptions,
        uploadInputs: session.uploadInputs,
        baselineStorageState,
        signInAgain: this.signsInAgain(),
        getBlockedRequests: () => session.blockedRequests('replay'),
        navigateOrLogin,
        setActiveRecorder: (recorder) => {
          session.activeRecorder = recorder;
        },
        trackedContexts: this.contexts,
        browsers: session.browsers,
      },
      { actions, expectedExpectations: checks, label: title, createdNumbers },
    );
  }

  /** Whether the first login of the walk did not last for all its flows: it signed in anew for some of them. */
  private signsInAgain(): boolean {
    const { manifest, entries } = this.walk;
    const first = signInName(this.run.id, 1);
    return (
      endsSession(entries.filter(({ runId }) => runId === this.run.id)) ||
      manifest.flows.some(({ runId, signIn }) => runId === this.run.id && signIn !== undefined && signIn !== first)
    );
  }

  /** The pages as the walk stored its own, so that the two can be compared. */
  private withoutSecrets(result: ReplayResult): ReplayResult {
    const clean = <Page extends Pick<StepResult, 'url' | 'snapshot'>>(page: Page): Page => ({
      ...page,
      ...(this.session.redactor.redact({ url: page.url, snapshot: page.snapshot }) as Pick<Page, 'url' | 'snapshot'>),
    });
    return { ...result, start: clean(result.start), steps: result.steps.map(clean) };
  }

  private itemsOf({ flow, judgesFlow }: PlannedFlow, stored: StoredFlow, result: ReplayResult): FoundItem[] {
    return [
      ...(judgesFlow ? [this.item(stored, judgeFlow(stored, result))] : []),
      ...(flow.pageFaults ?? []).map((seen) => {
        const fault = { ...seen, url: this.move(seen.url) };
        return { ...this.item(stored, judgePageFault(fault, result)), faultKey: pageKey(fault) };
      }),
    ];
  }

  /** Told with the names of the walk: the ones a repetition gives to its own records say nothing to a reader. */
  private item({ id, actions, flow, freshPart }: StoredFlow, judgement: Judgement): RecheckedItem {
    return {
      ...withExploredNames(judgement, flow.ownNames ?? [], freshPart),
      run: runNameOf(this.run),
      flowId: id,
      steps: actions.length,
    };
  }
}
