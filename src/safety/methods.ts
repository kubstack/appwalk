/**
 * The methods HTTP defines as safe: they ask for something and change nothing. `QUERY` (RFC 10008) is a read that
 * carries its criteria in the request body. Every other method is treated as able to change data, including the ones
 * no list here could name (WebDAV's `MOVE`, a cache's `PURGE`, a method an application made up), so the rule is a
 * list of what passes, not of what is stopped. `TRACE`, safe too, is left out: it echoes the request back, headers
 * included, which no application flow needs.
 */
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS', 'QUERY']);

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.trim().toUpperCase());
}

const SAFE_METHOD_NAMES: readonly string[] = [...SAFE_METHODS];

/** The methods that pass without `allowDestructive`, as every message names them: "GET, HEAD, OPTIONS and QUERY". */
export const SAFE_METHODS_TEXT = `${SAFE_METHOD_NAMES.slice(0, -1).join(', ')} and ${SAFE_METHOD_NAMES.at(-1)}`;
