import type { Page } from 'playwright';
import type { BrowserLifecycle, BrowserRestartHooks } from '../browser/actions.js';
import type { EvidenceRecorder } from '../evidence/recorder.js';
import type { Logger } from '../logging/logger.js';
import type { BlockedRequest, SafetyRequestOptions } from '../safety/guard.js';
import type { Redactor } from '../security/redaction.js';
import type { UploadInputPolicy } from '../security/upload-inputs.js';
import type { LoopStep } from './loop-types.js';
import type { Persona } from './personas.js';
import type { TabRegistryHandle } from './tools.js';
import type { VerificationMode } from './verification.js';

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
  /** The requests the safety policy has blocked so far and that count against the run. */
  getBlockedRequests?: () => readonly BlockedRequest[];
  /** The other sites pages wanted to load from but may not, each with what was left out. */
  getLeftOutSites?: () => string[];
  /** Opens the page the next flow starts on: a fresh, prepared page at the starting address, whose browser state is
   * the run's baseline, with the previous flow's context closed. The CLI always supplies one (`createFlowStarter`); without it the previous flow's page and state are carried over. */
  startFlowPage?: (previousPage: Page, address: string) => Promise<Page>;
  /** The data of the application is put back before every flow (`startFlowPage` does it), which the agent has to know. */
  restoresData?: boolean;
  /** Called when the browser was gone in the middle of a flow, with the position of that flow. */
  onBrowserLost?: (flowIndex: number) => void;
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
