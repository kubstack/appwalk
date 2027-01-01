import type { BrowserContext, Request } from 'playwright';
import { logError, type Logger } from '../logging/logger.js';
import type { OriginPolicy } from './origin-policy.js';
import { guardPages } from './page-guard.js';
import {
  decideRequest,
  matchesRule,
  patternSources,
  requestRules,
  type BlockedDecision,
  type RequestRules,
  type SafetyDecision,
} from './rules.js';

export interface SafetyConfig {
  block?: string[];
  allow?: string[];
  /** Addresses whose blocked requests say nothing about the application, such as statistics it collects itself. They
   * are not let through, only not counted. */
  ignoreBlocked?: string[];
}

/** A request the policy stopped (or would have stopped), and which part of the policy covers it. */
export interface BlockedRequest {
  method: string;
  url: string;
  /** `url`: a rule of the user's names the address; `method`: the default block of methods that may write; `site`: the
   * user limited which sites a page may load from, and this is another one. */
  reason: BlockedDecision['reason'];
  /** What the browser wanted it for: `page` when a tab was to open the address, else Playwright's resource type. */
  loads?: string;
  /** The user said that nothing depends on this address (`ignoreBlocked`). */
  ignored?: true;
}

/** Each address once with its method, as an agent or a reader is told what was not sent. */
export function distinctRequests(requests: ReadonlyArray<Pick<BlockedRequest, 'method' | 'url'>>): string[] {
  return [...new Set(requests.map(({ method, url }) => `${method} ${url}`))];
}

/** What browsers call requests that a page sends off without ever getting the answer, as `navigator.sendBeacon` does. */
const NEVER_ANSWERED: ReadonlySet<string | undefined> = new Set(['ping', 'beacon', 'cspreport']);

/** Whether the page could have gone on with the answer to this request. */
export function awaitsAnswer({ loads }: Pick<BlockedRequest, 'loads'>): boolean {
  return !NEVER_ANSWERED.has(loads);
}

export interface SafetyRequestOptions {
  /** Where `navigate` and `apiRequest` may go; absent means anywhere (a caller that supplies no policy). */
  originPolicy?: OriginPolicy;
  /** The only origins the browser may load anything from; absent means whatever a page asks for. */
  loadPolicy?: OriginPolicy;
  allowDestructive: boolean;
  config?: SafetyConfig;
  onBlocked?: (request: BlockedRequest) => void;
  /** A request reached a URL the policy blocks by way of a redirect: the route handler never saw it, so it was not stopped. */
  onRedirectedPastRule?: (request: BlockedRequest) => void;
  logger?: Logger;
}

// Registering the same context twice would stack a second, redundant route handler (harmless —
// Playwright always dispatches the most-recently-registered one for an overlapping pattern — but
// wasteful, and every activePage switch calls this since a context switch can't be told apart
// from a same-context one without it). Keyed by context so multiple independent runs/contexts in
// one process never collide.
const guardedContexts = new WeakSet<BrowserContext>();
/** The WebSocket addresses already warned about, per run (one options object serves all of a run's contexts). */
const reportedSocketsByRun = new WeakMap<SafetyRequestOptions, Set<string>>();

/**
 * Evaluates one request against the same URL and method policy used by the browser route guard.
 * URL allow rules are explicit exceptions, URL block rules remain active even when the default
 * method block is disabled, and allowDestructive only disables the default method restriction.
 */
export function evaluateSafetyRequest(method: string, url: string, options: PolicyOptions): SafetyDecision {
  return decideRequest(method, url, rulesOf(options), matchesRule);
}

type PolicyOptions = Pick<SafetyRequestOptions, 'allowDestructive' | 'config' | 'loadPolicy'>;

function rulesOf({ config, loadPolicy, allowDestructive }: PolicyOptions): RequestRules {
  return requestRules({
    allow: config?.allow,
    block: config?.block,
    origins: loadPolicy?.allowed,
    anyMethod: allowDestructive,
  });
}

/** Whether the policy could stop anything at all. */
function restricts({ config, loadPolicy, allowDestructive }: PolicyOptions): boolean {
  return !allowDestructive || Boolean(config?.block?.length) || loadPolicy !== undefined;
}

/**
 * Stops the requests of a context that `decide` blocks. An error in here stops the request too: it must neither let it
 * through nor end the walk.
 */
async function routeRequests(
  context: BrowserContext,
  options: SafetyRequestOptions,
  decide: (method: string, url: string) => SafetyDecision,
): Promise<void> {
  await context.route('**/*', async (route) => {
    try {
      const request = route.request();
      const decision = decide(request.method(), request.url());
      if (!decision.blocked) return await route.continue();
      reportBlockedRequest(options, request.method(), request.url(), decision, purposeOf(request));
    } catch (error) {
      options.logger?.debug('safety.guard_failed', 'The safety guard failed on a request, which was not sent', {
        error: logError(error),
      });
    }
    await route.abort().catch(() => undefined);
  });
}

/** Context-scoped, not page-scoped: a browser context can hold more than one page (a tab opened
 * via openTab, or one the target app opens itself), and `context.route()` — unlike `page.route()`
 * — automatically covers every page already in the context plus every page created in it later. */
