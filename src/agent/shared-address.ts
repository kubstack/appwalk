import { pageContent } from './page-content.js';
import type { NetworkEntry } from '../evidence/recorder.js';
import type { ToolCall } from '../providers/provider.js';
import type { StepResult } from '../types.js';
import { isFlowRequest } from './state-change.js';
import { entersValue, onlyLooks } from './steps.js';

/** Fewer actions than this say nothing: a page often has two that belong together, such as adding and removing. */
const ENOUGH_ACTIONS = 3;

/** An action as far as it tells what the application needs its server for. */
export interface ObservedAction {
  toolCall: ToolCall;
  /** What the safety policy did not send ("POST" and the address), each once, as far as a page can get an answer to it. */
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
 * when it was stopped and the page then did not move at all. These speak against an address:
 * - an action that did get an answer;
 * - one after which the page showed something else although a request to it was stopped, as with mere statistics;
 * - opening a page that does not send to it, as the application has other ways to show something.
 */
export class SharedAddress {
  private readonly stuck: Array<{ action: string; stopped: readonly string[] }> = [];
  /** What was stopped where another page opened all the same, and where the page that was open showed something else. */
  private readonly opened: string[][] = [];
  private readonly changed: string[][] = [];
  private answered = 0;

  constructor(private readonly origins: ReadonlySet<string>) {}

  observe({ toolCall, notSent, network, before, after }: ObservedAction): void {
    const stopped = notSent.filter((request) => isFlowRequest(addressOf(request), this.origins));
    if (this.gotAnswer(network)) this.answered += 1;
    else if (before.url !== after.url) this.opened.push(stopped);
    // Looking at the page needs nothing from the server, so what is stopped meanwhile belongs to something else.
    else if (onlyLooks(toolCall.name)) return;
    else if (before.snapshot === after.snapshot) {
      this.stuck.push({ action: `${toolCall.name} ${JSON.stringify(toolCall.input)}`, stopped });
    } else if (!entersValue(toolCall.name)) this.changed.push(stopped);
  }

  /** The request that most of the actions needed ("POST" and the address), once enough of them show it. */
  get found(): string | undefined {
    const needed = new Map<string, Set<string>>();
    for (const { action, stopped } of this.stuck) {
      const request = this.neededOf(stopped);
      if (request !== undefined) needed.set(request, (needed.get(request) ?? new Set()).add(action));
    }
    for (const [request, { size }] of needed) {
      const openedWithout = this.opened.length - timesIn(this.opened, request);
      const against = this.answered + openedWithout + timesIn(this.changed, request);
      if (size >= ENOUGH_ACTIONS && size > against) return request;
    }
    return undefined;
  }

  /** Which of the stopped requests an action needed: the one the page did without least often. Of two that are alike in
   * that, nobody can tell. */
  private neededOf(stopped: readonly string[]): string | undefined {
    const [first, second] = stopped
      .map((request) => ({ request, without: timesIn(this.opened, request) + timesIn(this.changed, request) }))
      .sort((one, other) => one.without - other.without);
    return first?.without === second?.without ? undefined : first?.request;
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

function timesIn(actions: readonly string[][], request: string): number {
  return actions.filter((stopped) => stopped.includes(request)).length;
}

/** The address in a request written as "POST" and the address. */
function addressOf(request: string): string {
  return request.slice(request.indexOf(' ') + 1);
}

/** What the agent is told, so that it spends its actions on what can still be judged. */
export function sharedAddressNote(request: string): string {
  return `This application seems to send almost everything to one address, also what only reads, and the safety policy stops it:\n${pageContent(request)}\nTrying more actions that need the server tells nothing. Spend the remaining actions on what can be judged without them: how the pages look, also on a small screen, their texts and links, and what a page does before it sends anything. That these actions do nothing is not a problem of the application.`;
}
