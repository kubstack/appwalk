import type { Page } from 'playwright';
import type { FaultLabel } from '../browser/page-faults.js';
import type { StepResult } from '../types.js';
import type { PagePicture } from './problem-pictures.js';

export interface LoopStep {
  toolCall?: { name: string; input: Record<string, unknown> };
  result?: StepResult;
  error?: string;
  /** How long the action took, until the page could be read again. */
  durationMs?: number;
  finalText?: string;
  safetyBlocked?: number;
  /** The requests behind `safetyBlocked` ("POST" and the address), each once. */
  notSent?: string[];
}

export type FlowOutcome = 'as_expected' | 'problem' | 'not_tested';

export interface FlowResult {
  /** Indices into the returned `history` array — inclusive range covering just this flow's steps. */
  startIndex: number;
  endIndex: number;
  finalText: string;
  title?: string;
  verified: boolean;
  /** Set when the agent calls the flow fine although a burst repeated these writes and no check looked into them. */
  uncheckedRepeats?: string[];
  /** The agent's own judgement of how the application behaved, given when it completed the flow. */
  outcome: FlowOutcome;
  /** What the agent says is wrong, when the outcome is `problem`. */
  problem?: string;
  /** The failed checks that show the problem, by their number in the flow (`checksOf`). Undefined when the agent did not
   * say which. */
  problemChecks?: number[];
  /** The user's expectations that the problem breaks, by their number. Undefined when the agent did not say. */
  brokenExpectations?: number[];
  /** The fault of the page announced by Appwalk that the problem is, if it is one. Undefined when the agent did not say. */
  problemPageFault?: FaultLabel | 'none';
  /** URL captured at the flow's starting point, which may differ from the CLI's root URL. Without secrets, as all that is
   * compared with it. */
  startUrl: string;
  /** The same address as it is, for opening it again. Held in memory only: written down it goes through
   * `toPersistedAddress`. */
  startAddress: string;
  /** The page the flow started on. */
  startSnapshot: string;
  /** What shows the problem of the flow, when screenshots are on. */
  problemPicture?: PagePicture;
  /** What shows the faulty pages it came across, by `pageKey`, when screenshots are on. */
  pageFaultPictures?: ReadonlyMap<string, PagePicture>;
}

export type LoopStopReason = 'completed' | 'agent_stopped' | 'budget_exhausted' | 'no_progress' | 'error' | 'cancelled';

export interface LoopResult {
  history: LoopStep[];
  /** One entry per flow the agent completed with `flowComplete`. Ending a turn in plain text ends the exploration and
   * adds no flow. */
  flows: FlowResult[];
  /** True if the loop stopped because it ran out of step budget. */
  exhausted: boolean;
  stopReason: LoopStopReason;
  /** The request that almost every action needed and the safety policy stopped ("POST" and the address), if there is one
   * (see `SharedAddress`). */
  sharedAddress?: string;
  /** What the agent says of the part of the scope that it did not finish, when the exploration
   * ended with that. */
  notFinished?: string;
  /** Why the exploration ended early, when `stopReason` is `error`. The flows completed before it are still in
   * `flows`: an error ends the exploration, it does not erase what it had already found. */
  error?: string;
  /** The page actually active when the loop ended — the same page it was called with, unless an action
   * (a new tab, a reopened browser) switched it. The caller must close this page's browser, not
   * necessarily the one it originally passed in. */
  finalPage: Page;
}
