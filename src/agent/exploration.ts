import type { Page } from 'playwright';
import { showsBrokenPage } from '../browser/broken-page.js';
import { faultLabelOf } from '../browser/page-faults.js';
import { openStartPage } from '../browser/open-page.js';
import { captureScreenshot } from '../browser/screenshot.js';
import { toStepResult } from '../browser/snapshot.js';
import {
  OUTPUT_LIMIT,
  type LlmProvider,
  type ProviderTurn,
  type ToolCall,
  type ToolDefinition,
} from '../providers/provider.js';
import { containsRedactedValue, defaultRedactor, REDACTED_VALUE, type Redactor } from '../security/redaction.js';
import type { ExpectationObservation, StepResult } from '../types.js';
import { actionLabel } from './steps.js';
import { ActiveFlow, finalStateOf, markRecords, type FlowEnding, type RecordMarks } from './active-flow.js';
import {
  actionBudgetCost,
  actionDescription,
  actionFailureReason,
  belongsToCheck,
  checkpointInput,
  contradictionIn,
  countsQuestion,
  DEFAULT_CONTEXT_CHECKPOINT_ACTIONS,
  hasCheckOf,
  lastStepResult,
  MAX_INVALID_FLOW_COMPLETES,
  MAX_CHECK_STEPS_BEYOND_BUDGET,
  MISSING_CHECK,
  NOTHING_DONE,
  NOTHING_DONE_OF_SCOPE,
  unknownExpectation,
  uncheckedCountsNote,
  uncheckedExpectationsNote,
  nextFlowInput,
  openQuestionsAbout,
  pageObservation,
  readCompletion,
  readScopeLeft,
  remainingBudgetLine,
  repeatedWritesNote,
  repeatsQuestion,
  UNREPORTED,
} from './loop-helpers.js';
import type { AgentLoopOptions } from './loop-options.js';
import type { FlowResult, LoopResult, LoopStep, LoopStopReason } from './loop-types.js';
import { FlowInterruption, isBrowserGone } from './flow-interruption.js';
import { LookSurvey } from './look-survey.js';
import { pageContent } from './page-content.js';
import { pageRequestsNote } from './page-requests.js';
import { ProblemPictures } from './problem-pictures.js';
import { buildSystemPrompt } from './system-prompt.js';
import { checksOf } from './flow-checks.js';
import { executeToolCall, TOOL_DEFINITIONS, type TabRegistryHandle, type ToolRuntime } from './tools.js';
import { validateToolInput } from './validation.js';
import { SharedAddress, sharedAddressNote } from './shared-address.js';
import type { UncheckedCount } from './unchecked-counts.js';
import { awaitsAnswer, distinctRequests, type BlockedRequest } from '../safety/guard.js';
import { tellPageFault } from '../verify/page-fault-sightings.js';
import type { VerificationMode } from './verification.js';

const FLOW_COMPLETE = TOOL_DEFINITIONS.find((tool) => tool.name === 'flowComplete')!;

/** What an action did, and what the model is told about it. */
interface ActionOutcome {
  step: LoopStep;
  resultText: string;
  /** What the action caused beyond the page itself. The model sees it appended to the tool result; a context
   * checkpoint replaces that result, so it carries the notes over. */
  notes: string[];
}

/**
 * One run's exploration: the model decides the next step, the browser carries it out, and the result goes back to the
 * model, flow after flow, until the action budget is spent or the model stops. What was found so far can be read at any
 * time (`result`), so a failure partway through loses nothing.
 */
export class Exploration {
  readonly flows: FlowResult[] = [];
  private readonly history: LoopStep[] = [];
  private readonly expectationObservations: ExpectationObservation[] = [];
  private readonly redactor: Redactor;
  private readonly mode: VerificationMode | VerificationMode[];
  private readonly toolRuntime: ToolRuntime;
  /** What the persona may use; the model is offered nothing else, and a call to a forbidden tool is refused. */
  private readonly offeredTools: ToolDefinition[];
  /** Kept behind a stable handle so attachPopupDetection, wired up before the exploration started, can register a
   * self-opened popup into whichever registry is current. */
  private readonly tabs: TabRegistryHandle;
  /** The flow being explored, or nothing between two of them. */
  private flow: ActiveFlow | undefined;
  private actionCount = 0;
  /** Action count when the provider conversation was last started fresh: at the start, at a checkpoint, at a new flow. */
  private lastContextResetAt = 0;
  private invalidFlowCompletes = 0;
  /** The model was asked whether a part of the scope is left, and has done nothing since. */
  private askedForRest = false;
  /** What the model said is left of the scope as it ended the exploration, '' for nothing. */
  private scopeLeft: string | undefined;
  /** The model has ended the exploration, and at most completes the flow it is in. */
  private ending = false;
  /** Why the last answer of the model ended before the model was done with it. It then did not decide to stop. */
  private brokenOff: string | undefined;
  /** The pages that crashed or stopped responding so far, each with the action that did it. */
  private readonly brokenPages = new Set<string>();
  /** What was measured about the look of the application, for a persona that judges it. */
  private readonly look: LookSurvey | undefined;
  /** How much of what was left out the model has been told in its current conversation. */
  private leftOutTold: ReadonlySet<string> = new Set();
  /** How many of the stopped requests the model has been told of, each with the action or the page that wanted it. */
  private blockedTold = 0;
  /** Whether the application turned out to need one address for everything. */
  private readonly shared: SharedAddress;
  private sharedTold = false;

