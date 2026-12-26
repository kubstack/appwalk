import type { Page } from 'playwright';
import { type BrowserLifecycle, type BrowserRestartHooks } from '../browser/actions.js';
import { captureScreenshot, toStepResult } from '../browser/snapshot.js';
import type { EvidenceRecorder, NetworkEntry } from '../evidence/recorder.js';
import type { LlmProvider } from '../providers/provider.js';
import type { ExpectationObservation, StepResult } from '../types.js';
import { logError, type Logger } from '../logging/logger.js';
import type { Persona } from './personas.js';
import { executeToolCall, TOOL_DEFINITIONS } from './tools.js';
import { validateToolInput } from './validation.js';
import type { TabRegistryHandle, ToolRuntime } from './tools.js';
import type { VerificationMode } from './verification.js';
import { FinalPageMarks, performedAnyAction, performedCoreAction, verifyFlow } from './verification.js';
import { defaultRedactor, type Redactor } from '../security/redaction.js';
import type { SafetyRequestOptions } from '../safety/guard.js';
import type { UploadInputPolicy } from '../security/upload-inputs.js';
import { pageContent } from './page-content.js';
import { CreatedNumbers } from './created-numbers.js';
import { pageRequestsNote } from './page-requests.js';
import { flowOrigins, isSuccessfulStateChange } from './state-change.js';
import { actionLabel } from './action-labels.js';
import { buildSystemPrompt } from './system-prompt.js';
import type { FlowResult, LoopResult, LoopStep } from './loop-types.js';
import {
  actionBudgetCost,
  actionDescription,
  actionFailureReason,
  remainingBudgetLine,
  aggregateExpectationResults,
  checkpointInput,
  pageObservation,
  DEFAULT_CONTEXT_CHECKPOINT_ACTIONS,
  lastStepResult,
  MAX_EMPTY_FLOW_ENDINGS,
  MAX_INVALID_FLOW_COMPLETES,
  nextFlowInput,
} from './loop-helpers.js';

export { buildSystemPrompt } from './system-prompt.js';
export type { ExpectationResult, FlowResult, LoopResult, LoopStep, LoopStopReason } from './loop-types.js';

/** Everything `runAgentLoop` takes besides the page and the provider. */
export interface AgentLoopOptions {
  maxSteps: number;
  onStep?: (step: LoopStep, index: number, flowIndex: number) => void;
  /** Optional — when given, the completion heuristic also checks for a 2xx on a recent state-changing request, not just the URL. */
  recorder?: EvidenceRecorder;
  /** Also capture a screenshot after every step, for providers that support vision. */
  captureScreenshots?: boolean;
  /** Which verification mode to apply to every flow in this session. Ignored if `persona` is given (the persona's own mode wins). Defaults to `completion`. */
  verificationMode?: VerificationMode;
  /** Overrides the default exploration goal with a specific persona's — also determines the verification mode unless overridden by `verificationMode` directly. */
  persona?: Persona;
  /** Optional natural-language exploration objective. It guides navigation but is not a hard route boundary. */
  scope?: string;
  /** User-defined acceptance criteria to check within the scope. */
  expectations?: string[];
  /** Rebuild the provider context after this many tool actions. Set to 0 to disable. */
  contextCheckpointActions?: number;
  /** Returns the number of safety-blocked requests observed by the active browser session. */
  getSafetyBlockCount?: () => number;
  /** Opens the page the next flow starts on: a fresh, prepared, not yet navigated page whose browser state is the
   * run's baseline, with the previous flow's context closed. The loop navigates it to the starting URL. The CLI
   * always supplies one (`createFlowStarter`); without it the previous flow's page and state are carried over. */
  startFlowPage?: (previousPage: Page) => Promise<Page>;
  /** Called whenever a tool switches the active page (a new tab, a reopened browser) — the
   * caller re-applies whatever is page-scoped and doesn't follow a page switch on its own, such as the evidence
   * recorder's listeners. (The safety guard is context-wide and needs nothing here: it covers every page of its
   * context, a context created later gets it from the lifecycle.) */
  onActivePageChange?: (page: Page) => Promise<void>;
  /** Called immediately before and after `reopenBrowser` replaces the browser context. */
  browserRestartHooks?: BrowserRestartHooks;
  /** Owns creation and preparation of every replacement context/page in this run. */
  browserLifecycle?: BrowserLifecycle;
  /** Kept pointed at whichever tab registry is current for the flow in progress, so a popup
   * listener attached outside this function (see attachPopupDetection) can register a tab the
   * target app opens on its own, making it reachable via switchTab like an agent-opened tab. */
  tabRegistryHandle?: TabRegistryHandle;
  /** Shared policy for browser state retained in agent history or sent to a provider. */
  redactor?: Redactor;
  /** Cancels the active provider request and any rate-limit backoff. */
  signal?: AbortSignal;
  /** The same request safety policy used by the browser guard, including direct apiRequest calls. */
  safety?: SafetyRequestOptions;
  /** The files the agent may upload. They are listed in its instructions and checked on every `uploadFile`. */
  uploadInputs?: UploadInputPolicy;
  logger?: Logger;
}

