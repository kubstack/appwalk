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
 * mere statistics, so that action is left out, and one that did get an answer speaks against it. Opening a page without
 * such a request speaks against it too: the application has other ways to show something.
 */
export class SharedAddress {
  private readonly stuck = new Map<string, Set<string>>();
  /** What was stopped at each action that opened another address. */
  private readonly moves: string[][] = [];
  private answered = 0;

  constructor(private readonly origins: ReadonlySet<string>) {}

  observe({ toolCall, notSent, network, before, after }: ObservedAction): void {
    const stopped = notSent.filter((request) => isFlowRequest(addressOf(request), this.origins));
    if (this.gotAnswer(network)) {
      this.answered += 1;
      return;
    }
    if (before.url !== after.url) {
      this.moves.push(stopped);
      return;
    }
    // Of several addresses nobody can tell which one the action needed, and which one only counts the visits.
    if (before.snapshot !== after.snapshot || stopped.length !== 1) return;
    const [request] = stopped as [string];
    const action = `${toolCall.name} ${JSON.stringify(toolCall.input)}`;
    this.stuck.set(request, (this.stuck.get(request) ?? new Set()).add(action));
  }

  /** The request that most of the actions needed ("POST" and the address), once enough of them show it. */
  get found(): string | undefined {
    for (const [request, actions] of this.stuck) {
      const against = this.answered + this.moves.filter((stopped) => !stopped.includes(request)).length;
      if (actions.size >= ENOUGH_ACTIONS && actions.size > against) return request;
    }
    return undefined;
  }

  /** Whether a script got something from the application. A service worker that passes on the page itself is none. */
  private gotAnswer(network: readonly NetworkEntry[]): boolean {
    const documents = new Set(network.filter(({ fromScript }) => !fromScript).map(({ url }) => url));
    return network.some(
      ({ fromScript, status, url }) =>
        fromScript && status !== undefined && !documents.has(url) && isFlowRequest(url, this.origins),
    );
  }
}

/** The address in a request written as "POST" and the address. */
function addressOf(request: string): string {
  return request.slice(request.indexOf(' ') + 1);
}

/** What the agent is told, so that it spends its actions on what can still be judged. */
export function sharedAddressNote(request: string): string {
  return `This application seems to send almost everything to one address, also what only reads, and the safety policy stops it:\n${pageContent(request)}\nTrying more actions that need the server tells nothing. Spend the remaining actions on what can be judged without them: how the pages look, also on a small screen, their texts and links, and what a page does before it sends anything. That these actions do nothing is not a problem of the application.`;
}