  constructor(
    private page: Page,
    private readonly provider: LlmProvider,
    private readonly options: AgentLoopOptions,
  ) {
    this.redactor = options.redactor ?? defaultRedactor;
    this.mode = options.persona?.verificationMode ?? options.verificationMode ?? 'completion';
    this.toolRuntime = {
      safety: options.safety,
      browserRestartHooks: options.browserRestartHooks,
      browserLifecycle: options.browserLifecycle,
      uploadInputs: options.uploadInputs,
    };
    this.offeredTools = TOOL_DEFINITIONS.filter((tool) => !options.persona?.forbiddenTools?.includes(tool.name));
    this.look = options.persona?.judgesLook ? new LookSurvey(this.redactor, options.logger) : undefined;
    this.shared = new SharedAddress(options.safety?.originPolicy?.allowed ?? new Set([new URL(page.url()).origin]));
    this.tabs = options.tabRegistryHandle ?? { tabs: new Map() };
  }

  async run(): Promise<LoopResult> {
    const { logger } = this.options;
    const initialUrl = this.page.url();
    const start = await toStepResult(this.page, this.redactor);
    const screenshot = await this.screenshot();
    const systemPrompt = this.systemPrompt();
    let turn: ProviderTurn | undefined = await this.startContext(
      systemPrompt,
      `Current page:\n${pageObservation(start)}`,
      screenshot,
    );
    logger?.debug('agent.turn_started', 'Agent context started', { flowIndex: 0, actionCount: 0 });
    await this.beginFlow(start);
    logger?.phase('Exploring flow 1');

    let interruption: FlowInterruption | undefined;
    while (true) {
      try {
        turn ??= await this.startNextFlow(systemPrompt, initialUrl, { interruption });
        return await this.explore(systemPrompt, initialUrl, turn);
      } catch (error) {
        interruption = await this.interruptionBehind(error);
        if (!interruption) throw error;
        await this.completeInterrupted(interruption);
        if (this.stepsRemaining <= 0) return this.result('completed');
        if (this.ending) return this.endedByModel('agent_stopped');
        turn = undefined;
      }
    }
  }

  /** Follows the agent from its given turn to the end of the exploration, or to an interruption of the current flow. */
  private async explore(systemPrompt: string, initialUrl: string, firstTurn: ProviderTurn): Promise<LoopResult> {
    const { maxSteps } = this.options;
    let turn = firstTurn;
    while (true) {
      const flow = this.flow!;
      let ending: FlowEnding | undefined;
      let firstOfNext: ToolCall | undefined;
      if (turn.type === 'tool_call' && turn.toolCall.name === FLOW_COMPLETE.name) {
        const { toolCall } = turn;
        const input = this.completionInput(flow, toolCall);
        if ('error' in input) {
          if (this.scopeLeft !== undefined) return this.result('agent_stopped');
          if (this.invalidFlowCompletes >= MAX_INVALID_FLOW_COMPLETES) return this.result('no_progress');
          turn = await this.answer(toolCall, `Error: ${input.error}`);
          continue;
        }
        ending = { toolCall, input: input.valid };
        const request = this.whatIsMissing(flow, ending);
        if (request !== undefined) {
          turn = await this.sendBack(flow, ending, request);
          continue;
        }
      } else if (
        flow.ending &&
        (!belongsToCheck(turn) || flow.checkStepsBeyondBudget >= MAX_CHECK_STEPS_BEYOND_BUDGET)
      ) {
        // Moving on instead of adding the missing check completes the flow the way the agent already said. What it
        // does from here on belongs to the next flow, this action included: an agent that sends several actions at
        // once has planned the others after it.
        ending = flow.ending;
        if (turn.type === 'tool_call') firstOfNext = turn.toolCall;
      }
      if (ending) {
        await this.completeFlow(flow, ending);
        if (this.stepsRemaining <= 0) return this.result('completed');
        if (this.ending) return this.endedByModel('agent_stopped');
        // Leftover budget after a flow ending must not just go unused.
        turn = await this.startNextFlow(systemPrompt, initialUrl, { firstAction: firstOfNext });
        continue;
      }
      // A final provider turn may still classify the last observed browser state as a
      // completed flow, but it must never be allowed to execute another browser action, except for the check it was sent back for.
      if (turn.type === 'text' && turn.incompleteReason) this.brokenOff = turn.incompleteReason;
      if (turn.type === 'text' || (this.actionCount >= maxSteps && !flow.ending)) {
        const next: ProviderTurn | undefined = await this.requestReport(systemPrompt, flow, turn);
        if (next) {
          turn = next;
          continue;
        }
        if (turn.type === 'text') return this.stopWithText(turn.text, flow);
        break;
      }
      const { toolCall } = turn;
      const outcome = await this.act(flow, toolCall);
      const next = await this.nextTurn(systemPrompt, flow, toolCall, outcome);
      if (!next) break;
      turn = next;
    }

    const unfinished = this.flow!;
    if (unfinished.ending) await this.completeFlow(unfinished, unfinished.ending);
    else this.logIncomplete(unfinished);
    return this.result('budget_exhausted');
  }

