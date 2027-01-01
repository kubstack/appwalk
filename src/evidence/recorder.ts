import type { BrowserContext, ConsoleMessage, Page, Request } from 'playwright';
import { isSimulatedRequest } from '../browser/network-simulation.js';
import { type Logger } from '../logging/logger.js';
import { defaultRedactor, type Redactor } from '../security/redaction.js';

/**
 * The most characters kept of one console message, page error or WebSocket frame. The page writes these as freely as
 * it likes, and a single record over the evidence reader's line limit makes the whole log unreadable to `generate`.
 */
export const MAX_CAPTURED_TEXT_CHARS = 20_000;

/** The largest JSON body kept, in bytes. A list of several megabytes that a page loads again and again would fill the
 * evidence of a whole walk, and nothing that reads it needs an answer this long. */
export const MAX_CAPTURED_BODY_BYTES = 1_000_000;

/** Applied to text that has already been redacted, never before: a cut through a secret would keep half of it. */
function clipCapturedText(text: string): string {
  if (text.length <= MAX_CAPTURED_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_CAPTURED_TEXT_CHARS)}… [truncated, ${text.length} characters in all]`;
}

/** Chromium's console line for a request that failed: a response with an error status, or none at all (Firefox and
 * WebKit do not log one). */
const BROWSER_FAILED_LOAD_LINE =
  /^Failed to load resource: (?:the server responded with a status of \d{3}\b|net::ERR_)/;
/** The request types a page's own scripts start, in Playwright's naming. */
const SCRIPT_RESOURCE_TYPES = new Set(['fetch', 'xhr', 'eventsource']);

export interface NetworkEntry {
  method: string;
  url: string;
  status?: number;
  /** Parsed JSON response body — only populated when content-type is application/json, and only once the async read settles (see waitForPendingBodies). */
  body?: unknown;
  /** True when the body read exceeded the configured timeout and the entry was finalized without a body. */
  bodyReadTimedOut?: boolean;
  /** True when the body is larger than `MAX_CAPTURED_BODY_BYTES`, so it was not kept. */
  bodyTooLarge?: boolean;
  /** True when Appwalk's `simulateFailure` fabricated this response; the application never sent it. */
  simulated?: boolean;
  /** True when the page's own scripts made the request (fetch, XHR, EventSource), as opposed to a navigation or an
   * asset the document loads. */
  fromScript?: boolean;
  /** True when a page of another site made the request, and not to the application. */
  foreignPage?: boolean;
}

export interface ConsoleEntry {
  type: string;
  text: string;
}

export interface WebSocketFrameEntry {
  url: string;
  direction: 'sent' | 'received';
  /** Binary frames are summarized rather than serialized raw, to stay JSON-safe in evidence.jsonl. */
  payload: string;
}

export type RuntimeErrorKind = 'console_error' | 'page_error' | 'request_failed' | 'http_error' | 'page_crash';

export interface RuntimeErrorEntry {
  kind: RuntimeErrorKind;
  message: string;
  method?: string;
  url?: string;
  status?: number;
  /** True when the browser error is a direct side effect of Appwalk's safety guard. */
  safetyRelated?: boolean;
  /** True when the browser cancelled a request as part of normal navigation or page teardown. */
  lifecycle?: boolean;
  /** True when the failure was staged by Appwalk's own `simulateFailure` or `setOffline`, or is the browser's report
   * of one. An uncaught error the application raises in response is its own and is not marked. */
  simulated?: boolean;
  /** True when the error arose on a page of another site, such as one that a link of the application opened. */
  foreignPage?: boolean;
}

export interface EvidenceRecorderOptions {
  /** Maximum time to wait for an individual JSON response body before leaving it unset. */
  bodyReadTimeoutMs?: number;
  /** Shared redaction policy applied while browser evidence is collected. */
  redactor?: Redactor;
  /** Whether an address belongs to another site than the application. Without it every page counts as its own. */
  isForeignSite?: (url: string) => boolean;
}

const DEFAULT_BODY_READ_TIMEOUT_MS = 5_000;

/**
 * Attaches to a browser context and keeps a running log of network + console activity across
 * every page in it — a new tab opened via `openTab`, or one the target app opens itself, is
 * covered automatically without any reattachment.
 * - `network`/`consoleLog`: read non-destructively at any time (used by the loop's success heuristic).
 * - `drain()`: a separate, cumulative cursor for per-step evidence capture — the two don't interfere.
 */
export class EvidenceRecorder {
  readonly network: NetworkEntry[] = [];
  readonly consoleLog: ConsoleEntry[] = [];
  readonly runtimeErrors: RuntimeErrorEntry[] = [];
  readonly webSocketFrames: WebSocketFrameEntry[] = [];

  private drainedNetwork = 0;
  private drainedConsole = 0;
  private drainedRuntimeErrors = 0;
  private drainedWebSocketFrames = 0;
  private pendingBodyReads: Promise<void>[] = [];
  private readonly pendingSafetyBlocks = new Map<string, number>();
  private safetyBlocksSeen = 0;
  private lastSafetyBlockAt = 0;
  private readonly bodyReadTimeoutMs: number;
  private readonly redactor: Redactor;
  private readonly isForeignSite: (url: string) => boolean;
  /** The requests that a page of another site sent, and not to the application. Decided when a request is sent: by the
   * time it ends, the page can be at another address. */
  private readonly foreignRequests = new WeakSet<Request>();
  // A same-context page switch (openTab, switchTab) is already covered by the constructor's
  // attachment; only a genuinely different context (openInNewTab, reopenBrowser both create one)
  // needs a fresh attachment. Tracking which contexts are already attached keeps `reattach` safe
  // to call on every activePage switch without double-counting a single event twice.
  private readonly attachedContexts = new WeakSet<BrowserContext>();

  constructor(
    context: BrowserContext,
    private readonly logger?: Logger,
    options: EvidenceRecorderOptions = {},
  ) {
    this.bodyReadTimeoutMs = Math.max(0, options.bodyReadTimeoutMs ?? DEFAULT_BODY_READ_TIMEOUT_MS);
    this.redactor = options.redactor ?? defaultRedactor;
    this.isForeignSite = options.isForeignSite ?? (() => false);
    this.attach(context);
  }

  /** Attaches to the active page's context — a no-op if that context is already covered (the
   * common case: openTab/switchTab stay within the same context as the constructor's). Only a
   * page that landed in a genuinely new context (openInNewTab, reopenBrowser) causes real work
   * here. */
  reattach(page: Page): void {
    this.attach(page.context());
  }

  /** Associates the next failed browser request with an intentional safety abort. */
  markSafetyBlocked(request: { method: string; url: string }): void {
    const key = this.requestKey(request.method, request.url);
    this.pendingSafetyBlocks.set(key, (this.pendingSafetyBlocks.get(key) ?? 0) + 1);
    this.safetyBlocksSeen += 1;
    this.lastSafetyBlockAt = Date.now();
  }

  /** Records a renderer-process crash as its own diagnosable kind, distinct from every other
   * failure that can follow one — `page.on('crash')` is page-scoped (there is no context-level
   * equivalent), so the caller attaches it directly rather than through `attach()`. */
  recordCrash(url?: string): void {
    this.runtimeErrors.push({
      kind: 'page_crash',
      message: "The page's renderer process crashed.",
      url: url ? this.redactor.diagnosticUrl(url) : undefined,
      ...this.foreignMark(url),
    });
    this.logger?.debug('browser.page_crash', "The page's renderer process crashed", { url });
  }

  /** Records one WebSocket frame — the caller (`attachWebSocketCapture` in orchestrate.ts) owns
   * the actual `page.on('websocket')` wiring, the same split as `recordCrash`, since `websocket`
   * is page-scoped with no context-level equivalent either. */
  recordWebSocketFrame(entry: WebSocketFrameEntry): void {
    this.webSocketFrames.push({
      ...entry,
      url: this.redactor.url(entry.url),
      payload: clipCapturedText(this.redactor.text(entry.payload)),
    });
  }

  private consumeSafetyBlock(request: { method: string; url: string }): boolean {
    const key = this.requestKey(request.method, request.url);
    const count = this.pendingSafetyBlocks.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) this.pendingSafetyBlocks.delete(key);
    else this.pendingSafetyBlocks.set(key, count - 1);
    return true;
  }

  private foreignMark(pageUrl: string | undefined): { foreignPage?: true } {
    return pageUrl !== undefined && this.isForeignSite(pageUrl) ? { foreignPage: true } : {};
  }

  private attach(context: BrowserContext): void {
    if (this.attachedContexts.has(context)) return;
    this.attachedContexts.add(context);

    context.on('request', (request) => {
      // A request to the application says something about it whoever sends it, such as the way back from a payment page.
      if (!this.isForeignSite(request.url())) return;
      const sender = senderUrl(request);
      if (sender !== undefined && this.isForeignSite(sender)) this.foreignRequests.add(request);
    });

    context.on('response', (response) => {
      const simulated = isSimulatedRequest(context, response.request());
      const fromScript = SCRIPT_RESOURCE_TYPES.has(response.request().resourceType());
      const foreign = this.foreignRequests.has(response.request()) ? { foreignPage: true } : {};
      const entry: NetworkEntry = {
        method: response.request().method(),
        url: this.redactor.url(response.url()),
        status: response.status(),
        ...(simulated ? { simulated } : {}),
        ...(fromScript ? { fromScript } : {}),
        ...foreign,
      };
      this.network.push(entry); // pushed synchronously — preserves arrival order

      if (response.status() >= 500) {
        const error: RuntimeErrorEntry = {
          kind: 'http_error',
          message: this.redactor.text(`HTTP ${response.status()} response`),
          method: response.request().method(),
          url: this.redactor.diagnosticUrl(response.url()),
          status: response.status(),
          ...(simulated ? { simulated } : {}),
          ...foreign,
        };
        this.runtimeErrors.push(error);
      }

      const contentType = response.headers()['content-type'] ?? '';
      if (contentType.includes('application/json')) {
        this.pendingBodyReads.push(this.readJsonBody(response, entry));
      }
    });

    context.on('console', (msg: ConsoleMessage) => {
      const text = clipCapturedText(this.redactor.text(msg.text()));
      this.consoleLog.push({ type: msg.type(), text });
      // The browser logs every failed request this way, on any site. The request itself is recorded, with its address
      // (a 5xx as an http_error, one with no response as request_failed), so the line is kept in the console log only.
      if (msg.type() === 'error' && !BROWSER_FAILED_LOAD_LINE.test(msg.text())) {
        this.runtimeErrors.push({
          kind: 'console_error',
          message: text,
          safetyRelated: this.isSafetyRelatedBrowserError(msg.text()),
          ...this.foreignMark(msg.page()?.url() ?? msg.worker()?.url()),
        });
      }
      this.logger?.debug('browser.console', 'Page console message', { type: msg.type(), text });
    });
    // Context-level equivalent of page.on("pageerror") — the same uncaught-exception signal,
    // aggregated across every page in the context instead of bound to just one.
    context.on('weberror', (webError) => {
      const error = webError.error();
      this.runtimeErrors.push({
        kind: 'page_error',
        message: clipCapturedText(this.redactor.text(error.message)),
        // An app that does not catch the rejected fetch of a blocked request reports it as an uncaught error.
        safetyRelated: this.isSafetyRelatedBrowserError(error.message),
        ...this.foreignMark(webError.page()?.url()),
      });
      this.logger?.debug('browser.page_error', 'Page JavaScript error', { error: error.message });
    });
    context.on('requestfailed', (request) => {
      const safetyRelated = this.consumeSafetyBlock({ method: request.method(), url: request.url() });
      const message = request.failure()?.errorText ?? 'Request failed';
      const lifecycle = isLifecycleRequestFailure(message);
      const simulated = isSimulatedRequest(context, request, message);
      this.runtimeErrors.push({
        kind: 'request_failed',
        message: this.redactor.text(message),
        method: request.method(),
        url: this.redactor.diagnosticUrl(request.url()),
        safetyRelated,
        lifecycle,
        ...(simulated ? { simulated } : {}),
        ...(this.foreignRequests.has(request) ? { foreignPage: true } : {}),
      });
      this.logger?.debug(
        lifecycle ? 'browser.lifecycle_noise' : 'browser.request_failed',
        lifecycle ? 'Browser cancelled a request during navigation or cleanup' : 'Browser request failed',
        {
          method: request.method(),
          url: request.url(),
          error: message,
          lifecycle,
        },
      );
    });
  }

  private async readJsonBody(
    response: { body: () => Promise<Buffer>; url: () => string },
    entry: NetworkEntry,
  ): Promise<void> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let finalized = false;
    try {
      await new Promise<void>((resolve) => {
        timeoutId = setTimeout(() => {
          if (finalized) return;
          finalized = true;
          timedOut = true;
          entry.bodyReadTimedOut = true;
          resolve();
        }, this.bodyReadTimeoutMs);
        try {
          response
            .body()
            .then((body) => {
              if (finalized) return;
              // Both mutate the already-pushed entry, order unaffected.
              if (body.length > MAX_CAPTURED_BODY_BYTES) entry.bodyTooLarge = true;
              else entry.body = this.redactor.redact(JSON.parse(body.toString('utf8')) as unknown);
              finalized = true;
              resolve();
            })
            .catch(() => {
              if (finalized) return;
              finalized = true;
              resolve();
            });
        } catch {
          // Not actually available (redirected, empty, malformed despite the header) — leave unset.
          finalized = true;
          resolve();
        }
      });
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
    if (timedOut) {
      this.logger?.debug('evidence.body_read_timeout', 'JSON response body was not available before cleanup', {
        url: this.redactor.diagnosticUrl(response.url()),
        timeoutMs: this.bodyReadTimeoutMs,
      });
    }
  }

  /** A console or page error that reads as a failed network request, shortly after the guard blocked one. */
  private isSafetyRelatedBrowserError(message: string): boolean {
    if (this.safetyBlocksSeen === 0) return false;
    const isNetworkFailure = /Failed to fetch|NetworkError|Load failed/i.test(message);
    return isNetworkFailure && Date.now() - this.lastSafetyBlockAt <= 2000;
  }

  /** Waits for any in-flight JSON body reads to settle. Call before relying on `.body` being populated everywhere it can be (e.g. before diffing two runs). */
  async waitForPendingBodies(): Promise<void> {
    const pending = this.pendingBodyReads.splice(0);
    if (pending.length === 0) return;
    this.logger?.debug('evidence.body_reads_wait_started', 'Finalizing captured response bodies', {
      pending: pending.length,
    });
    await Promise.allSettled(pending);
    this.logger?.debug('evidence.body_reads_finalized', 'Captured response bodies finalized', {
      pending: pending.length,
    });
  }

  drain(): {
    network: NetworkEntry[];
    console: ConsoleEntry[];
    runtimeErrors: RuntimeErrorEntry[];
    webSocketFrames: WebSocketFrameEntry[];
  } {
    const network = this.network.slice(this.drainedNetwork);
    const consoleEntries = this.consoleLog.slice(this.drainedConsole);
    const runtimeErrors = this.runtimeErrors.slice(this.drainedRuntimeErrors);
    const webSocketFrames = this.webSocketFrames.slice(this.drainedWebSocketFrames);
    this.drainedNetwork = this.network.length;
    this.drainedConsole = this.consoleLog.length;
    this.drainedRuntimeErrors = this.runtimeErrors.length;
    this.drainedWebSocketFrames = this.webSocketFrames.length;
    return { network, console: consoleEntries, runtimeErrors, webSocketFrames };
  }

  private requestKey(method: string, url: string): string {
    return `${method.toUpperCase()} ${this.redactor.diagnosticUrl(url)}`;
  }
}

/** The address of the page that sent a request, or of its service worker. Undefined while a new tab opens: the page that
 * opened the tab sent that request. A page embedded in another one is a part of it. */
function senderUrl(request: Request): string | undefined {
  const worker = request.serviceWorker();
  if (worker) return worker.url();
  try {
    return request.frame().page().url();
  } catch {
    return undefined;
  }
}

function isLifecycleRequestFailure(message: string): boolean {
  return /ERR_ABORTED|ERR_CANCELED|ERR_CANCELLED|ERR_ABORT/i.test(message);
}
