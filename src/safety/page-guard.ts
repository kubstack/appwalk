import type { BrowserContext } from 'playwright';
import { decideRequest, matchesRule, type RequestRules } from './rules.js';

/** A request that a page did not send while it was being left. */
export interface UnsentRequest {
  method: string;
  url: string;
}

const REPORT = '__appwalkUnsent';

/**
 * Runs in every document before its own scripts, and gets everything it needs as arguments because it is passed as text.
 *
 * What it stops is kept in the storage of the tab: nothing a page says while it is being left reaches Appwalk any more,
 * so the next document of the same site says it.
 */
function guardDocument(
  report: string,
  rules: RequestRules,
  decide: typeof decideRequest,
  matches: typeof matchesRule,
): void {
  const page = window as unknown as Record<string, unknown>;
  const tell = page[report] as ((requests: string) => Promise<void>) | undefined;
  delete page[report];
  delete page.SharedWorker;
  delete page.fetchLater;

  // An object rather than functions: the TypeScript loader wraps a named function in a helper the page does not have.
  const guard = {
    leaving: false,
    handleEvent(event: Event) {
      this.leaving = event.type === 'pagehide';
      if (!this.leaving) this.tellUnsent();
    },
    tellUnsent() {
      try {
        const unsent = sessionStorage.getItem(report);
        if (unsent === null) return;
        sessionStorage.removeItem(report);
        void tell?.(unsent);
      } catch {
        // A document without a storage of its own has nothing kept in it either.
      }
    },
    stops(method: string, address: string | URL): boolean {
      if (!this.leaving) return false;
      const url = new URL(address, document.baseURI).href;
      if (!decide(method, url, rules, matches).blocked) return false;
      try {
        const unsent = JSON.parse(sessionStorage.getItem(report) ?? '[]') as UnsentRequest[];
        sessionStorage.setItem(report, JSON.stringify([...unsent, { method, url }]));
      } catch {
        // It is stopped all the same, only not reported.
      }
      return true;
    },
  };
  guard.tellUnsent();
  window.addEventListener('pagehide', guard, true);
  window.addEventListener('pageshow', guard, true);

  const { fetch } = window;
  const { sendBeacon } = Navigator.prototype;
  const { open, send } = XMLHttpRequest.prototype;
  const opened = new WeakMap<XMLHttpRequest, [string, string | URL]>();
  // Like a request that is stopped on its way: a beacon is taken over, a request fails.
  Object.assign(Navigator.prototype, {
    sendBeacon(this: Navigator, ...sent: Parameters<typeof sendBeacon>) {
      return guard.stops('POST', sent[0]) || sendBeacon.apply(this, sent);
    },
  });
  Object.assign(window, {
    fetch(...sent: Parameters<typeof fetch>) {
      const [target, settings] = sent;
      const request = target instanceof Request ? target : { method: 'GET', url: target };
      const stopped = guard.stops(settings?.method ?? request.method, request.url);
      return stopped ? Promise.reject(new TypeError('Failed to fetch')) : fetch(...sent);
    },
  });
  Object.assign(XMLHttpRequest.prototype, {
    open(this: XMLHttpRequest, ...sent: Parameters<typeof open>) {
      opened.set(this, [sent[0], sent[1]]);
      return open.apply(this, sent);
    },
    send(this: XMLHttpRequest, ...sent: Parameters<typeof send>) {
      const request = opened.get(this);
      if (request && guard.stops(...request)) return;
      send.apply(this, sent);
    },
  });
  // The way to count a visit that is older than beacons.
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: true,
    get,
    set(this: HTMLImageElement, address: string) {
      if (!guard.stops('GET', address)) set!.call(this, address);
    },
  });
}

/**
 * Holds the rules where Playwright's routes do not see the requests of a page: what is sent once the page is being left,
 * and what a worker shared by several pages sends. The first is stopped by the same decision as any other request, the
 * second by not offering such workers, which a page has to be able to do without.
 *
 * It holds for the scripts of an application, not against a page that sets out to get round it.
 */
export async function guardPages(
  context: BrowserContext,
  rules: RequestRules,
  onUnsent: (request: UnsentRequest) => void,
): Promise<void> {
  await context.exposeBinding(REPORT, (_source, unsent: unknown) => {
    for (const request of parseUnsent(unsent)) onUnsent(request);
  });
  const given = [JSON.stringify(REPORT), JSON.stringify(rules), String(decideRequest), String(matchesRule)];
  await context.addInitScript({ content: `(${String(guardDocument)})(${given.join(', ')});` });
}

/** The page wrote it, so it may hold anything. */
function parseUnsent(value: unknown): UnsentRequest[] {
  try {
    const requests = JSON.parse(String(value)) as UnsentRequest[];
    return requests.filter(({ method, url }) => typeof method === 'string' && URL.canParse(url));
  } catch {
    return [];
  }
}