  /** What interrupted the current flow, if that is what an error came from. The flow after it can still be explored. One
   * in which nothing was done yet tells nothing, and the next one would only end the same way. */
  private async interruptionBehind(error: unknown): Promise<FlowInterruption | undefined> {
    if (this.options.signal?.aborted || !this.flow || this.history.length === this.flow.startIndex) return undefined;
    return FlowInterruption.behind(error, this.page);
  }

  /** Keeps a flow that could not go on. What its agent already said of it still counts. */
  private async completeInterrupted(interruption: FlowInterruption): Promise<void> {
    const { logger, onBrowserLost } = this.options;
    const flow = this.flow!;
    const { brokenPage } = interruption;
    logger?.warn(`    ${this.redactor.text(interruption.tell())} Going on with the next flow.`);
    if (brokenPage) this.brokenPages.add(this.redactor.text(interruption.tell()));
    else onBrowserLost?.(flow.index);
    const page = brokenPage ?? lastStepResult(this.history.slice(flow.startIndex));
    await this.keepFlow(
      flow,
      flow.ending ?? interruption.ending(),
      page && this.withoutSecrets(page),
      flow.ending !== undefined,
    );
  }

  /** Everything found so far, as the outcome of an exploration that ends now. */
  result(stopReason: LoopStopReason): LoopResult {
    return {
      history: this.history,
      flows: this.flows,
      exhausted: stopReason === 'budget_exhausted',
      stopReason,
      sharedAddress: this.shared.found,
      notFinished: this.scopeLeft || undefined,
      finalPage: this.page,
    };
  }

  /** The end of an exploration to which the model said nothing more. One that was cut off is no decision to stop, so what
   * is left untested has another reason, which the user has to know. */
  private endedByModel(stopReason: LoopStopReason): LoopResult {
    if (this.brokenOff === undefined) return this.result(stopReason);
    throw new Error(
      this.brokenOff === OUTPUT_LIMIT
        ? 'The model reached the length limit of one answer before it said what to do next, also when it was asked again with a higher limit.'
        : `The answer of the model ended before it said what to do next (${this.brokenOff}).`,
    );
  }

  private get stepsRemaining(): number {
    return this.options.maxSteps - this.actionCount;
  }

  private uncheckedExpectations(): string {
    return uncheckedExpectationsNote(this.options.expectations ?? [], this.expectationObservations);
  }

  /** Built once: the upload directory is user-owned input, not something the run changes. */
  private systemPrompt(): string {
    const { maxSteps, persona, scope, expectations, uploadInputs, restoresData } = this.options;
    // Only a persona that uploads by its brief is offered the sample files; the user's own go to everyone.
    const uploads = uploadInputs?.list({ withSamples: persona?.coreActionTypes?.includes('uploadFile') });
    return buildSystemPrompt(maxSteps, this.showsScreenshots(), persona, scope, expectations, uploads, restoresData);
  }

  private showsScreenshots(): boolean {
    return Boolean(this.options.captureScreenshots) && !this.options.persona?.withoutScreenshots;
  }

  private async screenshot(): Promise<string | undefined> {
    return this.showsScreenshots() ? captureScreenshot(this.page, this.redactor) : undefined;
  }

  /** A picture for the report. Without one a problem is still told, so a page that cannot be photographed costs no more
   * than its picture. */
  private async photograph(): Promise<string | undefined> {
    if (!this.options.captureScreenshots) return undefined;
    try {
      return await captureScreenshot(this.page, this.redactor);
    } catch (error) {
      this.options.logger?.debug('report.picture_failed', 'Could not take a picture for the report', {
        error: (error as Error).message,
      });
      return undefined;
    }
  }

  private async startContext(
    systemPrompt: string,
    initialInput: string,
    screenshot: string | undefined,
    beforeEnding = false,
  ): Promise<ProviderTurn> {
    const { signal } = this.options;
    this.leftOutTold = new Set();
    this.sharedTold = false;
    this.look?.forgetTold();
    const input = [
      initialInput,
      ...this.brokenPageNotes(),
      ...this.openingNotes(),
      ...this.leftOutNotes(),
      ...this.sharedAddressNotes(),
      ...(await this.lookNotes()),
    ].join('\n\n');
    return this.provider.start({
      systemPrompt,
      tools: this.offeredTools,
      initialInput: input,
      screenshot,
      signal,
      beforeEnding,
    });
  }

  private async lookNotes(): Promise<string[]> {
    return (await this.look?.notesOn(this.page)) ?? [];
  }

  /** What pages were not given since the model was last told, so that it does not take the effect for a problem. */
  private leftOutNotes(): string[] {
    const sites = this.options.getLeftOutSites?.() ?? [];
    const added = sites.filter((site) => !this.leftOutTold.has(site));
    this.leftOutTold = new Set(sites);
    if (added.length === 0) return [];
    return [
      `Left out, because the setup does not allow pages to load from these sites:\n${pageContent(added.join('\n'))}\nWhat is missing or looks wrong only for that reason is not a problem of the application.`,
    ];
  }

