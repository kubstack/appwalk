import { REDACTED_VALUE, SENSITIVE_QUERY } from '../../security/redaction.js';

export const GENERATED_FIXTURES_HELPER = `import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext } from 'playwright/test';

type ResponseFixture = {
  method: string;
  url: string;
  occurrence?: number;
  status: number;
  body: unknown;
};

type ResponsePatch = { path: string; value: unknown };
type VariantScenario = {
  base: string;
  sourceMethod?: string;
  sourceUrl: string;
  sourceOccurrence?: number;
  patches: ResponsePatch[];
};
type FixtureSequence = { fixtures: ResponseFixture[]; requests: number };

const REDACTED_VALUE = ${JSON.stringify(REDACTED_VALUE)};
const SENSITIVE_QUERY = new RegExp(${JSON.stringify(SENSITIVE_QUERY.source)}, 'i');

const fixtureDirectory = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// A captured URL was redacted (a sensitive query value is blanked and the query re-encoded); a live request
// URL was not. Both are reduced to this one form before they are compared.
function canonicalUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    for (const name of new Set(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY.test(name)) parsed.searchParams.set(name, REDACTED_VALUE);
    }
    if (parsed.search) parsed.search = parsed.searchParams.toString();
    return parsed.toString();
  } catch {
    return url;
  }
}

const FORBIDDEN_PATH_TOKENS = new Set(['__proto__', 'constructor', 'prototype']);

function parsePath(path: string): Array<string | number> | null {
  if (path === '$' || !path.startsWith('$')) return null;
  const tokens: Array<string | number> = [];
  let offset = 1;
  while (offset < path.length) {
    if (path[offset] === '.') {
      const match = /^\\.([A-Za-z_][A-Za-z0-9_-]*)/.exec(path.slice(offset));
      if (!match || FORBIDDEN_PATH_TOKENS.has(match[1]!)) return null;
      tokens.push(match[1]!);
      offset += match[0].length;
      continue;
    }
    if (path[offset] === '[') {
      const match = /^\\[(\\d+)\\]/.exec(path.slice(offset));
      if (!match) return null;
      tokens.push(Number(match[1]));
      offset += match[0].length;
      continue;
    }
    return null;
  }
  return tokens.length > 0 ? tokens : null;
}

// The container's own entry for the token: an array takes an index below its length, an object an own key.
function hasOwnEntry(container: object, token: string | number): boolean {
  if (Array.isArray(container)) return typeof token === 'number' && token < container.length;
  return typeof token === 'string' && Object.hasOwn(container, token);
}

function setExistingJsonPath(root: unknown, path: string, value: unknown): boolean {
  const tokens = parsePath(path);
  if (!tokens) return false;
  let current: unknown = root;
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const token = tokens[index]!;
    if (current === null || typeof current !== 'object' || !hasOwnEntry(current, token)) return false;
    current = (current as Record<string | number, unknown>)[token];
  }
  const last = tokens[tokens.length - 1]!;
  if (current === null || typeof current !== 'object' || !hasOwnEntry(current, last)) return false;
  (current as Record<string | number, unknown>)[last] = clone(value);
  return true;
}

export function loadScenario(name: string): ResponseFixture[] {
  const source = readJson<ResponseFixture[] | VariantScenario>(join(fixtureDirectory, name + '.json'));
  if (Array.isArray(source)) return source;
  const fixtures = readJson<ResponseFixture[]>(join(fixtureDirectory, source.base)).map((fixture) => ({ ...fixture, body: clone(fixture.body) }));
  const matches = fixtures.filter((fixture) => fixture.url === source.sourceUrl && (!source.sourceMethod || fixture.method === source.sourceMethod));
  const target = source.sourceOccurrence === undefined
    ? matches.length === 1 ? matches[0] : undefined
    : matches.find((fixture) => fixture.occurrence === source.sourceOccurrence);
  if (!target) throw new Error('Response variant could not locate its captured source response.');
  for (const patch of source.patches) {
    if (!setExistingJsonPath(target.body, patch.path, patch.value)) {
      throw new Error('Response variant patch could not be applied: ' + patch.path);
    }
  }
  return fixtures;
}

// The fixture for the n-th request (1-based) of one method and URL. A request past the last captured occurrence
// repeats the last one; a request inside the captured range whose own response was not captured gets none.
function selectFixture(fixtures: ResponseFixture[], requestNumber: number): ResponseFixture | undefined {
  const numbered = fixtures.map((fixture, index) => ({ fixture, occurrence: fixture.occurrence ?? index + 1 }));
  const exact = numbered.find((item) => item.occurrence === requestNumber);
  if (exact) return exact.fixture;
  const last = numbered.reduce((best, item) => (item.occurrence > best.occurrence ? item : best));
  return requestNumber > last.occurrence ? last.fixture : undefined;
}

export async function installFixtures(context: BrowserContext, fixtures: ResponseFixture[]): Promise<void> {
  // One sequence per method and exact URL: a fixture answers only the request it was captured from.
  const sequences = new Map<string, FixtureSequence>();
  const urls = new Set<string>();
  for (const fixture of fixtures) {
    const url = canonicalUrl(fixture.url);
    urls.add(url);
    const key = fixture.method + ' ' + url;
    const sequence = sequences.get(key) ?? { fixtures: [], requests: 0 };
    sequence.fixtures.push(fixture);
    sequences.set(key, sequence);
  }
  if (sequences.size === 0) return;
  await context.route((url) => urls.has(canonicalUrl(url.href)), async (route) => {
    const sequence = sequences.get(route.request().method() + ' ' + canonicalUrl(route.request().url()));
    const fixture = sequence && selectFixture(sequence.fixtures, ++sequence.requests);
    if (!fixture) {
      await route.continue();
      return;
    }
    await route.fulfill({ status: fixture.status, contentType: 'application/json', body: JSON.stringify(fixture.body) });
  });
}
`;
