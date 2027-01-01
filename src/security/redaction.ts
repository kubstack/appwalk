import { anyCase, escapeRegExp } from '../regexp.js';
import { mapAddressParameters, type AddressKeys } from './address-parameters.js';
import { findCredentialReferences, REFERENCE_SOURCE } from './credential-references.js';
import { containsJsonWebToken, replaceJsonWebTokens } from './json-web-token.js';
import { stripTerminalControls } from './terminal-controls.js';

export const REDACTED_VALUE = '[REDACTED]';
/** The placeholder as an address writes it: a URL percent-encodes its brackets wherever it puts one. */
export const ENCODED_REDACTED_VALUE = encodeURIComponent(REDACTED_VALUE);

/** Whether text holds a value the redactor blanked, as plain text or inside an address. */
export function containsRedactedValue(text: string): boolean {
  return text.includes(REDACTED_VALUE) || text.includes(ENCODED_REDACTED_VALUE);
}
/** Distinct from REDACTED_VALUE so a truncated cycle is diagnosable as a shape problem in the
 * input, not mistaken for an ordinary redacted secret. */
const CIRCULAR_REFERENCE_VALUE = '[REDACTED: circular reference]';

export interface RedactOptions {
  /** Keep the values the agent gave a tool, so a stored step still says what it did. Secrets inside them are still blanked; replay does not read stored steps, see `toPersistedEntry`. */
  preserveToolInputs?: boolean;
  /** Keep path metadata needed to locate a user-supplied artifact, while still redacting its value if it matches a known secret. */
  preservePathFields?: boolean;
  /** Remove every query parameter from diagnostic URLs instead of only sensitive ones. */
  stripUrlQuery?: boolean;
}

const DEFAULT_OPTIONS: Required<RedactOptions> = {
  preserveToolInputs: false,
  preservePathFields: false,
  stripUrlQuery: false,
};

const SENSITIVE_KEY =
  /(?:^|[-_])(api[-_]?key|authorization|cookie|set[-_]?cookie|password|passwd|secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|storage(?:state)?|credential|client[-_]?secret|private[-_]?key|session(?:[-_]?id)?)(?:$|[-_])/i;
// A name that merely contains one of the first words is sensitive; the short names after the bar (`key`, `code`)
// are sensitive only as the whole name, because they also sit inside harmless ones (`keyword`, `zip_code`).
export const SENSITIVE_QUERY =
  /(api[-_]?key|authorization|cookie|password|passwd|secret|token|access_token|refresh_token|session|credential)|^(?:code|sig|signature|key|auth|jwt|otp|sid)$/i;
const BEARER_TOKEN = /(Bearer\s+)[^\s]+/i;
const BEARER_TOKEN_REPLACE = /(Bearer\s+)[^\s]+/gi;
const KEY_VALUE_SECRET =
  /\b(password|passwd|api[_-]?key|authorization|token|secret|client[_-]?secret)\s*[:=]\s*([^,\s}&]+)/i;
const KEY_VALUE_SECRET_REPLACE =
  /\b(password|passwd|api[_-]?key|authorization|token|secret|client[_-]?secret)\s*[:=]\s*([^,\s}&]+)/gi;