  /** Told in every new conversation: a model that only knows of the last one goes back to those before it. */
  private brokenPageNotes(): string[] {
    if (this.brokenPages.size === 0) return [];
    return [
      `These actions broke the page. Appwalk has recorded each of them as a problem:\n${pageContent([...this.brokenPages].join('\n'))}\nDo not do them again: the flow would only end there. Explore what does not need them.`,
    ];
  }

  /** What a page wanted to send by itself, most often as it opened. No action of the model caused it, so nothing else tells it. */
  private openingNotes(): string[] {
    const blocked = this.options.getBlockedRequests?.() ?? [];
    const requests = distinctRequests(blocked.slice(this.blockedTold));
    this.blockedTold = blocked.length;
    if (requests.length === 0) return [];
    return [
      `The safety policy did not send what the page wanted to send to the application by itself:\n${pageContent(requests.join('\n'))}\nContent that is missing, or a message that it could not be loaded, may come only from that and is then not a problem of the application.`,
    ];
  }

  private sharedAddressNotes(): string[] {
    const { found } = this.shared;
    if (found === undefined || this.sharedTold) return [];
    this.sharedTold = true;
    return [sharedAddressNote(found)];
  }

  private answer(toolCall: ToolCall, result: string, screenshot?: string): Promise<ProviderTurn> {
    return this.provider.continue(
      { toolCallId: toolCall.id, toolName: toolCall.name, result, screenshot },
      { signal: this.options.signal },
    );
  }

  /** The tabs are reset too, so their ids stay predictable ("tab-0" is always the flow's starting page) and a flow
   * never sees a tab left open by a previous, independent flow. */
  private async beginFlow(start: StepResult): Promise<ActiveFlow> {
    this.tabs.tabs = new Map([['tab-0', this.page]]);
    const { recorder } = this.options;
    const pictures = new ProblemPictures(() => this.photograph());
    const flow = new ActiveFlow(
      this.flows.length,
      start,
      this.page.url(),
      this.history.length,
      this.actionCount,
      recorder,
      pictures,
    );
    this.flow = flow;
    await pictures.stepDone([], flow.pageFaults([]));
    return flow;
  }

  /**
   * A new provider context and a new browser context keep the next flow independent from the completed one: every flow
   * starts from the same baseline, not from what the previous one left behind. Without a starter (a caller that does
   * not own the browser lifecycle) the same page is reused as before. An
   * action the agent has already sent is carried out before it is asked for the next one.
   */
  private async startNextFlow(
    systemPrompt: string,
    initialUrl: string,
    { firstAction, interruption }: { firstAction?: ToolCall; interruption?: FlowInterruption },
  ): Promise<ProviderTurn> {
    const { logger, startFlowPage } = this.options;
    if (startFlowPage) this.page = await startFlowPage(this.page, initialUrl);
    else await openStartPage(this.page, initialUrl);
    const start = await toStepResult(this.page, this.redactor);
    const flow = await this.beginFlow(start);
    logger?.phase(`Exploring flow ${flow.index + 1}`);
    const first = firstAction && (await this.act(flow, firstAction));
    const current = first ? (first.step.result ?? (await toStepResult(this.page, this.redactor))) : start;
    const screenshot = await this.screenshot();
    this.lastContextResetAt = this.actionCount;
    const input = nextFlowInput(this.flows, current, this.stepsRemaining, {
      firstAction: first,
      interrupted: interruption && this.redactor.text(interruption.tell()),
    });
    const turn = await this.startContext(systemPrompt, input, screenshot);
    logger?.debug('agent.turn_started', 'New agent context started for the next flow', {
      flowIndex: flow.index,
      remainingSteps: this.stepsRemaining,
    });
    return turn;
  }

  /** Adds a step to the history and hands it on as evidence, which is stored as it stands. A response whose JSON body
   * is still being read would be stored without it, so the bodies are awaited first (each read has its own time limit). */
  private async record(step: LoopStep, flow: ActiveFlow): Promise<void> {
    this.history.push(step);
    if (!this.options.onStep) return;
    await this.options.recorder?.waitForPendingBodies();
    this.options.onStep(step, this.history.length - 1, flow.index);
  }

  /**
   * Asks once what became of a flow the model leaves unfinished by ending the exploration or by spending the budget.
   * Nothing to ask, or no answer to it, ends the exploration.
   */
  private async requestReport(
    systemPrompt: string,
    flow: ActiveFlow,
    turn: ProviderTurn,
  ): Promise<ProviderTurn | undefined> {
    const { logger, signal } = this.options;
    if (flow.askedToReport || !finalStateOf(this.history.slice(flow.startIndex))) return undefined;
    flow.askedToReport = true;
    const request = UNREPORTED + this.uncheckedExpectations();
    this.ending = true;
    logger?.debug('flow.report_requested', 'Agent ended the exploration in the middle of a flow', {
      flowIndex: flow.index,
    });
    try {
      if (turn.type === 'tool_call') {
        return await this.provider.continue(
          { toolCallId: turn.toolCall.id, toolName: turn.toolCall.name, result: request },
          { signal, beforeEnding: true },
        );
      }
      const current = await toStepResult(this.page, this.redactor);
      const state = checkpointInput(this.history, flow.startIndex, current, this.flows, this.stepsRemaining);
      this.lastContextResetAt = this.actionCount;
      return await this.startContext(systemPrompt, `${state}\n\n${request}`, await this.screenshot(), true);
    } catch (error) {
      if (signal?.aborted) throw error;
      logger?.debug('flow.report_failed', 'Could not ask about the unfinished flow', {
        error: (error as Error).message,
      });
      return undefined;
    }
  }

