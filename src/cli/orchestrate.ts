import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type BrowserContext, type Page } from 'playwright';
import { runAgentLoop, type LoopResult } from '../agent/loop.js';
import { accountsOf, DEFAULT_ACCOUNT } from '../accounts.js';
import { createOriginPolicy } from '../safety/origin-policy.js';
import { PERSONAS } from '../agent/personas.js';
import { flowOrigins } from '../agent/state-change.js';
import { PROVIDER_API_KEY_ENV, providerApiKey, type ProviderName, type RunConfig } from '../config.js';
import type { TabRegistryHandle } from '../agent/tools.js';
import { login } from '../browser/login.js';
import { dismissKnownConsentBanner } from '../browser/consent.js';
import { EvidenceLog, readEvidenceLog, type EvidenceEntry, type EvidenceReadIssue } from '../evidence/log.js';
import { EvidenceRecorder, type RuntimeErrorEntry } from '../evidence/recorder.js';
import { extractResponseFixtures } from '../response/variants.js';
import type { SafetyConfig } from '../safety/guard.js';
import { installDestructiveActionGuard } from '../safety/guard.js';
import { createUploadInputPolicy } from '../security/upload-inputs.js';
import { toPersistedEntry } from './persisted-entry.js';
import { resolveAuthMethod } from '../auth-method.js';
import { logError } from '../logging/logger.js';
import { Redactor } from '../security/redaction.js';
import { storageStateSecrets } from '../security/storage-state-secrets.js';
import type { ReportFlow, ReportResponseVariantAudit, ReportRuntimeError, ReportSafety } from '../report/contract.js';
import { expectedObservations, extractActions, type ReplayableStep } from '../verify/replay.js';
import type { CliArgs } from './args.js';
import { appLogger, setAppLogger } from './logger-state.js';
import { runWithConcurrencyLimit } from './concurrency.js';
import { createProvider } from './provider-factory.js';
import { executeReplay } from './replay-execution.js';
import { runResponseVariants } from './response-variant-runner.js';
import { codegenStartUrl, fixtureBaseId, type ConfirmedFlow, type FlowFinding, type SafetyEvent } from './run-types.js';
import {
  BrowserTracker,
  closeBrowserWithTimeout,
  closeTrackedContexts,
  createBrowserLifecycle,
  createFlowStarter,
} from './browser-lifecycle.js';
import {
  attachCrashDetection,
  attachPopupDetection,
  attachWebSocketCapture,
  createTraceSession,
} from './browser-observability.js';
import {
  emptySafety,
  runOutcome,
  summarizeSafety,
  classifyReplayFailure,
  summarizeRuntimeErrors,
  blockedRequestCount,
  hasMinimumChallengeEvidence,
  selectFlowsForReplay,
} from './run-summaries.js';

export { deviceContextOptions } from './browser-lifecycle.js';
export {
  attachCrashDetection,
  attachPopupDetection,
  attachWebSocketCapture,
  createTraceSession,
  startTracing,
  stopTracing,
} from './browser-observability.js';
export { runOutcome, summarizeSafety, hasMinimumChallengeEvidence, blockedRequestCount } from './run-summaries.js';
export { writeDiscoveryArtifacts } from './discovery-manifest-writer.js';

export interface ExplorationRun {
  runId: string;
  runName: string;
  args: CliArgs;
  evidencePath: string;
  allEntries: EvidenceEntry[];
  discovery?: LoopResult;
  confirmedFlows: ConfirmedFlow[];
  replayConfirmedIds: number[];
  findings: FlowFinding[];
  responseVariantAudits: ReportResponseVariantAudit[];
  safety: ReportSafety;
  runtimeErrors: ReportRuntimeError[];
  replayFailures: Record<number, NonNullable<ReportFlow['replayFailure']>>;
  error?: string;
  /** The user cancelled the execution while this run was in progress or before it started, so its work is partial. */
  cancelled?: true;
}

export interface ExplorationBatch {
  executionId: string;
  args: CliArgs;
  evidencePath: string;
  runs: ExplorationRun[];
  allEntries: EvidenceEntry[];
  confirmedFlows: ConfirmedFlow[];
  evidenceIssues: EvidenceReadIssue[];
  /** The signal that cancelled the execution, once the user did; set by the caller that handles signals. */
  cancelledBy?: 'SIGINT' | 'SIGTERM';
  redactor: Redactor;
}