const ABSOLUTE_URL = /https?:\/\/[^\s"'<>]+/gi;
const RELATIVE_URL_WITH_QUERY = /(^|[\s(])((?:\/|\?)[^\s"'<>]*\?[^\s"'<>]+)/g;
const SENSITIVE_LOCATOR =
  /password|passwd|secret|token|authorization|api[-_ ]?key|card(?:[-_ ]?number)?|cvv|cvc|ssn|social[-_ ]?security/i;

function normalizeKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/** Whether a field, parameter or stored item of this name holds a secret, by any of the names the redactor knows. */
export function isSensitiveName(name: string): boolean {
  return isSensitiveKey(name) || SENSITIVE_QUERY.test(name);
}

function isSensitiveKey(key: string): boolean {
  return (
    SENSITIVE_KEY.test(key) ||
    /(?:token|secret|password|credential|authorization|cookie|apikey|privatekey|storage(state)?|sessionid)$/.test(
      normalizeKey(key),
    )
  );
}

function isAbsoluteUrl(value: string): boolean {
  return /^[a-z][a-z\d+.-]*:\/\//i.test(value);
}

const MIN_SECRET_LENGTH = 3;

/** A secret as it is written once it has been encoded: in a URL, in a form body (`+` for a space), and inside a
 * JSON string. The plain text alone would miss every request or error that carries it in one of those forms. */
function secretForms(secret: string): string[] {
  return [
    secret,
    encodeURIComponent(secret),
    new URLSearchParams({ s: secret }).toString().slice(2),
    JSON.stringify(secret).slice(1, -1),
  ];
}

/** Shorter pieces of an encoded secret could be part of any word. */
const MIN_ENCODED_LENGTH = 8;

/**
 * A secret inside a longer text that was encoded as base64, such as `name:password`: how its bytes are written depends
 * on where in a group of three they start. The characters it shares with its neighbours are left out.
 */
function base64Forms(secret: string): string[] {
  const bytes = Buffer.from(secret);
  const inside = [0, 1, 2].map((before) => {
    const encoded = Buffer.concat([Buffer.alloc(before), bytes]).toString('base64url');
    const own = Math.floor(((before + bytes.length) * 8) / 6);
    return encoded.slice(Math.ceil((before * 8) / 6), own);
  });
  const forms = [bytes.toString('base64url'), ...inside.filter((form) => form.length >= MIN_ENCODED_LENGTH)];
  return forms.flatMap((form) => [form, form.replaceAll('-', '+').replaceAll('_', '/')]);
}

/** A secret with the pattern that finds one written form of it. */
interface SecretForm {
  length: number;
  source: string;
}

/** Whether a value is a reference (`addressKeyReference`), which holds no secret and is needed to open the address. */
function isReference(value: string): boolean {
  return findCredentialReferences(value).length > 0;
}

/** A fragment without the parameters whose value is a reference. */
function withoutReferences(hash: string): string {
  return hash.replace(/[\w.-]+=([^&#]*)/g, (parameter, value: string) => (isReference(value) ? '' : parameter));
}

function redactUrlValue(value: string, options: RedactOptions): string {
  let blanked = false;
  const absolute = isAbsoluteUrl(value);
  if (!absolute && !/^(?:\/|\?)/.test(value)) return value;
  try {
    const parsed = new URL(value, 'https://redactor.invalid');
    if (options.stripUrlQuery && parsed.search) {
      parsed.search = '';
      blanked = true;
    } else {
      for (const name of [...parsed.searchParams.keys()]) {
        if (!SENSITIVE_QUERY.test(name) || isReference(parsed.searchParams.get(name)!)) continue;
        parsed.searchParams.set(name, REDACTED_VALUE);
        blanked = true;
      }
    }
    // A login written into the address is a secret whatever the query holds; the host and path stay readable.
    if (parsed.username || parsed.password) {
      if (parsed.username) parsed.username = REDACTED_VALUE;
      if (parsed.password) parsed.password = REDACTED_VALUE;
      blanked = true;
    }
    if (/(token|secret|auth|session|state)/i.test(withoutReferences(parsed.hash))) {
      parsed.hash = REDACTED_VALUE;
      blanked = true;
    }
    // Parsing rewrites an address (a slash at its end, a backslash turned round), so one without a secret stays as the
    // page wrote it.
    if (!blanked) return value;
    return absolute ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return value;
  }
}

/** `keyValueText` is off for a URL: its query is redacted by name in `redactUrlValue`, and the free-text
 * `key=value` pattern would also swallow every parameter that follows a sensitive one (`token=x&page=2`). */
function redactString(value: string, secrets: RegExp | undefined, options: RedactOptions, keyValueText = true): string {
  let result = secrets
    ? value.replace(secrets, (match, referenced: string | undefined) => (referenced ? match : REDACTED_VALUE))
    : value;

  result = replaceJsonWebTokens(
    result.replace(BEARER_TOKEN_REPLACE, (_match, prefix: string) => `${prefix}${REDACTED_VALUE}`),
    REDACTED_VALUE,
  );
  if (keyValueText) {
    result = result.replace(KEY_VALUE_SECRET_REPLACE, (match, key: string, held: string) =>
      isReference(held) ? match : `${key}=${REDACTED_VALUE}`,
    );
  }
  result = result.replace(ABSOLUTE_URL, (url) => redactUrlValue(url, options));
  result = result.replace(
    RELATIVE_URL_WITH_QUERY,
    (_match, prefix: string, url: string) => `${prefix}${redactUrlValue(url, options)}`,
  );
  // Only a string that is one URL token is parsed as a URL; parsing prose that happens to start with `/` or `?`
  // would percent-encode its spaces and quotes and drop its line breaks. URLs inside prose are handled above.
  if (!/\s/.test(result)) result = redactUrlValue(result, options);
  return stripTerminalControls(result);
}

function isToolInputSensitive(input: Record<string, unknown>): boolean {
  return typeof input.locator === 'string' && SENSITIVE_LOCATOR.test(input.locator);
}

export class Redactor {
  /** By the pattern, so that each form is kept once. */
  private readonly forms = new Map<string, SecretForm>();
  /** Matches every secret, the longest first, and before them a reference to a credential: a login called `user` must
   * not be blanked inside `{{credential:username}}`, which no longer holds it. */
  private pattern: RegExp | undefined;
  private inText: RegExp | undefined;
  private readonly addressKeys: AddressKeys[] = [];

  constructor(secrets: readonly (string | undefined)[] = []) {
    this.learn(secrets);
  }

  /** Adds secrets that become known while the program runs, such as the session a login created. Shorter than
   * three characters is ignored: blanking `ab` would damage every word that contains it. */
  learn(secrets: readonly (string | undefined)[]): void {
    this.add(secrets, (secret) => secretForms(secret).map((form) => [form, escapeRegExp(form)]));
  }

  /** Adds what a person signs in with. Unlike a token, it is also recognized in another letter case, as a page may show
   * it, and in base64, as a request may carry it. */
  learnPasswords(passwords: readonly (string | undefined)[]): void {
    // A letter outside ASCII is encoded differently in each case.
    const spellings = (password: string) => [password, password.toLowerCase(), password.toUpperCase()];
    this.add(passwords, (password) => [
      ...spellings(password)
        .flatMap(secretForms)
        .map((form): [string, string] => [form, anyCase(form)]),
      ...base64Forms(password).map((form): [string, string] => [form, escapeRegExp(form)]),
    ]);
  }

  private add(secrets: readonly (string | undefined)[], formsOf: (secret: string) => Array<[string, string]>): void {
    for (const secret of secrets) {
      if (secret === undefined || secret.length < MIN_SECRET_LENGTH) continue;
      for (const [{ length }, source] of formsOf(secret)) {
        if (length >= MIN_SECRET_LENGTH) this.forms.set(source, { length, source });
      }
    }
    if (this.forms.size === 0) return;
    const longestFirst = [...this.forms.values()].sort((left, right) => right.length - left.length);
    const sources = longestFirst.map(({ source }) => source).join('|');
    this.inText = new RegExp(sources);
    this.pattern = new RegExp(`${REFERENCE_SOURCE}|${sources}`, 'g');
  }

  /** Adds the keys in an address the user gave. They are blanked only as that parameter of an address, since one can be
   * an ordinary word. */
  learnAddressKeys(keys: AddressKeys): void {
    this.addressKeys.push(keys);
  }

  /** The text with only those keys blanked, for what shows the addresses as the user gave them. */
  withoutAddressKeys(text: string): string {
    return this.addressKeys.reduce(
      (left, keys) =>
        mapAddressParameters(left, (name, value) =>
          Object.hasOwn(keys, name) && keys[name] === value ? ENCODED_REDACTED_VALUE : undefined,
        ),
      text,
    );
  }

  /** Finds the secrets where a page shows them as text, for a picture, in which they cannot be replaced. */
  secretInText(): RegExp | undefined {
    return this.inText;
  }

  text(value: string, options: RedactOptions = {}): string {
    return this.redact(value, options) as string;
  }

  url(value: string, options: RedactOptions = {}): string {
    return redactUrlValue(redactString(this.withoutAddressKeys(value), this.pattern, options, false), options);
  }

  diagnosticUrl(value: string): string {
    return this.url(value, { stripUrlQuery: true });
  }

  hasSensitiveData(value: unknown, ancestors: Set<unknown> = new Set()): boolean {
    if (Array.isArray(value)) return value.some((item) => this.hasSensitiveData(item, ancestors));
    if (typeof value === 'string') {
      return (
        this.inText?.test(value) ||
        BEARER_TOKEN.test(value) ||
        containsJsonWebToken(value) ||
        KEY_VALUE_SECRET.test(value)
      );
    }
    if (!value || typeof value !== 'object') return false;
    if (ancestors.has(value)) return false;
    const nextAncestors = new Set(ancestors).add(value);
    return Object.entries(value).some(
      ([key, entry]) => isSensitiveKey(key) || this.hasSensitiveData(entry, nextAncestors),
    );
  }

  /**
   * `ancestors` guards against a circular or self-referential input (e.g. a raw DOM/Playwright
   * object accidentally handed to a caller that expects plain, serializable data) recursing
   * forever — every object on the current path is tracked, and re-encountering one short-circuits
   * with a placeholder instead of walking it again. A caller passing genuinely plain, JSON-shaped
   * data (the intended use) never touches this path at all.
   */
  redact(
    value: unknown,
    options: RedactOptions = {},
    key?: string,
    parentKey?: string,
    ancestors: Set<unknown> = new Set(),
  ): unknown {
    const resolved = { ...DEFAULT_OPTIONS, ...options };
    if (typeof value === 'string') return redactString(this.withoutAddressKeys(value), this.pattern, resolved);
    if (!value || typeof value !== 'object') return value;
    if (ancestors.has(value)) return CIRCULAR_REFERENCE_VALUE;
    const nextAncestors = new Set(ancestors).add(value);
    if (Array.isArray(value)) return value.map((item) => this.redact(item, resolved, undefined, key, nextAncestors));

    const object = value as Record<string, unknown>;
    const inputSensitive = key === 'input' && isToolInputSensitive(object);
    return Object.fromEntries(
      Object.entries(object).map(([entryKey, entryValue]) => {
        const isToolInput = key === 'input' || parentKey === 'input';
        const isToolValue = isToolInput && entryKey === 'value';
        const isToolFilePath = isToolInput && entryKey === 'filePaths';
        const isPathField = /path(?:s)?$/i.test(entryKey);
        if (isSensitiveKey(entryKey)) {
          if (resolved.preservePathFields && isPathField) {
            // Keep the path field available to the consumer; its nested/string value still goes
            // through the normal exact-secret and URL redaction rules below.
          } else if (resolved.preserveToolInputs && (isToolValue || isToolFilePath)) {
            if (isToolValue && inputSensitive) return [entryKey, REDACTED_VALUE];
          } else {
            return [entryKey, REDACTED_VALUE];
          }
        }
        if (isToolValue && !resolved.preserveToolInputs) return [entryKey, REDACTED_VALUE];
        if (isToolValue && inputSensitive) return [entryKey, REDACTED_VALUE];
        if (isToolFilePath && !resolved.preserveToolInputs) return [entryKey, REDACTED_VALUE];
        return [entryKey, this.redact(entryValue, resolved, entryKey, key, nextAncestors)];
      }),
    );
  }
}

export const defaultRedactor = new Redactor();

/** Compatibility helper for callers that only need the default log/artifact policy. */
export function redact(value: unknown, key?: string, parentKey?: string): unknown {
  return defaultRedactor.redact(value, {}, key, parentKey);
}