/**
 * What an exploration has produced so far. It is held by the failure boundary (`runAgentLoop`) rather than by
 * the loop itself, so a failure anywhere inside can still report it. The arrays are filled in place by
 * `exploreFlows`; `page` is the page currently being driven.
 */
interface ExplorationState {
  history: LoopStep[];
  flows: FlowResult[];
  expectationObservations: Array<ExpectationObservation & { flowIndex: number; historyIndex: number }>;
  page: Page;
}

/**
 * Explores the application flow after flow, and always returns what it found. The provider, the browser and
 * the page can all fail partway through, and by then flows may already be complete and worth verifying; a
 * failure therefore ends the exploration (`stopReason: 'error'`) instead of discarding them. A cancellation
 * is the user's decision, not a failure: it ends the exploration the same way (`stopReason: 'cancelled'`), so
 * what was already found is reported rather than lost.
 */
export async function runAgentLoop(page: Page, provider: LlmProvider, options: AgentLoopOptions): Promise<LoopResult> {
  const state: ExplorationState = { history: [], flows: [], expectationObservations: [], page };
  try {
    return await exploreFlows(provider, options, state);
  } catch (error) {
    const redactor = options.redactor ?? defaultRedactor;
    if (options.signal?.aborted) {
      options.logger?.debug('exploration.cancelled', 'Exploration was cancelled', {
        completedFlows: state.flows.length,
      });
      return {
        history: state.history,
        flows: state.flows,
        exhausted: false,
        stopReason: 'cancelled',
        expectationResults: aggregateExpectationResults(options.expectations ?? [], state.expectationObservations),
        finalPage: state.page,
      };
    }
    options.logger?.debug('exploration.failed', 'Exploration ended with an error', {
      completedFlows: state.flows.length,
      error: logError(error),
    });
    return {
      history: state.history,
      flows: state.flows,
      exhausted: false,
      stopReason: 'error',
      error: redactor.text(error instanceof Error ? error.message : String(error)),
      expectationResults: aggregateExpectationResults(options.expectations ?? [], state.expectationObservations),
      finalPage: state.page,
    };
  }
}