function loadSafetyConfig(path: string | undefined): SafetyConfig | undefined {
  if (!path) return undefined;
  return JSON.parse(readFileSync(path, 'utf-8')) as SafetyConfig;
}

async function navigateOrLogin(
  page: Page,
  args: CliArgs,
  hasPreloadedState = false,
  startUrl = args.url,
  logger = appLogger,
) {
  const method = hasPreloadedState
    ? 'storageState'
    : resolveAuthMethod({ storageState: args.storageStatePath, email: args.email, password: args.password });
  if (method === 'storageState') {
    logger.debug('browser.navigation_started', 'Navigating with preloaded storage state', { startUrl });
    await page.goto(startUrl);
    await dismissKnownConsentBanner(page);
  } else if (method === 'credentials' && args.email && args.password) {
    logger.debug('browser.navigation_started', 'Navigating with credential login', { startUrl });
    await login(page, startUrl, args.email, args.password, logger);
  } else {
    logger.debug('browser.navigation_started', 'Navigating as an anonymous session', { startUrl });
    await page.goto(startUrl);
    await dismissKnownConsentBanner(page);
  }
}

export function redactorForArgs(args: CliArgs): Redactor {
  // Before the provider is resolved (arguments only) any provider's key may be the one in use.
  const providerKeys = args.provider
    ? [providerApiKey(args.provider)]
    : (Object.keys(PROVIDER_API_KEY_ENV) as ProviderName[]).map((provider) => providerApiKey(provider));
  return new Redactor([
    args.email,
    args.password,
    args.storageStatePath,
    args.safetyConfigPath,
    ...providerKeys,
    // The named accounts too: this redactor is shared (the execution's evidence log, the app logger) by runs
    // that sign in as different accounts, so it must know every one of their secrets.
    ...Object.values(args.accounts).flatMap((account) => [account.email, account.password, account.storageState]),
  ]);
}

