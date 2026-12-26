import type { APIResponse, BrowserContext, Page, Request, Route } from 'playwright';
import { toStepResult } from './snapshot.js';
import type { StepResult } from '../types.js';
import { assertOriginAllowed } from '../safety/origin-policy.js';
import { evaluateSafetyRequest, reportBlockedRequest, safePath, type SafetyRequestOptions } from '../safety/guard.js';

// What the simulation tools did, so that the evidence recorder can tell a failure Appwalk staged from one the
// application produced. A request object is the same instance in a route handler and in the context's events.
const simulatedRequests = new WeakSet<Request>();
// When each address last had a request whose failure Appwalk staged, per context.
const simulatedUrls = new WeakMap<BrowserContext, Map<string, number>>();
// When a context was last offline through `setOffline`: Infinity while it still is.
const offlineUntil = new WeakMap<BrowserContext, number>();

// How long after a staged failure the browser's report of it is still taken as its echo: the browser can report a
// failed request, or log a line about it, a moment after the condition ended.
const SIMULATION_ECHO_MS = 2000;

function markSimulated(context: BrowserContext, request: Request): void {
  simulatedRequests.add(request);
  let urls = simulatedUrls.get(context);
  if (!urls) {
    urls = new Map();
    simulatedUrls.set(context, urls);
  }
  urls.set(request.url(), Date.now());
}

function wasOfflineJustNow(context: BrowserContext, failure: string): boolean {
  const until = offlineUntil.get(context);
  return until !== undefined && /INTERNET_DISCONNECTED/i.test(failure) && Date.now() - until <= SIMULATION_ECHO_MS;
}

/** Whether a request's response or failure was staged by `simulateFailure`, or failed for want of a network while
 * `setOffline` held the context offline. */
export function isSimulatedRequest(context: BrowserContext, request: Request, failure?: string): boolean {
  if (simulatedRequests.has(request)) return true;
  if (!failure || !wasOfflineJustNow(context, failure)) return false;
  markSimulated(context, request);
  return true;
}

/** Whether the browser's line about a failed load (its text, and the address it names) reports a failure Appwalk
 * staged. The address is what ties it to that request: another request failing at the same moment is the
 * application's own. */
export function isSimulatedLoadFailure(context: BrowserContext, url: string, text: string): boolean {
  const at = simulatedUrls.get(context)?.get(url);
  if (at !== undefined && Date.now() - at <= SIMULATION_ECHO_MS) return true;
  return wasOfflineJustNow(context, text);
}

type TransientRouteArm = {
  urlPattern: string;
  handler: (route: Route) => Promise<void>;
  consumed: boolean;
  settled: boolean;
};

// A route arm belongs to the page and is consumed by one matching request or discarded
// after the next tool action. Keeping this state here gives all callers one
// cleanup path instead of leaving page routes to live for the rest of a run.
const pendingRouteArms = new WeakMap<Page, Set<TransientRouteArm>>();

function rememberRouteArm(page: Page, arm: TransientRouteArm): void {
  let arms = pendingRouteArms.get(page);
  if (!arms) {
    arms = new Set();
    pendingRouteArms.set(page, arms);
  }
  arms.add(arm);
}

function forgetRouteArm(page: Page, arm: TransientRouteArm): void {
  const arms = pendingRouteArms.get(page);
  if (!arms) return;
  arms.delete(arm);
  if (arms.size === 0) pendingRouteArms.delete(page);
}

async function unrouteArm(page: Page, arm: TransientRouteArm): Promise<boolean> {
  try {
    await page.unroute(arm.urlPattern, arm.handler);
    forgetRouteArm(page, arm);
    return true;
  } catch {
    // Keep the arm registered so a later cleanup attempt can retry. A closing page
    // is harmless; its weak-map entry disappears with the page.
    return false;
  }
}

// When an unroute leaves a page with no interception patterns, Playwright continues that page's
// in-flight routes straight to the network — including one an arm already handed on with
// `route.fallback()`, which then skips the context-level safety guard. A permanent pass-through route
// keeps page interception enabled, so removing an arm never releases a request past the guard.
const pagesWithPassThroughRoute = new WeakSet<Page>();

async function ensurePassThroughRoute(page: Page): Promise<void> {
  if (pagesWithPassThroughRoute.has(page)) return;
  pagesWithPassThroughRoute.add(page);
  await page.route('**/*', (route) => route.fallback());
}

async function registerRouteArm(page: Page, arm: TransientRouteArm): Promise<void> {
  await ensurePassThroughRoute(page);
  rememberRouteArm(page, arm);
  try {
    await page.route(arm.urlPattern, arm.handler);
  } catch (error) {
    forgetRouteArm(page, arm);
    throw error;
  }
}