async function exploreFlows(
  provider: LlmProvider,
  options: AgentLoopOptions,
  state: ExplorationState,
): Promise<LoopResult> {
  const mode: VerificationMode | VerificationMode[] =
    options.persona?.verificationMode ?? options.verificationMode ?? 'completion';
  const { history, flows, expectationObservations } = state;
  let page = state.page;
  const initialUrl = page.url();
  const redactor = options.redactor ?? defaultRedactor;

  const initialSnapshot = await toStepResult(page, redactor);
  const initialScreenshot = options.captureScreenshots
    ? await captureScreenshot(page, { maskInputs: true })
    : undefined;
  // Read once: the directory is user-owned input, not something the run changes, and every checkpoint
  // reuses this prompt.
  const uploadListing = options.uploadInputs?.list();
  const toolRuntime: ToolRuntime = {
    safety: options.safety,
    browserRestartHooks: options.browserRestartHooks,
    browserLifecycle: options.browserLifecycle,
    uploadInputs: options.uploadInputs,
  };
  // What the persona may use; the model is offered nothing else, and a call to a forbidden tool is refused below.
  const forbiddenTools = options.persona?.forbiddenTools ?? [];
  const offeredTools = TOOL_DEFINITIONS.filter((tool) => !forbiddenTools.includes(tool.name));
  const systemPrompt = () =>
    buildSystemPrompt(
      options.maxSteps,
      Boolean(options.captureScreenshots),
      options.persona,
      options.scope,
      options.expectations,
      uploadListing,
    );

  let turn = await provider.start({
    systemPrompt: systemPrompt(),
    tools: offeredTools,
    initialInput: `Current page:\n${pageObservation(initialSnapshot)}`,
    screenshot: initialScreenshot,
    signal: options.signal,
  });
  options.logger?.debug('agent.turn_started', 'Agent context started', { flowIndex: 0, actionCount: 0 });

  let flowIndex = 0;
  let flowStartIndex = 0;
  let flowNetworkStart = options.recorder?.network.length ?? 0;
  let flowRuntimeErrorStart = options.recorder?.runtimeErrors.length ?? 0;
  // Network activity from this flow's `burst` step(s) specifically — see `looksLikeStability`'s
  // comment in verification.ts for why `stability` mode needs this narrower scope instead of the
  // whole flow's network.
  let flowBurstNetwork: NetworkEntry[] | undefined;
  let flowStartUrl = initialSnapshot.url;
  let flowStartSnapshot = initialSnapshot.snapshot;
  let flowCreatedNumbers = new CreatedNumbers(flowStartSnapshot);
  let flowFinalPage = new FinalPageMarks(flowStartUrl, flowNetworkStart, flowRuntimeErrorStart);
  // Reset at the start of every flow (below) so tab ids stay predictable ("tab-0" is always the flow's
  // starting page) and a flow never sees a tab left open by a previous, independent flow. Kept behind
  // a stable handle (not a plain local) so attachPopupDetection, wired up before this function was
  // even called, can register a self-opened popup into whichever registry is current right now.
  const tabRegistryHandle: TabRegistryHandle = options.tabRegistryHandle ?? { tabs: new Map() };
  tabRegistryHandle.tabs = new Map([['tab-0', page]]);
  let actionCount = 0;
  let flowActionStartCount = 0;
  let emptyFlowEndings = 0;
  let invalidFlowCompletes = 0;
  // Action count when the provider conversation was last started fresh: at the start, at a checkpoint, at a new flow.
  let lastContextResetAt = 0;
  // The step is handed on as evidence, which is stored as it stands. A response whose JSON body is still being read
  // would be stored without it, so the bodies are awaited first (each read has its own time limit).
  const reportStep = async (step: LoopStep): Promise<void> => {
    if (!options.onStep) return;
    await options.recorder?.waitForPendingBodies();
    options.onStep(step, history.length - 1, flowIndex);
  };
  options.logger?.phase(`Exploring flow ${flowIndex + 1}`);

  while (true) {
    const isFlowCompleteTool = turn.type === 'tool_call' && turn.toolCall.name === 'flowComplete';

    if (turn.type === 'text') {
      // An empty turn.text (e.g. the model's final reply when the budget ran out mid-turn) must
      // stay undefined, not '' — evidence.jsonl itself requires finalText to be non-empty when
      // present, and `flow.title ?? flow.finalText` elsewhere would otherwise resolve to '' instead
      // of falling through, since `??` treats an empty string as present.
      const finalText = turn.text.trim() ? redactor.text(turn.text) : undefined;
      const stopStep: LoopStep = { finalText, result: await toStepResult(page, redactor) };
      history.push(stopStep);
      await reportStep(stopStep);
      options.logger?.warn(
        actionCount >= options.maxSteps
          ? `    Exploration reached the action budget before the next flow was completed; retained ${flows.length} completed flow(s)`
          : flows.length > 0
            ? `    Exploration ended before the next flow was completed; retained ${flows.length} completed flow(s)`
            : '    Exploration stopped before completing a flow',
      );
      options.logger?.debug('exploration.agent_stopped', 'Agent returned text without calling flowComplete', {
        flowIndex,
        actionCount,
        exhausted: actionCount >= options.maxSteps,
      });
      return {
        history,
        flows,
        exhausted: actionCount >= options.maxSteps,
        stopReason: actionCount >= options.maxSteps ? 'budget_exhausted' : 'agent_stopped',
        expectationResults: aggregateExpectationResults(options.expectations ?? [], expectationObservations),
        finalPage: page,
      };
    }

    if (isFlowCompleteTool) {
      const definition = TOOL_DEFINITIONS.find((tool) => tool.name === 'flowComplete')!;
      let completionInput: Record<string, unknown>;
      try {
        completionInput = validateToolInput(definition, turn.toolCall.input);
      } catch (error) {
        const message = (error as Error).message;
        options.logger?.debug('agent.tool_call_invalid', 'Agent returned invalid flow completion input', {
          error: message,
        });
        invalidFlowCompletes += 1;
        if (invalidFlowCompletes >= MAX_INVALID_FLOW_COMPLETES) {
          options.logger?.warn(`    Exploration stopped: ${invalidFlowCompletes} invalid flowComplete calls in a row`);
          return {
            history,
            flows,
            exhausted: false,
            stopReason: 'no_progress',
            expectationResults: aggregateExpectationResults(options.expectations ?? [], expectationObservations),
            finalPage: page,
          };
        }
        turn = await provider.continue(
          {
            toolCallId: turn.toolCall.id,
            toolName: turn.toolCall.name,
            result: `Error: ${message}`,
          },
          { signal: options.signal },
        );
        continue;
      }
      invalidFlowCompletes = 0;
      // What the agent says about a flow ends up in report titles and generated test names, and goes back to the
      // provider as context for the next flow, so it is redacted here, once, like a plain-text ending is.
      const finalText = redactor.text(completionInput.summary as string);
      const title = typeof completionInput.title === 'string' ? redactor.text(completionInput.title) : undefined;
      const currentState = await toStepResult(page, redactor);

      const step: LoopStep = { finalText, result: currentState };
      if (isFlowCompleteTool && turn.type === 'tool_call') {
        step.toolCall = { name: turn.toolCall.name, input: completionInput };
      }
      history.push(step);
      await reportStep(step);

      const flowHistory = history.slice(flowStartIndex);
      // Verification reads state from the last *real* action, not the ending step's own fresh capture
      // above — the gap between them is a full LLM round-trip of real wall-clock time, long enough for
      // a delayed client-side redirect/effect to complete and silently erase signal (e.g. an inline
      // error message) that was genuinely present right after the action itself.
      const actionHistory = flowHistory.slice(0, -1);
      // A flow in which no action succeeded has no final state and nothing to verify — otherwise `preservation`
      // mode (Blake, Della) would pass it as "nothing changed" when really nothing was done.
      const finalState = performedAnyAction(actionHistory) ? lastStepResult(actionHistory) : undefined;
      const network = options.recorder?.network.slice(flowNetworkStart) ?? [];
      // `coreActionTypes`, when set, gates the same way: rendered content alone can't prove the
      // persona's defining action happened (a failed attempt does not count), since apps render
      // rejection/error states differently.
      const verified =
        finalState !== undefined &&
        performedCoreAction(options.persona?.coreActionTypes, actionHistory) &&
        verifyFlow(mode, {
          flowStartUrl,
          flowStartSnapshot,
          finalUrl: finalState.url,
          finalSnapshot: finalState.snapshot,
          network,
          burstNetwork: flowBurstNetwork,
          snapshots: actionHistory.flatMap((step) => (step.result?.snapshot ? [step.result.snapshot] : [])),
          completedDownloads: actionHistory.filter((step) => !step.error && step.result?.download).length,
          runtimeErrors: options.recorder?.runtimeErrors.slice(flowRuntimeErrorStart) ?? [],
          expectations: actionHistory.flatMap((step) => (step.result?.expectation ? [step.result.expectation] : [])),
          finalPage: flowFinalPage.of(options.recorder?.network ?? [], options.recorder?.runtimeErrors ?? []),
        });

      flows.push({
        startIndex: flowStartIndex,
        endIndex: history.length - 1,
        finalText,
        title,
        verified,
        startUrl: flowStartUrl,
      });
      options.logger?.success(`Flow ${flows.length} discovered${title ? `: ${title}` : ''}`);
      options.logger?.debug('flow.completed', 'Agent completed a flow', {
        flowIndex,
        verified,
        actions: actionHistory.length,
        startUrl: flowStartUrl,
        finalUrl: finalState?.url,
      });

      if (actionCount === flowActionStartCount) {
        emptyFlowEndings += 1;
        if (emptyFlowEndings >= MAX_EMPTY_FLOW_ENDINGS) {
          return {
            history,
            flows,
            exhausted: false,
            stopReason: 'no_progress',
            expectationResults: aggregateExpectationResults(options.expectations ?? [], expectationObservations),
            finalPage: page,
          };
        }
      } else {
        emptyFlowEndings = 0;
      }

      const stepsRemaining = options.maxSteps - actionCount;

      // Leftover budget after a flow ending must not just go unused. A new provider context and a new
      // browser context keep the next flow independent from the completed one: every flow starts from the
      // same baseline, not from what the previous one left behind. Without a starter (a caller that does
      // not own the browser lifecycle) the same page is reused as before.
      if (stepsRemaining > 0) {
        if (options.startFlowPage) {
          page = await options.startFlowPage(page);
          state.page = page;
        }
        await page.goto(initialUrl);
        const restartSnapshot = await toStepResult(page, redactor);
        const restartScreenshot = options.captureScreenshots
          ? await captureScreenshot(page, { maskInputs: true })
          : undefined;

        flowIndex += 1;
        flowStartIndex = history.length;
        flowNetworkStart = options.recorder?.network.length ?? 0;
        flowRuntimeErrorStart = options.recorder?.runtimeErrors.length ?? 0;
        flowBurstNetwork = undefined;
        flowStartUrl = restartSnapshot.url;
        flowStartSnapshot = restartSnapshot.snapshot;
        flowCreatedNumbers = new CreatedNumbers(flowStartSnapshot);
        flowFinalPage = new FinalPageMarks(flowStartUrl, flowNetworkStart, flowRuntimeErrorStart);
        tabRegistryHandle.tabs = new Map([['tab-0', page]]);
        flowActionStartCount = actionCount;
        lastContextResetAt = actionCount;

        turn = await provider.start({
          systemPrompt: systemPrompt(),
          tools: offeredTools,
          initialInput: nextFlowInput(flows, restartSnapshot, stepsRemaining),
          screenshot: restartScreenshot,
          signal: options.signal,
        });
        options.logger?.phase(`Exploring flow ${flowIndex + 1}`);
        options.logger?.debug('agent.turn_started', 'New agent context started for the next flow', {
          flowIndex,
          remainingSteps: stepsRemaining,
        });
        continue;
      }

      return {
        history,
        flows,
        exhausted: false,
        stopReason: 'completed',
        expectationResults: aggregateExpectationResults(options.expectations ?? [], expectationObservations),
        finalPage: page,
      };
    }

    // A final provider turn may still classify the last observed browser state as a
    // completed flow, but it must never be allowed to execute another browser action.
    if (actionCount >= options.maxSteps) break;

    const { toolCall } = turn;
    // Any other tool call spends action budget, so it bounds the run itself and ends a streak of invalid endings.
    invalidFlowCompletes = 0;
    let result: StepResult | undefined;
    let error: string | undefined;
    let resultText: string;
    const safetyCountBefore = options.getSafetyBlockCount?.() ?? 0;

    const actionNumber = String(actionCount + 1).padStart(String(options.maxSteps).length, ' ');
    options.logger?.verbose(
      `Action ${actionNumber}/${options.maxSteps}: ${actionDescription(toolCall.name, toolCall.input)}`,
    );
    options.logger?.debug('agent.tool_call_requested', 'Agent requested a tool call', {
      flowIndex,
      stepIndex: actionCount,
      tool: toolCall.name,
      input: toolCall.input,
    });

    const plannedCost = actionBudgetCost(toolCall);
    let consumedCost = 1;
    // What this action caused beyond the page itself. The model sees it appended to the tool result; a context
    // checkpoint replaces that result, so it carries the notes over.
    const notes: string[] = [];
    const networkBeforeStep = options.recorder?.network.length ?? 0;
    const runtimeErrorsBeforeStep = options.recorder?.runtimeErrors.length ?? 0;
    try {
      if (forbiddenTools.includes(toolCall.name)) {
        throw new Error(
          `${toolCall.name} is not available to ${options.persona?.name ?? 'this persona'}; use another tool.`,
        );
      }
      if (toolCall.name === 'burst' && plannedCost > options.maxSteps - actionCount) {
        throw new Error(
          `burst: count ${plannedCost} exceeds the remaining action budget of ${options.maxSteps - actionCount}.`,
        );
      }
      // Reserve the full requested count. A burst may stop part-way through after an individual
      // repetition fails, so charging the requested count is the conservative budget contract.
      consumedCost = plannedCost;
      const toolResult = await executeToolCall(page, toolCall, tabRegistryHandle.tabs, toolRuntime);
      // Deliberately excludes `activePage` (openTab/openInNewTab/switchTab/reopenBrowser only) —
      // a raw Playwright Page has circular internal references, and both this step's history
      // entry and the persisted evidence log run through Redactor.redact(). It would stop a cycle at a
      // placeholder rather than overflow the stack, but a live page has no place in a serialized record, and walking
      // one is slow. `activePage` is
      // consumed once, right below, purely to retarget `page` — it must never ride along into
      // `result`, which becomes part of this step's permanent, serialized record.
      const { activePage, ...toolResultWithoutPage } = toolResult;
      result = {
        ...toolResultWithoutPage,
        url: redactor.url(toolResult.url),
        snapshot: redactor.text(toolResult.snapshot),
        ...(toolResult.expectation
          ? { expectation: redactor.redact(toolResult.expectation) as StepResult['expectation'] }
          : {}),
      };
      resultText = pageObservation(result);
      if (result.expectation) {
        notes.push(
          `Expectation ${result.expectation.expectationIndex}: ${result.expectation.status} — ${result.expectation.detail}`,
        );
      }
      if (activePage) {
        page = activePage;
        state.page = page;
        await options.onActivePageChange?.(page);
      }
      options.logger?.debug('agent.tool_call_completed', 'Browser action completed', {
        flowIndex,
        stepIndex: actionCount,
        tool: toolCall.name,
        url: result.url,
      });
    } catch (err) {
      error = (err as Error).message;
      resultText = `Error:\n${pageContent(error)}`;
      options.logger?.actionFailure(
        `Action ${actionNumber}/${options.maxSteps} failed: ${actionLabel(toolCall.name)} — ${actionFailureReason(error)}`,
      );
      options.logger?.debug('agent.tool_call_failed', 'Browser action failed', {
        flowIndex,
        stepIndex: actionCount,
        tool: toolCall.name,
        error,
      });
    }

    // A failed burst pressed nothing, so its traffic says nothing about duplicate effects.
    if (toolCall.name === 'burst' && !error) {
      flowBurstNetwork = (flowBurstNetwork ?? []).concat(options.recorder?.network.slice(networkBeforeStep) ?? []);
    }

    const safetyBlocked = Math.max(0, (options.getSafetyBlockCount?.() ?? safetyCountBefore) - safetyCountBefore);
    if (safetyBlocked > 0) {
      notes.push(
        `Safety policy blocked ${safetyBlocked} network request${safetyBlocked === 1 ? '' : 's'} during this action. The request was not sent; do not repeat the same action. Choose a different safe path or leave the flow incomplete.`,
      );
      options.logger?.verbose(
        `Action ${actionNumber}/${options.maxSteps} limited by safety policy: ${safetyBlocked} request${safetyBlocked === 1 ? '' : 's'} blocked`,
      );
      options.logger?.debug('safety.action_blocked', 'The action triggered one or more safety blocks', {
        flowIndex,
        stepIndex: actionCount,
        tool: toolCall.name,
        blockedRequests: safetyBlocked,
      });
    }

    if (result) {
      flowFinalPage.actionFinished(result.url, networkBeforeStep, runtimeErrorsBeforeStep);
      const calls = pageRequestsNote(options.recorder?.network.slice(networkBeforeStep) ?? []);
      if (calls) notes.push(calls);
      const origins = flowOrigins(flowStartUrl, result.url);
      const wrote = (options.recorder?.network.slice(networkBeforeStep) ?? []).some((entry) =>
        isSuccessfulStateChange(entry, origins),
      );
      const input = toolCall.input as { locator?: unknown; url?: unknown };
      const target = [input.locator, input.url].filter((value) => typeof value === 'string').join(' ');
      const named = flowCreatedNumbers.namedIn(target);
      if (named.length > 0) {
        notes.push(
          `This target names ${named.join(', ')}, which first appeared after this flow's own change, so it most likely identifies the record this flow created. That record gets another number on the next run, where this target would find an old one: reach it by its place in its list (nth=0 or nth=-1) or by text without the number.`,
        );
      }
      flowCreatedNumbers.observe(result.snapshot, wrote);
    }
    resultText += notes.map((note) => `\n${note}`).join('');
    // Not a note: a context checkpoint carries the notes over and states the budget itself.
    resultText += `\n${remainingBudgetLine(options.maxSteps - actionCount - consumedCost)}`;

    const step: LoopStep = {
      toolCall: { name: toolCall.name, input: toolCall.input },
      result,
      error,
      safetyBlocked: safetyBlocked || undefined,
    };
    history.push(step);
    if (result?.expectation) {
      expectationObservations.push({ ...result.expectation, flowIndex, historyIndex: history.length - 1 });
    }
    await reportStep(step);

    actionCount += consumedCost;
    const screenshot = options.captureScreenshots ? await captureScreenshot(page, { maskInputs: true }) : undefined;
    if (actionCount >= options.maxSteps) {
      options.logger?.debug(
        'agent.finalization_requested',
        'Requesting a flow classification after the final allowed browser action',
        {
          flowIndex,
          actionCount,
          maxSteps: options.maxSteps,
        },
      );
      try {
        turn = await provider.continue(
          {
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            result: resultText,
            screenshot,
          },
          { signal: options.signal },
        );
      } catch (err) {
        if (options.signal?.aborted) throw err;
        options.logger?.debug('agent.finalization_failed', 'Could not classify the final browser state', {
          error: (err as Error).message,
        });
        break;
      }
      continue;
    }

    const checkpointEvery = options.contextCheckpointActions ?? DEFAULT_CONTEXT_CHECKPOINT_ACTIONS;
    // A burst spends several units at once, so the count can step over a multiple of `checkpointEvery`; the distance
    // since the last context reset is what matters.
    if (checkpointEvery > 0 && actionCount - lastContextResetAt >= checkpointEvery) {
      lastContextResetAt = actionCount;
      const currentSnapshot = result ?? (await toStepResult(page, redactor));
      turn = await provider.start({
        systemPrompt: systemPrompt(),
        tools: offeredTools,
        initialInput: checkpointInput(
          history,
          flowStartIndex,
          currentSnapshot,
          flows,
          options.maxSteps - actionCount,
          notes,
        ),
        screenshot,
        signal: options.signal,
      });
      options.logger?.debug('agent.context_checkpoint', 'Agent context checkpoint created', {
        actionCount,
        remainingSteps: options.maxSteps - actionCount,
      });
    } else {
      turn = await provider.continue(
        {
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          result: resultText,
          screenshot,
        },
        { signal: options.signal },
      );
    }
  }

  if (actionCount > flowActionStartCount) {
    const actionsInActiveFlow = actionCount - flowActionStartCount;
    options.logger?.verbose(
      `Flow ${flowIndex + 1} incomplete: ${actionsInActiveFlow} action(s) executed before the exploration budget was reached`,
    );
    options.logger?.debug('flow.incomplete', 'Active flow did not reach a completion signal before budget exhaustion', {
      flowIndex,
      actions: actionsInActiveFlow,
      maxSteps: options.maxSteps,
    });
  }

  return {
    history,
    flows,
    exhausted: true,
    stopReason: 'budget_exhausted',
    expectationResults: aggregateExpectationResults(options.expectations ?? [], expectationObservations),
    finalPage: page,
  };
}