async function exploreAndVerify(
  args: CliArgs,
  redactor: Redactor,
  evidenceLog: EvidenceLog,
  runId: string,
  runName: string,
  signal?: AbortSignal,
): Promise<ExplorationRun> {
  // The name was checked against the known personas when the options were resolved (`applyConfig`).
  const persona = args.personaName ? PERSONAS[args.personaName] : undefined;
  const runLogger = appLogger.child({ runId, persona: args.personaName ?? runName });
  const provider = args.provider;
  const model = args.model;
  if (!provider || !model) throw new Error('Provider and model must be configured before starting an exploration run.');
  // Presence was checked once, before the execution started (`main`); here the key is only read.
  const apiKey = providerApiKey(provider);

  const evidencePath = join(args.output, 'evidence.jsonl');
  const safetyConfig = loadSafetyConfig(args.safetyConfigPath);
  const safetyEvents: SafetyEvent[] = [];
  const redirectEvents: SafetyEvent[] = [];
  let safetyPhase: SafetyEvent['phase'] = 'exploration';
  let activeRecorder: EvidenceRecorder | undefined;
  let runtimeServicesReady = false;
  let traceSession: import('./browser-observability.js').TraceSession | undefined;
  // Kept pointed at whichever flow's tab registry is current inside runAgentLoop (rebuilt per
  // flow), so a popup discovered mid-exploration lands in the registry the agent's next switchTab
  // call will actually read, not a stale one from a flow that already ended.
  const tabRegistryHandle: TabRegistryHandle = { tabs: new Map() };
  const guardOptions = {
    originPolicy: createOriginPolicy(args.url, args.allowOrigins),
    allowDestructive: args.allowDestructive,
    config: safetyConfig,
    logger: runLogger,
    onBlocked: (request: { method: string; url: string }) => {
      safetyEvents.push({ phase: safetyPhase, ...request });
      activeRecorder?.markSafetyBlocked(request);
    },
    onRedirectedPastRule: (request: { method: string; url: string }) => {
      redirectEvents.push({ phase: safetyPhase, ...request });
    },
  };

  const uploadInputs = createUploadInputPolicy(args.uploadsDir);

  // Every browser this run launches, whichever lifecycle starts it, so the end of the run can close what is left.
  const browsers = new BrowserTracker();
  const browserLifecycle = createBrowserLifecycle({
    browsers,
    browserEngine: args.browserEngine,
    storageStatePath: args.storageStatePath,
    persona,
    prepareContext: async (context) => {
      if (!runtimeServicesReady) return;
      await installDestructiveActionGuard(context, guardOptions);
    },
    preparePage: async (page) => {
      if (!runtimeServicesReady) return;
      activeRecorder?.reattach(page);
      attachPopupDetection(page, runLogger, tabRegistryHandle);
      attachCrashDetection(page, activeRecorder!);
      attachWebSocketCapture(page, activeRecorder!);
      await traceSession?.switchTo(page);
    },
  });
  const browser = await runLogger.task('Launching browser', () => browserLifecycle.launchBrowser());
  try {
    // All contexts/pages in exploration are created through the lifecycle adapter. That keeps the
    // persona's context settings and page timeout contract identical across the initial page, tabs,
    // cloned contexts, and a browser restart.
    const context = await browserLifecycle.createContext(browser);
    const page = await browserLifecycle.createPage(context);
    attachPopupDetection(page, runLogger, tabRegistryHandle);
    // What is written down (evidence, manifest, generated tests) is `runEntries`, with credentials turned into references
    // and secrets blanked. What actually ran is `rawSteps`, held in memory only, and is what replay reproduces: a step
    // with its secrets taken out can describe what it did but no longer do it.
    const runEntries: EvidenceEntry[] = [];
    const rawSteps: Array<ReplayableStep & { flowIndex: number }> = [];
    const persist = (entry: EvidenceEntry): EvidenceEntry =>
      toPersistedEntry(entry, redactor, { username: args.email, password: args.password });

    await runLogger.task('Navigating to application URL', () =>
      navigateOrLogin(page, args, false, args.url, runLogger),
    );
    // The browser as the run's setup left it (login or a supplied session). Every flow starts from this, in
    // exploration and in replay, so no flow inherits what an earlier one did. Held in memory only: it
    // carries the live session.
    const baselineStorageState = await context.storageState({ indexedDB: true });
    // The session is a secret from here on, whether a login created it or a storage state supplied it.
    redactor.learn(storageStateSecrets(baselineStorageState));
    // Start recording after setup so login and token-refresh traffic never become application
    // fixtures. Also context-scoped, for the same reason.
    const recorder = new EvidenceRecorder(context, runLogger, { redactor });
    activeRecorder = recorder;
    traceSession = args.trace
      ? await createTraceSession(context, join(args.output, `trace-exploration-${runId}.zip`), runLogger)
      : undefined;
    runtimeServicesReady = true;
    await browserLifecycle.prepareContext(context);
    await browserLifecycle.preparePage(page);

    runLogger.phase('Exploring application');
    const discovery = await runAgentLoop(page, createProvider(provider, model, apiKey, redactor, runLogger), {
      maxSteps: args.maxSteps,
      recorder,
      captureScreenshots: args.screenshots,
      persona,
      scope: args.scope,
      expectations: args.expectations,
      logger: runLogger,
      getSafetyBlockCount: () => blockedRequestCount(safetyEvents, 'exploration', guardOptions.originPolicy.allowed),
      tabRegistryHandle,
      redactor,
      safety: guardOptions,
      uploadInputs,
      signal,
      startFlowPage: createFlowStarter({
        lifecycle: browserLifecycle,
        baseline: baselineStorageState,
        logger: runLogger,
      }),
      browserRestartHooks: traceSession,
      browserLifecycle,
      // The lifecycle adapter prepares every new context/page before its first navigation. This
      // callback remains the single active-page handoff for the loop, including same-context tabs.
      onActivePageChange: async (newPage) => {
        await browserLifecycle.prepareContext(newPage.context());
        await browserLifecycle.preparePage(newPage);
      },
      onStep: (step, index, flowIndex) => {
        const { network, console: consoleEntries, runtimeErrors, webSocketFrames } = recorder.drain();
        const entry = {
          index,
          flowIndex,
          runId,
          timestamp: new Date().toISOString(),
          ...step,
          network,
          console: consoleEntries,
          runtimeErrors,
          webSocketFrames,
        } satisfies EvidenceEntry;
        const safeEntry = persist(entry);
        rawSteps.push({
          flowIndex,
          toolCall: step.toolCall,
          error: step.error,
          result: step.result?.expectation
            ? { expectation: { status: step.result.expectation.status, detail: step.result.expectation.detail } }
            : undefined,
        });
        runEntries.push(safeEntry);
        evidenceLog.append(safeEntry);
      },
    });
    runLogger.debug('exploration.finalization_started', 'Finalizing exploration evidence and browser session');
    await recorder.waitForPendingBodies();
    await traceSession?.finish();
    await closeBrowserWithTimeout(discovery.finalPage.context().browser(), runLogger, 'exploration');
    runLogger.debug('exploration.finalization_completed', 'Exploration cleanup completed');
    const explorationBlockedRequests = blockedRequestCount(
      safetyEvents,
      'exploration',
      guardOptions.originPolicy.allowed,
    );
    if (explorationBlockedRequests > 0) {
      runLogger.warn(
        `Safety policy blocked ${explorationBlockedRequests} destructive request${explorationBlockedRequests === 1 ? '' : 's'} during exploration`,
      );
    }
    if (discovery.error) {
      // The flows found before the failure are still verified and turned into tests below.
      runLogger.error(
        `Exploration stopped early by an error after ${discovery.flows.length} flow(s): ${discovery.error}`,
      );
    } else {
      runLogger.info(
        `Exploration completed: ${discovery.flows.length} flow(s) found${discovery.exhausted ? '; action budget reached' : ''}`,
      );
    }
    runLogger.debug('exploration.completed', 'Exploration completed', {
      flowsFound: discovery.flows.length,
      exhausted: discovery.exhausted,
      stopReason: discovery.stopReason,
    });

    const allEntries = runEntries;
    const verifiedFlows = selectFlowsForReplay(discovery.flows, persona, (flowIndex) =>
      rawSteps.filter((step) => step.flowIndex === flowIndex),
    );
    const confirmedFlows: ConfirmedFlow[] = [];
    const replayConfirmedIds: number[] = [];
    const findings: FlowFinding[] = [];
    const responseVariantAudits: ReportResponseVariantAudit[] = [];
    const replayFailures: Record<number, NonNullable<ReportFlow['replayFailure']>> = {};
    const runtimeErrorEntries: Array<{
      error: RuntimeErrorEntry;
      phase: 'exploration' | 'replay';
      flowIndex?: number;
    }> = recorder.runtimeErrors.map((error) => ({ error, phase: 'exploration' }));
    let runError: string | undefined = discovery.error;

    // Set when the cancellation cut the run short: during exploration, or by stopping the replay before every
    // discovered flow was verified.
    let cancelled = discovery.stopReason === 'cancelled';

    if (cancelled) {
      runLogger.warn(
        `Cancelled: ${discovery.flows.length} discovered flow(s) were not verified by replay, so none become tests`,
      );
    } else if (verifiedFlows.length > 0) {
      runLogger.phase(
        `Verifying ${verifiedFlows.length} of ${discovery.flows.length} discovered flow(s) by replay in a clean session`,
      );
      if (args.trace) mkdirSync(join(args.output, 'traces'), { recursive: true });
      let replayBrowser: Browser | undefined;
      const replayContexts = new Set<BrowserContext>();
      try {
        replayBrowser = await browserLifecycle.launchBrowser();
        try {
          for (const { flow, index } of verifiedFlows) {
            if (signal?.aborted) {
              cancelled = true;
              runLogger.warn('Cancelled: the remaining discovered flows were not verified by replay');
              break;
            }
            safetyPhase = 'replay';
            const flowLogger = runLogger.child({ flowIndex: index + 1 });
            const flowEntries = allEntries.filter((entry) => entry.flowIndex === index);
            const flowSteps = rawSteps.filter((step) => step.flowIndex === index);
            const actions = extractActions(flowSteps);
            // Only an unverified challenge flow that performed its defining action reaches this point
            // (see selectFlowsForReplay), so being unverified here is itself the candidate finding.
            const findingCandidate = persona?.intent === 'challenge' && !flow.verified;
            const expectedExpectations = expectedObservations(flowSteps);
            if (!replayBrowser) throw new Error('Replay browser was not initialized.');
            const replayExecution = await executeReplay({
              replayBrowser,
              flow,
              flowIndex: index,
              runId,
              actions,
              expectedExpectations,
              args,
              persona,
              redactor,
              flowLogger,
              guardOptions,
              uploadInputs,
              baselineStorageState,
              getSafetyBlockCount: () => blockedRequestCount(safetyEvents, 'replay', guardOptions.originPolicy.allowed),
              navigateOrLogin,
              setActiveRecorder: (nextRecorder) => {
                activeRecorder = nextRecorder;
              },
              trackedContexts: replayContexts,
              browsers,
            });
            replayBrowser = replayExecution.replayBrowser;
            const replayResult = replayExecution.replayResult;
            const replayRecorder = replayExecution.replayRecorder;
            runtimeErrorEntries.push(
              ...replayRecorder.runtimeErrors.map((error) => ({
                error,
                phase: 'replay' as const,
                flowIndex: index + 1,
              })),
            );
            if (!replayResult.reproduced) {
              replayFailures[index] = {
                reason: replayResult.failedAt
                  ? 'A recorded action could not be completed in the clean replay session.'
                  : replayResult.safetyBlocked > 0
                    ? 'Replay was limited by the safety policy.'
                    : !replayResult.expectationsReproduced
                      ? 'The replay did not reproduce the recorded expectation signals.'
                      : 'The replay did not reach the recorded verification state.',
                cause: classifyReplayFailure(replayResult, replayRecorder.runtimeErrors),
                step: replayResult.failedAt?.step,
                action: replayResult.failedAt?.action,
                error: replayResult.failedAt?.error,
                lastUrl: replayResult.finalUrl,
                lastSnapshot: replayResult.finalSnapshot,
              };
            }
            if (findingCandidate) {
              const hasEvidence = hasMinimumChallengeEvidence(
                expectedExpectations,
                replayRecorder.network,
                replayRecorder.runtimeErrors,
                flowOrigins(flow.startUrl, replayResult.finalUrl),
              );
              const confirmedFinding =
                !replayResult.failedAt &&
                replayResult.safetyBlocked === 0 &&
                replayResult.expectationsReproduced &&
                !replayResult.verificationPassed &&
                hasEvidence;
              const finding: FlowFinding = {
                flowIndex: index,
                status: confirmedFinding ? 'confirmed' : 'inconclusive',
                summary: flow.finalText || 'The application did not satisfy the challenge verification condition.',
                failure: replayResult.failedAt
                  ? `step ${replayResult.failedAt.step}, ${replayResult.failedAt.action}: ${replayResult.failedAt.error}`
                  : replayResult.safetyBlocked > 0
                    ? `Replay was limited by safety policy: ${replayResult.safetyBlocked} request${replayResult.safetyBlocked === 1 ? '' : 's'} blocked.`
                    : !replayResult.expectationsReproduced
                      ? 'The replay did not reproduce one or more expectation signals.'
                      : replayResult.verificationPassed
                        ? 'The replay defended the application on the clean session.'
                        : !hasEvidence
                          ? 'The flow recorded no decided expectation check, and no failed request or runtime error of the application — not enough evidence to confirm either way.'
                          : undefined,
              };
              findings.push(finding);
              flowLogger.warn(
                `Flow ${index + 1}: ${confirmedFinding ? 'finding confirmed' : 'finding inconclusive'}${finding.failure ? ` (${finding.failure})` : ''}`,
              );
              continue;
            }

            if (!replayResult.reproduced) {
              if (replayResult.failedAt) {
                flowLogger.warn(
                  `Flow ${index + 1} not confirmed: replay could not complete the ${replayResult.failedAt.action} action at step ${replayResult.failedAt.step}`,
                );
              } else if (!replayResult.expectationsReproduced) {
                flowLogger.warn(`Flow ${index + 1} not confirmed: expected result was not reproduced`);
              } else if (replayResult.safetyBlocked > 0) {
                flowLogger.warn(
                  `Flow ${index + 1} not confirmed: replay was limited by safety policy (${replayResult.safetyBlocked} request${replayResult.safetyBlocked === 1 ? '' : 's'} blocked)`,
                );
              } else {
                flowLogger.warn(`Flow ${index + 1} not confirmed: expected final state was not reached`);
              }
              continue;
            }
            flowLogger.success(`Flow ${index + 1} replay confirmed`);
            replayConfirmedIds.push(index + 1);
            const baseFlow: ConfirmedFlow = {
              name: flow.finalText || 'Flow ' + (index + 1),
              title: flow.title,
              entries: flowEntries,
              startUrl: codegenStartUrl(index, flow.startUrl),
              responseFixtures: extractResponseFixtures(
                flowEntries,
                guardOptions.originPolicy.allowed,
                args.responseFixtureMaxBytes,
                redactor,
              ),
              origin: 'discovered',
              sourceFlowIndex: index,
              fixtureBaseId: fixtureBaseId(runId, index),
              devicePreset: persona?.devicePreset,
              account: args.accountName,
            };
            confirmedFlows.push(baseFlow);

            const responseVariantAudit: ReportResponseVariantAudit = {
              flowIndex: index,
              enabled: (args.responseVariantMax ?? 0) > 0,
              fixturesFound: baseFlow.responseFixtures?.length ?? 0,
              fixtures: (baseFlow.responseFixtures ?? []).map((fixture) => ({
                method: fixture.method,
                url: fixture.url,
                bytes: JSON.stringify(fixture.body).length,
              })),
              planningStatus:
                (args.responseVariantMax ?? 0) > 0 && (baseFlow.responseFixtures?.length ?? 0) > 0
                  ? 'completed'
                  : (args.responseVariantMax ?? 0) > 0
                    ? 'not_run'
                    : 'not_enabled',
              plannerCandidates: 0,
              plannerRejected: 0,
              plannerRejectionReasons: [],
              proposed: 0,
              confirmed: 0,
              confirmedScenarios: [],
              skipped: [],
            };
            responseVariantAudits.push(responseVariantAudit);

            if (baseFlow.responseFixtures?.length && responseVariantAudit.enabled) {
              const variantRun = await runResponseVariants({
                signal,
                replayBrowser,
                baseFlow,
                flow,
                flowIndex: index,
                runId,
                actions,
                expectedExpectations,
                baselineReplayResult: replayResult,
                responseVariantAudit,
                args,
                persona,
                provider,
                model,
                apiKey,
                redactor,
                flowLogger,
                guardOptions,
                uploadInputs,
                baselineStorageState,
                getSafetyBlockCount: () =>
                  blockedRequestCount(safetyEvents, 'replay', guardOptions.originPolicy.allowed),
                navigateOrLogin,
                setActiveRecorder: (nextRecorder) => {
                  activeRecorder = nextRecorder;
                },
                trackedContexts: replayContexts,
                browsers,
                evidenceLog,
                persist,
              });
              replayBrowser = variantRun.replayBrowser;
              if (variantRun.cancelled) cancelled = true;
              confirmedFlows.push(...variantRun.confirmedFlows);
              runtimeErrorEntries.push(...variantRun.runtimeErrorEntries);
            }
            await closeTrackedContexts(replayContexts, flowLogger, `flow ${index + 1} finalization`);
          }
        } finally {
          const replayBlockedRequests = blockedRequestCount(safetyEvents, 'replay', guardOptions.originPolicy.allowed);
          if (replayBlockedRequests > 0) {
            runLogger.warn(
              `Safety policy blocked ${replayBlockedRequests} destructive request${replayBlockedRequests === 1 ? '' : 's'} during replay`,
            );
          }
          await closeTrackedContexts(replayContexts, runLogger, 'replay finalization');
          await closeBrowserWithTimeout(replayBrowser, runLogger, 'replay');
        }
      } catch (error) {
        const replayError = logError(error);
        runError = runError ? `${runError}; ${replayError}` : replayError;
        runLogger.error(`Replay stopped before all discovered flows were verified: ${replayError}`);
        runLogger.debug('replay.incomplete', 'Replay stopped with partial results', {
          confirmedFlows: confirmedFlows.length,
          replayConfirmed: replayConfirmedIds.length,
          findings: findings.length,
          error: replayError,
        });
      }
    } else {
      runLogger.warn('No flows were ready for replay');
    }

    const summarizedRuntimeErrors = summarizeRuntimeErrors(runtimeErrorEntries);
    const summarizedSafety = summarizeSafety(safetyEvents, redirectEvents, guardOptions.originPolicy.allowed);
    summarizedSafety.safetyRelatedRuntimeErrors = runtimeErrorEntries
      .filter(({ error }) => error.safetyRelated)
      .reduce((total) => total + 1, 0);

    return {
      runId,
      runName,
      args,
      evidencePath,
      allEntries,
      discovery,
      confirmedFlows,
      replayConfirmedIds,
      findings,
      responseVariantAudits,
      safety: summarizedSafety,
      runtimeErrors: summarizedRuntimeErrors,
      replayFailures,
      error: runError,
      ...(cancelled ? { cancelled: true as const } : {}),
    };
  } finally {
    // The normal path finishes the trace right after exploration. If something threw before that, the trace is saved
    // here, while its browser is still open; finishing twice does nothing the second time.
    await traceSession?.finish();
    await browsers.closeAll(runLogger);
  }
}

