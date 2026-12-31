import { SAFE_METHODS } from './methods.js';

/** The policy for requests as plain data, so that a page can be given it too. */
export interface RequestRules {
  /** Patterns of addresses (sources of regular expressions) that always pass, and that never do. */
  allow: string[];
  block: string[];
  /** The only origins to load from; absent means any. */
  origins?: string[];
  /** The only methods that pass; absent means any. */
  methods?: string[];
}

interface RuleMatches {
  matchedAllowRule: boolean;
  matchedBlockRule: boolean;
}

/** A blocked request always says which part of the policy blocked it. */
export type BlockedDecision = RuleMatches & { blocked: true; reason: 'url' | 'method' | 'site' };
export type SafetyDecision = BlockedDecision | (RuleMatches & { blocked: false });

/** `*` is any text inside one path segment, `**` any text at all; every other character, `?` included, stands for itself. */
function globToSource(pattern: string): string {
  const segments = pattern
    .split('**')
    .map((segment) => segment.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '[^/]*'));
  return `^${segments.join('.*')}$`;
}

export const patternSources = (patterns: readonly string[] = []): string[] => patterns.map(globToSource);

export function requestRules(policy: {
  allow?: readonly string[];
  block?: readonly string[];
  origins?: ReadonlySet<string>;
  anyMethod: boolean;
}): RequestRules {
  return {
    allow: patternSources(policy.allow),
    block: patternSources(policy.block),
    ...(policy.origins ? { origins: [...policy.origins] } : {}),
    ...(policy.anyMethod ? {} : { methods: [...SAFE_METHODS] }),
  };
}

/**
 * What a rule is compared with: the address without its fragment, both without its query and with it. A rule such as
 * `https://app.test/**` + `/logout` then covers `/logout?next=/`, and one that names text of the query (`?id=*`,
 * `**action=delete**`) can still pick it out.
 *
 * Like `decideRequest`, it also runs inside a page, so it uses nothing from outside itself.
 */
export function matchesRule(url: string, sources: readonly string[]): boolean {
  if (sources.length === 0) return false;
  const addresses = [url];
  if (URL.canParse(url)) {
    const { origin, pathname, search } = new URL(url);
    addresses.splice(0, 1, `${origin}${pathname}`, `${origin}${pathname}${search}`);
  }
  return sources.some((source) => addresses.some((address) => new RegExp(source).test(address)));
}

/**
 * The one decision about a request. A WebSocket belongs to the site of its host, and an address inside the page itself
 * (`data:`, `blob:`) reaches no site at all.
 *
 * It also runs inside a page (`page-guard.ts`), which gets it as text, so it uses nothing from outside itself: `matches`
 * is always `matchesRule`.
 */
export function decideRequest(
  method: string,
  url: string,
  rules: RequestRules,
  matches: typeof matchesRule,
): SafetyDecision {
  const matchedAllowRule = matches(url, rules.allow);
  const matchedBlockRule = matches(url, rules.block);
  const matched = { matchedAllowRule, matchedBlockRule };
  if (matchedAllowRule) return { ...matched, blocked: false };
  if (matchedBlockRule) return { ...matched, blocked: true, reason: 'url' };
  if (rules.origins && /^(?:https?|wss?):/i.test(url)) {
    if (!rules.origins.includes(new URL(url.replace(/^ws/i, 'http')).origin))
      return { ...matched, blocked: true, reason: 'site' };
  }
  if (rules.methods && !rules.methods.includes(method.trim().toUpperCase()))
    return { ...matched, blocked: true, reason: 'method' };
  return { ...matched, blocked: false };
}
