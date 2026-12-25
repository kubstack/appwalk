import type { Page } from 'playwright';
import { canonicalFixtureUrl } from './fixture-url.js';
import type { ResponseFixture, ResponseFixtureInstallOptions } from './types.js';

/**
 * The fixture for the n-th request (1-based) of one method and URL. A request past the last captured
 * occurrence repeats the last one, so a poll that runs once more than during discovery stays stable;
 * a request inside the captured range whose own response was not captured gets none.
 */
export function selectFixture(
  fixtures: readonly ResponseFixture[],
  requestNumber: number,
): ResponseFixture | undefined {
  const numbered = fixtures.map((fixture, index) => ({ fixture, occurrence: fixture.occurrence ?? index + 1 }));
  const exact = numbered.find((item) => item.occurrence === requestNumber);
  if (exact) return exact.fixture;
  const last = numbered.reduce((best, item) => (item.occurrence > best.occurrence ? item : best));
  return requestNumber > last.occurrence ? last.fixture : undefined;
}

export async function installResponseFixtures(
  page: Page,
  fixtures: ResponseFixture[],
  options: ResponseFixtureInstallOptions = {},
): Promise<void> {
  // One sequence per method and exact URL: a fixture answers only the request it was captured from.
  const sequences = new Map<string, { fixtures: ResponseFixture[]; requests: number }>();
  const urls = new Set<string>();
  for (const fixture of fixtures) {
    const url = canonicalFixtureUrl(fixture.url);
    urls.add(url);
    const key = `${fixture.method} ${url}`;
    const sequence = sequences.get(key) ?? { fixtures: [], requests: 0 };
    sequence.fixtures.push(fixture);
    sequences.set(key, sequence);
  }
  if (sequences.size === 0) return;

  await page.route(
    (url) => urls.has(canonicalFixtureUrl(url.href)),
    async (route) => {
      const request = route.request();
      const sequence = sequences.get(`${request.method()} ${canonicalFixtureUrl(request.url())}`);
      // The n-th request for a URL gets the response captured as its n-th occurrence.
      const fixture = sequence && selectFixture(sequence.fixtures, (sequence.requests += 1));
      if (!fixture) {
        // Another method on a captured URL, or a request whose own response was not captured. Page routes run
        // before the context-level safety guard, so sending it with `continue()` would skip the guard;
        // `fallback()` hands it on so the guard still decides.
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: fixture.status,
        contentType: 'application/json',
        body: JSON.stringify(fixture.body),
      });
      options.onFixtureApplied?.(fixture, request.url());
    },
  );
}