export function createPersonaRuns(args: CliArgs): Array<{ id: string; name: string; args: CliArgs }> {
  const configuredRuns: RunConfig[] = args.runs?.length
    ? args.runs
    : [{ name: args.personaName ? `${args.personaName} baseline` : 'default' }];

  const accounts = accountsOf(args);
  return configuredRuns.map((run, index) => {
    // The run signs in as one whole account (a login or a session), never as a mix of fields from two: the config
    // was validated so that the name exists.
    const accountName = run.account ?? DEFAULT_ACCOUNT;
    const account = accounts[accountName]!;
    return {
      id: `run-${index + 1}`,
      name: run.name,
      args: {
        ...args,
        runs: undefined,
        personaName: run.persona ?? args.personaName,
        maxSteps: run.maxSteps ?? args.maxSteps,
        scope: run.scope ?? args.scope,
        expectations: run.expect !== undefined ? run.expect : args.expectations,
        accountName,
        email: account.email,
        password: account.password,
        storageStatePath: account.storageState,
      },
    };
  });
}

type PersonaRun = ReturnType<typeof createPersonaRuns>[number];

/** The account a run signs in as, or nothing for a run that signs in as nobody. Runs signed in as one account share
 * whatever the application keeps for it (a cart, drafts, settings, its sessions), so one run's actions would change
 * what another run sees and replays. */