  private async stopWithText(text: string, flow: ActiveFlow): Promise<LoopResult> {
    const { logger } = this.options;
    const exhausted = this.stepsRemaining <= 0;
    // An empty text (e.g. the model's final reply when the budget ran out mid-turn) must stay undefined, not '' —
    // evidence.jsonl itself requires finalText to be non-empty when present, and `flow.title ?? flow.finalText`
    // elsewhere would otherwise resolve to '' instead of falling through, since `??` treats an empty string as present.
    const finalText = text.trim() ? this.redactor.text(text) : undefined;
    await this.record({ finalText, result: await toStepResult(this.page, this.redactor) }, flow);
    const retained = `before the next flow was completed; retained ${this.flows.length} completed flow(s)`;
    if (exhausted) logger?.warn(`    Exploration reached the action budget ${retained}`);
    else if (this.flows.length === 0) logger?.warn('    Exploration stopped before completing a flow');
    // An agent that did nothing since its last flow is done, not stopped in the middle of something.
    else if (this.actionCount > flow.actionsBefore) logger?.warn(`    Exploration ended ${retained}`);
    logger?.debug('exploration.agent_stopped', 'Agent returned text without calling flowComplete', {
      flowIndex: flow.index,
      actionCount: this.actionCount,
      exhausted,
    });
    return this.endedByModel(exhausted ? 'budget_exhausted' : 'agent_stopped');
  }

  /** The checked input of a `flowComplete` call. Invalid ones in a row are counted, as nothing else bounds them. */
  private completionInput(
    flow: ActiveFlow,
    toolCall: ToolCall,
  ): { valid: Record<string, unknown> } | { error: string } {
    const { logger } = this.options;
    try {
      const valid = validateToolInput(FLOW_COMPLETE, toolCall.input);
      if (this.history.length === flow.startIndex) throw new Error(this.nothingDone(valid));
      this.invalidFlowCompletes = 0;
      return { valid };
    } catch (failure) {
      const error = (failure as Error).message;
      logger?.debug('agent.tool_call_invalid', 'Agent returned invalid flow completion input', { error });
      this.invalidFlowCompletes += 1;
      if (this.invalidFlowCompletes >= MAX_INVALID_FLOW_COMPLETES) {
        logger?.warn(`    Exploration stopped: ${this.invalidFlowCompletes} invalid flowComplete calls in a row`);
      }
      return { error };
    }
  }

  /** The answer to the ending of a flow in which nothing was done. Said again after the question it asks, such an ending
   * tells what of the scope is left. */
  private nothingDone(input: Record<string, unknown>): string {
    if (this.options.scope === undefined || input.outcome !== 'not_tested') return NOTHING_DONE;
    if (this.askedForRest) this.endWithScopeLeft(input);
    this.askedForRest = true;
    return NOTHING_DONE_OF_SCOPE;
  }

  /** Keeps what is left of the scope, from the `flowComplete` the exploration ends with. */
  private endWithScopeLeft(input: Record<string, unknown>): void {
    if (this.options.scope === undefined) return;
    this.scopeLeft = readScopeLeft(input, this.redactor);
    if (this.scopeLeft) this.options.logger?.warn(`    Not finished: ${this.scopeLeft}`);
  }

  private completionOf(flow: ActiveFlow, { input }: FlowEnding): ReturnType<typeof readCompletion> {
    return readCompletion(input, this.redactor, this.history.slice(flow.startIndex), this.options.expectations);
  }

  /** What to ask of the agent before its flow counts as complete, if anything. Each question is asked once per flow. */
  private whatIsMissing(flow: ActiveFlow, ending: FlowEnding): string | undefined {
    const steps = this.history.slice(flow.startIndex);
    const contradiction = flow.ending ? undefined : contradictionIn(this.completionOf(flow, ending).outcome, steps);
    if (contradiction) return contradiction;
    const repeats = flow.ending ? undefined : repeatsQuestion(this.uncheckedRepeats(flow, ending));
    if (repeats) return repeats;
    const counts = flow.ending ? [] : this.uncheckedCounts(flow, ending);
    if (this.lacksCheck(flow, ending)) {
      const note = uncheckedCountsNote(counts);
      return MISSING_CHECK + (note && `\n\n${note}`) + this.uncheckedExpectations();
    }
    const aboutCounts = countsQuestion(counts);
    if (aboutCounts) return aboutCounts;
    if (flow.askedAboutProblem) return undefined;
    const announced = flow
      .pageFaults(steps)
      .map((sighting) => `${faultLabelOf(sighting.fault)}: ${tellPageFault(sighting)}`);
    const questions = openQuestionsAbout(
      ending.input,
      this.completionOf(flow, ending),
      steps,
      announced,
      this.options.expectations,
    );
    flow.askedAboutProblem = questions !== undefined;
    return questions;
  }

