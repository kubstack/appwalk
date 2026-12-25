/**
 * The methods HTTP defines as safe: they ask for something and change nothing. Every other method is treated as
 * able to change data, including the ones no list here could name (WebDAV's `MOVE`, a cache's `PURGE`, a method an
 * application made up), so the rule is a list of what passes, not of what is stopped.
 */
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.trim().toUpperCase());
}

/** What the configuration panel and the docs call the methods that pass without `allowDestructive`. */
export const SAFE_METHOD_NAMES: readonly string[] = [...SAFE_METHODS];
