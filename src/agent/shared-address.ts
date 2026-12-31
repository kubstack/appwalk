import { pageContent } from './page-content.js';
import type { NetworkEntry } from '../evidence/recorder.js';
import type { ToolCall } from '../providers/provider.js';
import type { StepResult } from '../types.js';
import { isFlowRequest } from './state-change.js';

/** Fewer actions than this say nothing: a page often has two that belong together, such as adding and removing. */
const ENOUGH_ACTIONS = 3;

/** An action as far as it tells what the application needs its server for. */
export interface ObservedAction {
  toolCall: ToolCall;
  /** What the safety policy did not send ("POST" and the address), each once. */
  notSent: readonly string[];
  /** What the browser recorded during the action. */
  network: readonly NetworkEntry[];
  before: Pick<StepResult, 'url' | 'snapshot'>;
  after: Pick<StepResult, 'url' | 'snapshot'>;
}

/**
 * Recognizes an application that sends whatever a user does to one address, reading and writing alike, such as one that
 * renders its components on the server. The rules go by method and address, so there they stop everything or nothing.
 *
 * It goes only by what the actions came to, not by the name of a framework or by what a request says. An action counts
 * when it was stopped and the page then did not move at all. Where the page went on, the stopped request may have been
 * mere statistics, so that action is left out, and one that did get an answer speaks against it.
 */
export class SharedAddress {
  private readonly stuck = new Map<string, Set<string>>();
  private answered = 0;

  constructor(private readonly origins: ReadonlySet<string>) {}

  observe({ toolCall, notSent, network, before, after }: ObservedAction): void {
    const moved = before.url !== after.url;
    const gotAnswer = network.some(
      ({ fromScript, status, url }) => fromScript && status !== undefined && isFlowRequest(url, this.origins),
    );
    if (moved || gotAnswer) {
      this.answered += 1;
      return;
    }
    if (before.snapshot !== after.snapshot) return;
    const action = `${toolCall.name} ${JSON.stringify(toolCall.input)}`;
    for (const request of notSent) this.stuck.set(request, (this.stuck.get(request) ?? new Set()).add(action));
  }

  /** The request that most of the actions needed ("POST" and the address), once enough of them show it. */
  get found(): string | undefined {
    for (const [request, actions] of this.stuck) {
      if (actions.size >= ENOUGH_ACTIONS && actions.size > this.answered) return request;
    }
    return undefined;
  }
}

/** What the agent is told, so that it spends its actions on what can still be judged. */
export function sharedAddressNote(request: string): string {
  return `This application seems to send almost everything to one address, also what only reads, and the safety policy stops it:\n${pageContent(request)}\nTrying more actions that need the server tells nothing. Spend the remaining actions on what can be judged without them: how the pages look, also on a small screen, their texts and links, and what a page does before it sends anything. That these actions do nothing is not a problem of the application.`;
}