  private uncheckedCounts(flow: ActiveFlow, ending: FlowEnding): UncheckedCount[] {
    return flow.uncheckedCounts(this.history.slice(flow.startIndex), this.completionOf(flow, ending).outcome);
  }

  private uncheckedRepeats(flow: ActiveFlow, ending: FlowEnding): string[] {
    return flow.uncheckedRepeats(this.history.slice(flow.startIndex), this.completionOf(flow, ending).outcome);
  }

  /** Whether to send a flow back for a check of its outcome. Once per flow: it may have nothing to check. */
  private lacksCheck(flow: ActiveFlow, ending: FlowEnding): boolean {
    if (flow.ending) return false;
    const { outcome } = this.completionOf(flow, ending);
    const steps = this.history.slice(flow.startIndex);
    if (outcome === 'not_tested' || !finalStateOf(steps) || hasCheckOf(outcome, steps)) return false;
    return !flow.endsOnOwnSign(steps) || !flow.verify(steps, outcome, this.options.persona, this.mode);
  }

  private async sendBack(flow: ActiveFlow, ending: FlowEnding, request: string): Promise<ProviderTurn> {
    flow.ending = ending;
    this.options.logger?.debug('flow.sent_back', 'Agent completed a flow without what shows its outcome', {
      flowIndex: flow.index,
    });
    try {
      return await this.answer(ending.toolCall, request);
    } catch (error) {
      // The flow itself is complete, so it is kept before the failure ends the exploration.
      await this.completeFlow(flow, ending);
      throw error;
    }
  }

  /** Verifies and keeps the flow the agent says is complete. */
  private async completeFlow(flow: ActiveFlow, ending: FlowEnding): Promise<void> {
    // From here on the flow ends this way, also when its page or the browser is gone before it is kept.
    flow.ending = ending;
    await this.keepFlow(flow, ending, await toStepResult(this.page, this.redactor));
  }

  /** Adds a flow to the ones found. `saidByAgent` is off for one that Appwalk had to end. */
  private async keepFlow(
    flow: ActiveFlow,
    ending: FlowEnding,
    result: StepResult | undefined,
    saidByAgent = true,
  ): Promise<void> {
    const { logger, persona } = this.options;
    const { toolCall, input } = ending;
    const completion = this.completionOf(flow, ending);
    const steps = this.history.slice(flow.startIndex);
    const finalState = finalStateOf(steps);
    const verified = saidByAgent && flow.verify(steps, completion.outcome, persona, this.mode);
    const { finalText, title, problem, problemChecks } = completion;
    const problemPicture = problem === undefined ? undefined : await flow.pictures.ofProblem(steps, problemChecks);
    const repeats = flow.uncheckedRepeats(steps, completion.outcome);
    await this.record({ finalText, result, toolCall: { name: toolCall.name, input } }, flow);
    this.flows.push({
      startIndex: flow.startIndex,
      endIndex: this.history.length - 1,
      ...completion,
      verified,
      ...(repeats.length > 0 ? { uncheckedRepeats: repeats } : {}),
      startUrl: flow.startUrl,
      startAddress: flow.startAddress,
      startSnapshot: flow.startSnapshot,
      problemPicture,
      pageFaultPictures: flow.pictures.ofPageFaults,
    });
    this.flow = undefined;
    if (saidByAgent && completion.outcome === 'not_tested' && this.stepsRemaining <= 0) this.endWithScopeLeft(input);
    if (problem) logger?.warn(`Flow ${this.flows.length}: possible problem — ${problem}`);
    logger?.success(`Flow ${this.flows.length} discovered${title ? `: ${title}` : ''}`);
    logger?.debug('flow.completed', 'Agent completed a flow', {
      flowIndex: flow.index,
      verified,
      actions: steps.length,
      startUrl: flow.startUrl,
      finalUrl: finalState?.url,
    });
  }