export function signedInAccountOf(run: PersonaRun): string | undefined {
  return run.args.email || run.args.storageStatePath ? run.args.accountName : undefined;
}

/** Names the runs that wait for each other because they share an account, for the log of a concurrent execution. */
export function waitingForSharedAccounts(runs: readonly PersonaRun[]): string | undefined {
  const byAccount = new Map<string, string[]>();
  for (const run of runs) {
    const account = signedInAccountOf(run);
    if (account !== undefined) byAccount.set(account, [...(byAccount.get(account) ?? []), run.name]);
  }
  const lines = [...byAccount]
    .filter(([, names]) => names.length > 1)
    .map(([account, names]) => {
      const quoted = names.map((name) => `"${name}"`);
      return `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)} sign in as account "${account}", so they run one after the other`;
    });
  return lines.length ? lines.join('; ') : undefined;
}

/** `redactor` is the one the rest of the execution (its log) uses too, so what a run learns, such as a session, is
 * known everywhere at once. */
export async function exploreRuns(
  args: CliArgs,
  executionId: string,
  signal?: AbortSignal,
  redactor: Redactor = redactorForArgs(args),
): Promise<ExplorationBatch> {
  mkdirSync(args.output, { recursive: true });
  const evidencePath = join(args.output, 'evidence.jsonl');
  const evidenceLog = new EvidenceLog(evidencePath, redactor);

  const configuredRuns = createPersonaRuns(args);
  const concurrency = Math.max(1, args.maxConcurrentPersonas);
  if (concurrency > 1) {
    // A non-animated spinner fallback once more than one persona can be exploring at a time —
    // two concurrent `\r`-redrawing spinners would otherwise stomp on each other's terminal
    // line. exploreAndVerify reads the shared appLogger directly, so swapping it here is enough
    // to reach every persona's spinner-using task() calls without threading a logger through.
    setAppLogger(appLogger.withPlainTasks());
  }
  if (concurrency > 1) {
    const waiting = waitingForSharedAccounts(configuredRuns);
    if (waiting) appLogger.info(`${waiting}: they would share what the application keeps for the account.`);
  }
  const runs = await runWithConcurrencyLimit(
    configuredRuns,
    concurrency,
    async (configuredRun, runIndex) => {
      const personaLabel = configuredRun.args.personaName ?? configuredRun.name;
      const batchRunLogger = appLogger.child({ persona: personaLabel });
      // A run that produced nothing, because it failed or was cancelled before it could.
      const emptyRun = (outcome: { error: string } | { cancelled: true }): ExplorationRun => ({
        runId: configuredRun.id,
        runName: configuredRun.name,
        args: configuredRun.args,
        evidencePath,
        allEntries: [],
        confirmedFlows: [],
        replayConfirmedIds: [],
        findings: [],
        responseVariantAudits: [],
        safety: emptySafety(),
        runtimeErrors: [],
        replayFailures: {},
        ...outcome,
      });
      if (signal?.aborted) {
        // Runs waiting for a free slot when the cancellation arrives are not started.
        batchRunLogger.warn('Cancelled before this run started');
        return emptyRun({ cancelled: true });
      }
      appLogger.phase(`Persona ${runIndex + 1}/${configuredRuns.length}: ${personaLabel}`);
      try {
        const run = await exploreAndVerify(
          configuredRun.args,
          redactor,
          evidenceLog,
          configuredRun.id,
          configuredRun.name,
          signal,
        );
        batchRunLogger.phase(
          `Summary: ${run.replayConfirmedIds.length} of ${run.discovery?.flows.length ?? 0} discovered flow(s) replay-confirmed`,
          {
            runId: configuredRun.id,
            flowsFound: run.discovery?.flows.length ?? 0,
            replayConfirmed: run.replayConfirmedIds.length,
            findings: run.findings.length,
          },
        );
        if (runOutcome(run).stopReason !== 'completed') {
          const reason =
            runOutcome(run).stopReason === 'budget_exhausted'
              ? 'the action budget was exhausted'
              : runOutcome(run).stopReason === 'no_progress'
                ? 'exploration stopped after repeated no-progress attempts'
                : runOutcome(run).stopReason === 'error'
                  ? 'exploration stopped because of an error'
                  : runOutcome(run).stopReason === 'cancelled'
                    ? 'the execution was cancelled'
                    : 'exploration ended before the next flow was completed';
          batchRunLogger.warn(`Coverage incomplete: ${reason}`);
        }
        return run;
      } catch (error) {
        // Whatever the cancellation interrupted (browser launch, login, a provider call) is not this run's failure.
        if (signal?.aborted) return emptyRun({ cancelled: true });
        const message = error instanceof Error ? error.message : String(error);
        batchRunLogger.error(`Persona failed: ${message}`);
        return emptyRun({ error: redactor.text(message) });
      }
    },
    signedInAccountOf,
  );

  const evidence = readEvidenceLog(evidencePath);
  if (evidence.issues.length > 0) {
    appLogger.warn(
      `Evidence warning: skipped ${evidence.issues.length} malformed record${evidence.issues.length === 1 ? '' : 's'}`,
    );
    appLogger.debug('evidence.records_skipped', 'Malformed evidence records were skipped', { issues: evidence.issues });
  }
  const allEntries = evidence.entries;
  const confirmedFlows = runs.flatMap((run) =>
    run.confirmedFlows.map((flow) => ({
      ...flow,
      name: `${run.runName}: ${flow.name}`,
    })),
  );
  return {
    executionId,
    args,
    evidencePath,
    runs,
    allEntries,
    confirmedFlows,
    evidenceIssues: evidence.issues,
    redactor,
  };
}
