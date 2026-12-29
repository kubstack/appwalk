import type { BrowserContext, Request } from 'playwright';
import type { Logger } from '../logging/logger.js';
import { isSafeMethod } from './methods.js';
import { mayLoadFrom, type OriginPolicy } from './origin-policy.js';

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

interface RuleMatches {
  matchedAllowRule: boolean;
  matchedBlockRule: boolean;
}

/** A blocked request always says which part of the policy blocked it. */
export type BlockedDecision = RuleMatches & { blocked: true; reason: 'url' | 'method' | 'site' };
export type SafetyDecision = BlockedDecision | (RuleMatches & { blocked: false });

/** `*` is any text inside one path segment, `**` any text at all; every other character, `?` included, stands for itself. */
function globToRegExp(pattern: string): RegExp {
  const segments = pattern
    .split('**')
    .map((segment) => segment.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '[^/]*'));
  return new RegExp(`^${segments.join('.*')}$`);
}

// What a rule is compared with: the address without its fragment, both without its query and with it. A rule such as
// `https://app.test/**` + `/logout` then covers `/logout?next=/`, and one that names text of the query (`?id=*`,
// `**action=delete**`) can still pick it out.
function addressesForRule(url: string): string[] {
  try {
    const parsed = new URL(url);
    const path = `${parsed.origin}${parsed.pathname}`;
    return parsed.search ? [path, `${path}${parsed.search}`] : [path];
  } catch {
    return [url];
  }
}

function matchesAny(url: string, patterns: string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return false;
  const addresses = addressesForRule(url);
  return patterns.some((pattern) => {
    const rule = globToRegExp(pattern);
    return addresses.some((address) => rule.test(address));
  });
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
export function evaluateSafetyRequest(
  method: string,
  url: string,
  options: Pick<SafetyRequestOptions, 'allowDestructive' | 'config' | 'loadPolicy'>,
): SafetyDecision {
  const matchedAllowRule = matchesAny(url, options.config?.allow);
  const matchedBlockRule = matchesAny(url, options.config?.block);
  if (matchedAllowRule) {
    return { blocked: false, matchedAllowRule, matchedBlockRule };
  }
  if (matchedBlockRule) {
    return { blocked: true, reason: 'url', matchedAllowRule, matchedBlockRule };
  }
  if (options.loadPolicy && !mayLoadFrom(options.loadPolicy, url)) {
    return { blocked: true, reason: 'site', matchedAllowRule, matchedBlockRule };
  }
  if (options.allowDestructive) {
    return { blocked: false, matchedAllowRule, matchedBlockRule };
  }
  if (isSafeMethod(method)) return { blocked: false, matchedAllowRule, matchedBlockRule };
  return { blocked: true, reason: 'method', matchedAllowRule, matchedBlockRule };
}

/** Context-scoped, not page-scoped: a browser context can hold more than one page (a tab opened
 * via openTab, or one the target app opens itself), and `context.route()` — unlike `page.route()`
 * — automatically covers every page already in the context plus every page created in it later. */
export async function installDestructiveActionGuard(
  context: BrowserContext,
  options: SafetyRequestOptions,
): Promise<void> {
  if (options.allowDestructive && !options.config?.block?.length && !options.loadPolicy) return;
  if (guardedContexts.has(context)) return;
  guardedContexts.add(context);

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    const decision = evaluateSafetyRequest(request.method(), url, options);
    if (decision.blocked) {
      reportBlockedRequest(options, request.method(), url, decision, purposeOf(request));
      await route.abort();
      return;
    }
    await route.continue();
  });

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
 * Keeps a new context to the origins of `loadPolicy`. It applies from the first page on, while Appwalk signs in and no
 * other rule holds yet: a user who names the sites a run may contact means all of the run.
 */
export async function limitLoading(context: BrowserContext, options: SafetyRequestOptions): Promise<void> {
  const { loadPolicy, config } = options;
  if (!loadPolicy) return;
  const decide = (method: string, url: string) =>
    evaluateSafetyRequest(method, url, { loadPolicy, config: { allow: config?.allow }, allowDestructive: true });

  await context.route('**/*', async (route) => {
    const request = route.request();
    const decision = decide(request.method(), request.url());
    if (!decision.blocked) return route.continue();
    reportBlockedRequest(options, request.method(), request.url(), decision, purposeOf(request));
    await route.abort();
  });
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
  const opensPage = request.isNavigationRequest() && request.frame().parentFrame() === null;
  return opensPage ? 'page' : request.resourceType();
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
    ...(matchesAny(url, options.config?.ignoreBlocked) ? { ignored: true } : {}),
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