  /** Carries out one tool call, records it as a step of the flow and charges it to the action budget. Throws a
   * `FlowInterruption` when no other action can follow it. */
  private async act(flow: ActiveFlow, toolCall: ToolCall): Promise<ActionOutcome> {
    const { logger, maxSteps, recorder, getBlockedRequests } = this.options;
    // Any other tool call spends action budget, so it bounds the run itself and ends a streak of invalid endings.
    this.invalidFlowCompletes = 0;
    this.askedForRest = false;
    if (!belongsToCheck({ type: 'tool_call', toolCall })) {
      this.ending = false;
      this.brokenOff = undefined;
    }
    const action = `Action ${String(this.actionCount + 1).padStart(String(maxSteps).length, ' ')}/${maxSteps}`;
    const context = { flowIndex: flow.index, stepIndex: this.actionCount, tool: toolCall.name };
    logger?.verbose(`${action}: ${actionDescription(toolCall.name, toolCall.input)}`);
    logger?.debug('agent.tool_call_requested', 'Agent requested a tool call', { ...context, input: toolCall.input });

    const blockedBefore = getBlockedRequests?.().length ?? 0;
    const before = markRecords(recorder);
    const refusal = this.refusalOf(toolCall);
    // The full requested count is charged. A burst may stop part-way through after an individual
    // repetition fails, so this is the conservative budget contract.
    const cost = refusal === undefined ? actionBudgetCost(toolCall) : 1;
    let result: StepResult | undefined;
    let error: string | undefined;
    const startedAt = Date.now();
    try {
      if (refusal !== undefined) throw new Error(refusal);
      const ran = await this.runTool(toolCall);
      result = ran.result;
      if (ran.activePage) {
        this.page = ran.activePage;
        await this.options.onActivePageChange?.(ran.activePage);
      }
      logger?.debug('agent.tool_call_completed', 'Browser action completed', { ...context, url: result.url });
    } catch (failure) {
      error = (failure as Error).message;
      logger?.actionFailure(`${action} failed: ${actionLabel(toolCall.name)} — ${actionFailureReason(error)}`);
      logger?.debug('agent.tool_call_failed', 'Browser action failed', { ...context, error });
    }
    const durationMs = Date.now() - startedAt;
    if (toolCall.name === 'burst' && !error) flow.burstFinished(before, this.history.slice(flow.startIndex));

    const blocked = getBlockedRequests?.().slice(blockedBefore) ?? [];
    this.blockedTold = blockedBefore + blocked.length;
    const safetyBlocked = blocked.length;
    if (safetyBlocked > 0) {
      const requests = `${safetyBlocked} request${safetyBlocked === 1 ? '' : 's'}`;
      logger?.verbose(`${action} limited by safety policy: ${requests} blocked`);
      logger?.debug('safety.action_blocked', 'The action triggered one or more safety blocks', {
        ...context,
        blockedRequests: safetyBlocked,
      });
    }

    const step: LoopStep = {
      toolCall: { name: toolCall.name, input: toolCall.input },
      result,
      error,
      durationMs,
      safetyBlocked: safetyBlocked || undefined,
      notSent: safetyBlocked > 0 ? distinctRequests(blocked) : undefined,
    };
    if (result?.expectation) {
      this.expectationObservations.push(result.expectation);
    }
    await this.record(step, flow);
    if (this.stepsRemaining > 0) this.actionCount += cost;
    else flow.checkStepsBeyondBudget += 1;
    if (result && showsBrokenPage(result)) throw new FlowInterruption(result);
    if (error !== undefined && isBrowserGone(this.page)) throw new FlowInterruption();
    const steps = this.history.slice(flow.startIndex);
    if (result) await flow.pictures.stepDone(steps, flow.pageFaults(steps));
    if (result) this.observeAddress(flow, step, steps, before, blocked);
    const notes = [...notesOn(flow, steps, blocked, before), ...this.leftOutNotes(), ...this.sharedAddressNotes()];
    // The budget is not a note: a context checkpoint carries the notes over and states the budget itself.
    const observed = result ? pageObservation(result) : `Error:\n${pageContent(error!)}`;
    return {
      step,
      notes,
      resultText: [observed, ...notes, ...(await this.lookNotes()), remainingBudgetLine(this.stepsRemaining)].join(
        '\n',
      ),
    };
  }

  private observeAddress(
    flow: ActiveFlow,
    step: LoopStep,
    steps: readonly LoopStep[],
    before: RecordMarks,
    blocked: readonly BlockedRequest[],
  ): void {
    const known = this.shared.found;
    this.shared.observe({
      toolCall: { id: '', ...step.toolCall! },
      notSent: distinctRequests(blocked.filter(awaitsAnswer)),
      network: flow.networkSince(before),
      before: lastStepResult(steps.slice(0, -1)) ?? { url: flow.startUrl, snapshot: flow.startSnapshot },
      after: step.result!,
    });
    const { found } = this.shared;
    if (found === undefined || known !== undefined) return;
    this.options.logger?.warn(
      `The application seems to send almost everything to one address, which the safety policy stops: ${found}. This run finds little there. Run it on a test copy with --allow-destructive.`,
    );
  }

  /** Why a tool call is not carried out at all, if it is not. */
  private refusalOf(toolCall: ToolCall): string | undefined {
    const { persona } = this.options;
    if (persona?.forbiddenTools?.includes(toolCall.name))
      return `${toolCall.name} is not available to ${persona.name}; use another tool.`;
    const cost = actionBudgetCost(toolCall);
    if (toolCall.name === 'burst' && cost > this.stepsRemaining)
      return `burst: count ${cost} exceeds the remaining action budget of ${this.stepsRemaining}.`;
    // The model only repeats what it was shown. In the browser the placeholder would open or look for something else.
    if (toolCall.name !== FLOW_COMPLETE.name && containsRedactedValue(JSON.stringify(toolCall.input)))
      return `${REDACTED_VALUE} stands for a value that is kept from you, so it matches nothing on the page and opens no address. Name the element another way, such as by its text, or go there through the page.`;
    return toolCall.name === 'verifyExpectation'
      ? unknownExpectation(toolCall.input, this.options.expectations)
      : undefined;
  }