/** Removes network arms that were not consumed by the immediately following action. */
export async function clearUnusedRouteHandlers(page: Page): Promise<number> {
  const arms = pendingRouteArms.get(page);
  if (!arms) return 0;
  let cleaned = 0;
  for (const arm of [...arms]) {
    // Do not unroute a handler while its request is still being settled. Its
    // finally block owns cleanup in that case.
    if (arm.consumed && !arm.settled) continue;
    if (await unrouteArm(page, arm)) cleaned++;
  }
  return cleaned;
}

export type FailureMode = '500' | '503' | '404' | 'malformed' | 'offline' | 'connectionReset' | 'timeout';
const FAILURE_MODES = new Set<string>(['500', '503', '404', 'malformed', 'offline', 'connectionReset', 'timeout']);

/** Arms the next request matching `urlPattern` to fail in a specific way — call before the action
 * expected to trigger it, same pattern as `handleDialog`. One-shot: unroutes itself after firing.
 *
 * `500`/`503`/`404`/`malformed` fabricate a response; the real server never sees the request.
 * `offline`/`connectionReset` abort before any response reaches the server.
 * `timeout` is the exception: the request genuinely completes via `route.fetch()`, only the response is
 * hidden from the page — the shape most likely to expose an idempotency bug on retry.
 *
 * Page routes run before the context-level safety guard, and `route.continue()`/`route.fetch()` from a
 * page route send the request without ever reaching it. Pass-through therefore uses `route.fallback()`,
 * and `timeout` evaluates the safety policy itself before `route.fetch()`: a blocked request is aborted
 * as `timedout` without being sent, and reported through `onBlocked` like any other guard block. */
export async function simulateFailure(
  page: Page,
  urlPattern: string,
  mode: FailureMode,
  safety?: SafetyRequestOptions,
): Promise<void> {
  if (!FAILURE_MODES.has(mode)) {
    throw new Error(`simulateFailure: unknown mode "${mode}" — expected one of ${[...FAILURE_MODES].join(', ')}.`);
  }
  // Unroute happens *after* the route settles, not before — unrouting mid-flight (before fulfill/abort
  // resolves) makes Playwright treat the route as already handled and throw on the fulfill/abort call
  // that was actually meant to settle it.
  const handler = async (route: Route) => {
    if (arm.consumed) {
      await route.fallback();
      return;
    }
    arm.consumed = true;
    try {
      markSimulated(page.context(), route.request());
      switch (mode) {
        case '500':
        case '503':
        case '404':
          await route.fulfill({
            status: Number(mode),
            contentType: 'application/json',
            body: '{"error":"simulated failure"}',
          });
          break;
        case 'malformed':
          await route.fulfill({ status: 200, contentType: 'application/json', body: '{not valid json' });
          break;
        case 'offline':
          await route.abort('internetdisconnected');
          break;
        case 'connectionReset':
          await route.abort('connectionreset');
          break;
        case 'timeout': {
          const request = route.request();
          const decision = safety ? evaluateSafetyRequest(request.method(), request.url(), safety) : undefined;
          if (safety && decision?.blocked) {
            reportBlockedRequest(safety, request.method(), request.url(), decision);
          } else {
            // eslint-disable-next-line no-restricted-syntax -- the safety policy was evaluated just above
            await route.fetch();
          }
          await route.abort('timedout');
          break;
        }
      }
    } finally {
      arm.settled = true;
      await unrouteArm(page, arm);
    }
  };
  const arm: TransientRouteArm = { urlPattern, handler, consumed: false, settled: false };
  await registerRouteArm(page, arm);
}

/** Arms the next request matching a URL pattern to wait before continuing. This is intentionally
 * one-shot, so a broad pattern cannot slow every later flow in the session. After the delay the
 * request falls back to the context-level safety guard instead of being sent directly. */
export async function simulateLatency(page: Page, urlPattern: string, delayMs: number): Promise<void> {
  if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 60_000) {
    throw new Error('simulateLatency: delayMs must be a finite number between 0 and 60000.');
  }
  const handler = async (route: Route) => {
    if (arm.consumed) {
      await route.fallback();
      return;
    }
    arm.consumed = true;
    try {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await route.fallback();
    } finally {
      arm.settled = true;
      await unrouteArm(page, arm);
    }
  };
  const arm: TransientRouteArm = { urlPattern, handler, consumed: false, settled: false };
  await registerRouteArm(page, arm);
}