export async function installDestructiveActionGuard(
  context: BrowserContext,
  options: SafetyRequestOptions,
): Promise<void> {
  if (!restricts(options)) return;
  if (guardedContexts.has(context)) return;
  guardedContexts.add(context);

  await routeRequests(context, options, (method, url) => evaluateSafetyRequest(method, url, options));

  // `route` does not see WebSocket connections, so they are routed separately. A connection is a GET to its URL, so
  // the URL rules apply to it. What is sent over it is not a request with a method and cannot be told apart as
  // reading or writing; once the connection is allowed its messages pass, and that is said once per address for
  // the whole run, which opens a fresh context for every flow but shares one set of options.
  let reportedSockets = reportedSocketsByRun.get(options);
  if (!reportedSockets) {
    reportedSockets = new Set<string>();
    reportedSocketsByRun.set(options, reportedSockets);
  }
  await context.routeWebSocket(/.*/, (socket) => {
    const url = socket.url();
    const decision = evaluateSafetyRequest('GET', url, options);
    if (decision.blocked) {
      reportBlockedRequest(options, 'GET', url, decision, 'websocket');
      void socket.close({ code: 1008, reason: 'Blocked by the safety rules' });
      return;
    }
    const address = safePath(url);
    if (!options.allowDestructive && !reportedSockets.has(address)) {
      reportedSockets.add(address);
      options.logger?.warn(
        `WebSocket connection to ${address}: its messages are not covered by method blocking. Block the address with a URL rule to keep a run away from it.`,
      );
    }
    socket.connectToServer();
  });

  // Playwright runs the route handler for the first URL of a redirect chain only, so a redirect to a blocked URL
  // cannot be stopped here. It can be seen: every hop is a request of its own, and the policy says what it would
  // have done with it.
  context.on('request', (request) => {
    if (!request.redirectedFrom()) return;
    const decision = evaluateSafetyRequest(request.method(), request.url(), options);
    // `limitLoading` covers the context since its creation, and reports these itself.
    if (decision.blocked && decision.reason !== 'site') {
      reportRedirectedPastRule(options, request.method(), request.url(), decision);
    }
  });
}

/**
 * Applies to a new context what has to hold from its first page on: the limits on loading, and the rules inside its
 * pages, which only a page opened later would get.
 */
export async function guardNewContext(context: BrowserContext, options: SafetyRequestOptions): Promise<void> {
  if (!restricts(options)) return;
  await guardPages(context, rulesOf(options), ({ method, url }) => {
    const decision = evaluateSafetyRequest(method, url, options);
    if (decision.blocked) reportBlockedRequest(options, method, url, decision);
  });
  await limitLoading(context, options);
}

/**
 * Keeps a new context to the origins of `loadPolicy`. It applies from the first page on, while Appwalk signs in and no
 * other rule holds yet: a user who names the sites a run may contact means all of the run.
 */
async function limitLoading(context: BrowserContext, options: SafetyRequestOptions): Promise<void> {
  const { loadPolicy, config } = options;
  if (!loadPolicy) return;
  const decide = (method: string, url: string) =>
    evaluateSafetyRequest(method, url, { loadPolicy, config: { allow: config?.allow }, allowDestructive: true });

  await routeRequests(context, options, decide);
  await context.routeWebSocket(/.*/, (socket) => {
    const decision = decide('GET', socket.url());
    if (!decision.blocked) return void socket.connectToServer();
    reportBlockedRequest(options, 'GET', socket.url(), decision, 'websocket');
    void socket.close({ code: 1008, reason: 'Blocked by the safety rules' });
  });
  context.on('request', (request) => {
    if (!request.redirectedFrom()) return;
    const decision = decide(request.method(), request.url());
    if (decision.blocked) reportRedirectedPastRule(options, request.method(), request.url(), decision);
  });
}

function purposeOf(request: Request): string {
  return request.isNavigationRequest() && !opensInFrame(request) ? 'page' : request.resourceType();
}

/** The first request of a new tab comes before the tab, and Playwright refuses to name its frame. */
function opensInFrame(request: Request): boolean {
  try {
    return request.frame().parentFrame() !== null;
  } catch {
    return false;
  }
}

/** Records a request that a redirect carried past the policy, so the run and the report say the rule did not hold. */
export function reportRedirectedPastRule(
  options: SafetyRequestOptions,
  method: string,
  url: string,
  decision: BlockedDecision,
): void {
  options.onRedirectedPastRule?.({ method, url: safePath(url), reason: decision.reason });
  options.logger?.warn(`A redirect reached a blocked URL and was not stopped: ${method} ${safePath(url)}`);
  options.logger?.debug('safety.redirected_past_rule', 'Redirect reached a blocked URL', {
    method,
    url,
    matchedBlockRule: decision.matchedBlockRule,
  });
}

/** Records a blocked request the same way everywhere the policy is enforced — the context route
 * guard and the request paths that bypass it (`apiRequest`, `simulateFailure`'s `timeout`). */
export function reportBlockedRequest(
  options: SafetyRequestOptions,
  method: string,
  url: string,
  decision: BlockedDecision,
  loads?: string,
): void {
  options.onBlocked?.({
    method,
    url: safePath(url),
    reason: decision.reason,
    ...(loads ? { loads } : {}),
    ...(matchesRule(url, patternSources(options.config?.ignoreBlocked)) ? { ignored: true } : {}),
  });
  const what = decision.reason === 'site' ? 'request to another site' : 'destructive request';
  options.logger?.verbose(`Blocked ${what}: ${method} ${safePath(url)}`);
  options.logger?.debug('safety.request_blocked', `Blocked ${what}`, {
    method,
    url,
    matchedBlockRule: decision.matchedBlockRule,
  });
}

export function safePath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}