  private async runTool(toolCall: ToolCall): Promise<{ result: StepResult; activePage?: Page }> {
    // `activePage` (openTab/openInNewTab/switchTab/reopenBrowser only) is the page to go on with. It is kept out of the result,
    // which becomes part of the step's permanent, serialized record: a raw Playwright Page has circular internal
    // references, and walking a live one in Redactor.redact() is slow.
    const { activePage, ...toolResult } = await executeToolCall(this.page, toolCall, this.tabs.tabs, this.toolRuntime);
    const result: StepResult = {
      ...this.withoutSecrets(toolResult),
      ...(toolResult.expectation
        ? { expectation: this.redactor.redact(toolResult.expectation) as StepResult['expectation'] }
        : {}),
      ...(toolResult.usedFrame ? { usedFrame: this.redactor.text(toolResult.usedFrame) } : {}),
      ...(toolResult.dialogs ? { dialogs: this.redactor.redact(toolResult.dialogs) as StepResult['dialogs'] } : {}),
    };
    return { result, activePage };
  }

  private withoutSecrets(page: StepResult): StepResult {
    return { ...page, url: this.redactor.url(page.url), snapshot: this.redactor.text(page.snapshot) };
  }

  /** The model's reaction to an action, or nothing when the budget is spent and the model could not be asked. */
  private async nextTurn(
    systemPrompt: string,
    flow: ActiveFlow,
    toolCall: ToolCall,
    { step, resultText, notes }: ActionOutcome,
  ): Promise<ProviderTurn | undefined> {
    const { logger, maxSteps, signal, contextCheckpointActions } = this.options;
    const { actionCount } = this;
    const screenshot = await this.screenshot();
    if (this.stepsRemaining <= 0) {
      logger?.debug(
        'agent.finalization_requested',
        'Requesting a flow classification after the final allowed browser action',
        { flowIndex: flow.index, actionCount, maxSteps },
      );
      try {
        return await this.answer(toolCall, resultText, screenshot);
      } catch (error) {
        if (signal?.aborted) throw error;
        logger?.debug('agent.finalization_failed', 'Could not classify the final browser state', {
          error: (error as Error).message,
        });
        return undefined;
      }
    }

    const checkpointEvery = contextCheckpointActions ?? DEFAULT_CONTEXT_CHECKPOINT_ACTIONS;
    // A burst spends several units at once, so the count can step over a multiple of `checkpointEvery`; the distance
    // since the last context reset is what matters.
    if (checkpointEvery <= 0 || actionCount - this.lastContextResetAt < checkpointEvery)
      return this.answer(toolCall, resultText, screenshot);

    this.lastContextResetAt = actionCount;
    const current = step.result ?? (await toStepResult(this.page, this.redactor));
    const input = checkpointInput(this.history, flow.startIndex, current, this.flows, this.stepsRemaining, notes);
    const turn = await this.startContext(systemPrompt, input, screenshot);
    logger?.debug('agent.context_checkpoint', 'Agent context checkpoint created', {
      actionCount,
      remainingSteps: this.stepsRemaining,
    });
    return turn;
  }

  private logIncomplete(flow: ActiveFlow): void {
    const { logger, maxSteps } = this.options;
    const actions = this.actionCount - flow.actionsBefore;
    if (actions === 0) return;
    logger?.verbose(
      `Flow ${flow.index + 1} incomplete: ${actions} action(s) executed before the exploration budget was reached`,
    );
    logger?.debug('flow.incomplete', 'Active flow did not reach a completion signal before budget exhaustion', {
      flowIndex: flow.index,
      actions,
      maxSteps,
    });
  }
}

/** What the model is told about an action besides the page it left. */
function notesOn(
  flow: ActiveFlow,
  steps: readonly LoopStep[],
  blocked: readonly BlockedRequest[],
  before: RecordMarks,
): string[] {
  const notes: string[] = [];
  const { result } = steps.at(-1)!;
  if (result?.expectation) {
    const { expectationIndex, status, detail } = result.expectation;
    // Its number is how the agent names it when it reports the problem that the check shows.
    const number = status === 'violated' ? ` This is check ${checksOf(steps).length} of this flow.` : '';
    notes.push(`Expectation ${expectationIndex}: ${status}.${number}\n${pageContent(detail)}`);
  }
  if (blocked.length > 0) {
    notes.push(
      `The safety policy did not send what this action would have sent to the application:\n${pageContent(distinctRequests(blocked).join('\n'))}\nIf the action was meant to save or submit something, do not repeat it: choose a different safe path or leave the flow incomplete. If the page went on as it should, go on too, since a page also sends data nothing depends on, such as statistics.`,
    );
  }
  if (!result) return notes;
  const calls = pageRequestsNote(flow.networkSince(before));
  if (calls) notes.push(calls);
  const repeats = repeatedWritesNote(
    steps.at(-1)!.toolCall?.name === 'burst' ? flow.uncheckedRepeats(steps, 'as_expected') : [],
  );
  if (repeats) notes.push(repeats);
  flow.actionFinished(result, before);
  return notes;
}