/** Toggles genuine context-wide offline: unlike `simulateFailure`'s `offline` mode, which fails
 * only the one armed request that matches its URL pattern, this drops network for every request on
 * every page in the context — new ones included — the same way a real dropped connection does. */
export async function setOffline(page: Page, offline: boolean): Promise<StepResult> {
  const context = page.context();
  if (offline) offlineUntil.set(context, Infinity);
  await context.setOffline(offline);
  if (!offline && offlineUntil.get(context) === Infinity) offlineUntil.set(context, Date.now());
  return toStepResult(page);
}

const API_REQUEST_BODY_PREVIEW_MAX_CHARS = 2000;
/** The longest redirect chain `apiRequest` follows; the same limit a browser applies. */
const API_REQUEST_MAX_REDIRECTS = 20;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** What the agent is shown of a response body: its beginning, with the size of the whole in bytes. Playwright has
 * already held the whole body by the time this runs and offers no way to cap it, so this only bounds what is returned. */
async function readBodyPreview(response: APIResponse): Promise<string> {
  try {
    const body = await response.body();
    const text = body.toString('utf8');
    return text.length > API_REQUEST_BODY_PREVIEW_MAX_CHARS
      ? `${text.slice(0, API_REQUEST_BODY_PREVIEW_MAX_CHARS)}... [truncated, ${body.length} bytes total]`
      : text;
  } catch {
    return '(could not read response body)';
  }
}

/** Sends a real request straight through Playwright's `APIRequestContext`, using the current
 * session's cookies — reaches the API layer directly instead of only what a rendered page happens
 * to link to. GET/HEAD only: `page.request` is a separate HTTP client that bypasses
 * `context.route()` entirely, so it evaluates the shared safety policy explicitly before sending
 * the request. Restricting this tool to read-only methods preserves its read-only contract while
 * URL block/allow rules still apply consistently with normal browser-driven requests. */
export async function apiRequest(
  page: Page,
  method: 'GET' | 'HEAD',
  url: string,
  headers?: Record<string, string>,
  safety?: SafetyRequestOptions,
): Promise<StepResult> {
  // The tool schema's enum is a request to the model, not an enforcement mechanism — a malformed
  // or non-conforming tool call still reaches this function directly, so the read-only restriction
  // that keeps this tool from bypassing the destructive-action guard has to be checked here too,
  // not just declared in JSON schema.
  if (method !== 'GET' && method !== 'HEAD') {
    throw new Error(
      `apiRequest: method must be GET or HEAD, got "${method}". This tool is read-only by design — it bypasses the safety guard, so it can't be used for mutating requests.`,
    );
  }
  // Redirects are followed here, one request at a time, so that each address they lead to is held to the same
  // policy as the first: a rule that only covered the URL the agent typed would be one `Location` header away from
  // useless. The agent's own headers go only to the origin it chose.
  let currentUrl = url;
  let redirects = 0;
  let response: APIResponse;
  for (;;) {
    if (safety) {
      const decision = evaluateSafetyRequest(method, currentUrl, safety);
      if (decision.blocked) {
        reportBlockedRequest(safety, method, currentUrl, decision);
        throw new Error(
          `apiRequest: blocked by safety policy: ${method} ${safePath(currentUrl)}${redirects > 0 ? ` (reached by redirect from ${safePath(url)})` : ''}`,
        );
      }
    }
    response = await page.request.fetch(currentUrl, {
      method,
      headers: new URL(currentUrl).origin === new URL(url).origin ? headers : undefined,
      maxRedirects: 0,
    });
    const location = response.headers()['location'];
    if (!REDIRECT_STATUSES.has(response.status()) || !location) break;
    redirects += 1;
    if (redirects > API_REQUEST_MAX_REDIRECTS) {
      throw new Error(`apiRequest: more than ${API_REQUEST_MAX_REDIRECTS} redirects from ${safePath(url)}`);
    }
    currentUrl = new URL(location, currentUrl).toString();
    assertOriginAllowed(safety?.originPolicy, currentUrl, 'apiRequest redirect');
  }
  const status = response.status();
  const contentType = response.headers()['content-type'] ?? '(unknown content type)';
  const bodyPreview = await readBodyPreview(response);
  const result = await toStepResult(page);
  return {
    ...result,
    snapshot: `${result.snapshot}\n\nAPI ${method} ${url} -> ${status} (${contentType})${redirects > 0 ? ` after ${redirects} redirect${redirects === 1 ? '' : 's'}, ending at ${currentUrl}` : ''}\n${bodyPreview}`,
  };
}
