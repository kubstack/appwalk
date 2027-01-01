import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { DEFAULT_ACCOUNT, isValidAccountName, NOBODY } from './accounts.js';
import { isRecord } from './artifacts/validation-primitives.js';
import { SAFE_METHODS_TEXT } from './safety/methods.js';
import { normalizeOrigin } from './safety/origin-policy.js';
import { webUrlProblem } from './url.js';

/** The settings of `safety` that are lists of origins. */
const ORIGIN_LISTS = ['allowOrigins', 'loadOnlyFrom'] as const;

/** The settings of `safety` that are lists of address rules. */
const RULE_LISTS = ['allow', 'block', 'ignoreBlocked'] as const;

export type ProviderName = 'anthropic' | 'gemini' | 'ollama' | 'grok' | 'openai';
export type BrowserEngine = 'chromium' | 'firefox' | 'webkit';

export interface RunConfig {
  name: string;
  persona?: string;
  maxSteps?: number;
  scope?: string;
  expect?: string[];
  /** The account this run signs in as: a name under `accounts`, `default` (the global `auth`), or `nobody`. When omitted,
   * `default`, unless the persona explores signed out. */
  account?: string;
}

/** How one account signs in: a login, or a stored session (which wins when both are given). */
export interface AccountConfig {
  email?: string;
  password?: string;
  /** The page with the login form, where the way to it from `url` is not found. The run still starts at `url`. */
  loginUrl?: string;
  storageState?: string;
}

export interface AppwalkConfig {
  version: number;
  url?: string;
  output?: string;
  provider?: ProviderName;
  model?: string;
  /** Which Playwright engine drives the browser. Defaults to chromium when omitted. */
  browser?: BrowserEngine;
  persona?: string;
  maxSteps?: number;
  /** How many persona runs may explore concurrently. Defaults to 1 (sequential, the
   * historical behavior) — concurrency changes local resource usage (one Chromium process per
   * persona) and terminal output shape, so it's opt-in. */
  maxConcurrentPersonas?: number;
  screenshots?: boolean;
  trace?: boolean;
  responses?: {
    maxVariants?: number;
    maxFixtureBytes?: number;
  };
  /** The `default` account, used by every run that does not name another. */
  auth?: AccountConfig;
  /** Further accounts by name, for runs that must sign in as someone else. */
  accounts?: Record<string, AccountConfig>;
  safety?: {
    allowDestructive?: boolean;
    /** A JSON file with `allow`, `block` and `ignoreBlocked` rules, like the three below. */
    config?: string;
    /** Addresses that pass whatever their method. */
    allow?: string[];
    /** Addresses that never pass, unless an `allow` rule names them too. */
    block?: string[];
    /** Addresses that may stay blocked without keeping a flow from being confirmed. */
    ignoreBlocked?: string[];
    /** Origins besides the application's own that `navigate` and `apiRequest` may reach. */
    allowOrigins?: string[];
    loadOnlyFrom?: string[];
  };
  /** A command that puts the data of the application back. It runs before every flow, its replay and its test. */
  restoreData?: string;
  uploads?: {
    /** Directory of files the agent may upload. Defaults to ./agent-inputs/uploads. */
    dir?: string;
  };
  scope?: string;
  expect?: string[];
  runs?: RunConfig[];
}

/** A reference to an environment variable is a dollar sign, a name in braces; a doubled dollar sign writes the same
 * text literally. Anything else between the braces is a mistake, not text to pass on: a misspelt reference would
 * otherwise reach the run as it is. */
function expandEnv(value: string): string {
  return value.replace(/\$(\$)?\{([^}]*)\}/g, (_match, escaped: string | undefined, name: string) => {
    if (escaped) return '$' + '{' + name + '}';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(
        'An environment variable reference needs a name of letters, digits and _, got "' +
          name +
          '". Write a doubled dollar sign for literal text.',
      );
    }
    const replacement = process.env[name];
    if (replacement === undefined) throw new Error(`Environment variable ${name} is not set.`);
    return replacement;
  });
}

/** Replaces the references to environment variables in every text of a config. */
export function expandStrings(value: unknown): unknown {
  if (typeof value === 'string') return expandEnv(value);
  if (Array.isArray(value)) return value.map(expandStrings);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, expandStrings(entry)]));
  }
  return value;
}

/** The environment variable that holds each provider's API key; a provider that runs locally has none. */
export const PROVIDER_API_KEY_ENV: Record<ProviderName, string | undefined> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  grok: 'XAI_API_KEY',
  ollama: undefined,
};

/** The provider's API key from the environment, or undefined for a provider without one or an unset variable. */
export function providerApiKey(provider: ProviderName, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const variable = PROVIDER_API_KEY_ENV[provider];
  return variable ? env[variable] || undefined : undefined;
}

/** The one check that the selected provider's key is present, made before the execution starts. */
export function assertProviderApiKey(provider: ProviderName, env: NodeJS.ProcessEnv = process.env): void {
  const variable = PROVIDER_API_KEY_ENV[provider];
  if (variable && !providerApiKey(provider, env)) {
    throw new Error(`Set ${variable} before starting an exploration run.`);
  }
}

export function isProvider(value: unknown): value is ProviderName {
  return value === 'anthropic' || value === 'gemini' || value === 'ollama' || value === 'grok' || value === 'openai';
}

export function isBrowserEngine(value: unknown): value is BrowserEngine {
  return value === 'chromium' || value === 'firefox' || value === 'webkit';
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateStringList(value: unknown, label: string, path: string): void {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    throw new Error(`${label} must be a list of strings in ${path}.`);
  }
}

export function validateMaxSteps(value: unknown, label: string, path: string): void {
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new Error(`${label} must be a positive integer in ${path}.`);
  }
}

export function validateNonNegativeInteger(value: unknown, label: string, path: string): void {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new Error(`${label} must be a non-negative integer in ${path}.`);
  }
}

/** Checks that the parts of a login make one: the name and the password, and the page they belong to, if it is given. */
export function validateLogin({ email, password, loginUrl }: Record<string, unknown>, path: string): void {
  const hasEmail = email !== undefined;
  const hasPassword = password !== undefined;
  if (hasEmail !== hasPassword) {
    throw new Error(`email and password must be provided together in ${path}.`);
  }
  if (loginUrl === undefined) return;
  const problem = webUrlProblem(loginUrl);
  if (problem) throw new Error(`loginUrl ${problem} in ${path}.`);
  if (!hasEmail) throw new Error(`loginUrl needs an email and a password to sign in with in ${path}.`);
}

function assertConfigUrl(url: unknown, path: string): void {
  const problem = webUrlProblem(url);
  if (problem) throw new Error(`url ${problem} in ${path}.`);
}

/** Validates the flattened options after CLI values and YAML values have been merged. */
export function validateResolvedOptions(options: Record<string, unknown>, path = 'options'): void {
  assertConfigUrl(options.url, path);
  if (!isNonEmptyString(options.output)) throw new Error(`output must be a non-empty string in ${path}.`);
  if (!isProvider(options.provider))
    throw new Error(`provider must be one of anthropic, gemini, ollama, grok, or openai in ${path}.`);
  if (!isNonEmptyString(options.model)) throw new Error(`model must be a non-empty string in ${path}.`);
  if (options.browserEngine !== undefined && !isBrowserEngine(options.browserEngine)) {
    throw new Error(`browser must be one of chromium, firefox, or webkit in ${path}.`);
  }
  validateMaxSteps(options.maxSteps, 'maxSteps', path);
  if (options.maxConcurrentPersonas !== undefined) {
    validateMaxSteps(options.maxConcurrentPersonas, 'maxConcurrentPersonas', path);
  }

  for (const key of ['screenshots', 'trace', 'allowDestructive'] as const) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') {
      throw new Error(`${key} must be a boolean in ${path}.`);
    }
  }
  for (const key of [
    'email',
    'password',
    'storageStatePath',
    'safetyConfigPath',
    'uploadsDir',
    'scope',
    'personaName',
  ] as const) {
    if (options[key] !== undefined && !isNonEmptyString(options[key])) {
      throw new Error(`${key} must be a non-empty string in ${path}.`);
    }
  }
  validateLogin(options, path);
  if (options.responseVariantMax !== undefined) {
    validateNonNegativeInteger(options.responseVariantMax, 'responseVariantMax', path);
  }
  if (options.responseFixtureMaxBytes !== undefined) {
    validateNonNegativeInteger(options.responseFixtureMaxBytes, 'responseFixtureMaxBytes', path);
  }
  if (options.allowOrigins !== undefined) validateStringList(options.allowOrigins, 'allowOrigins', path);
  if (options.expectations !== undefined) validateStringList(options.expectations, 'expectations', path);
  if (options.flowSelection !== undefined) {
    if (
      !Array.isArray(options.flowSelection) ||
      options.flowSelection.some((id) => !Number.isInteger(id) || (id as number) < 1)
    ) {
      throw new Error(`flowSelection must contain positive integers in ${path}.`);
    }
  }
  if (options.logLevel !== undefined && !['quiet', 'normal', 'verbose', 'debug'].includes(options.logLevel as string)) {
    throw new Error(`logLevel must be quiet, normal, verbose, or debug in ${path}.`);
  }
}

function validateObject(value: unknown, label: string, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object in ${path}.`);
  }
  return value as Record<string, unknown>;
}

function validateKnownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  /** Keys an earlier version accepted, each with what to do instead. */
  removed: Readonly<Record<string, string>> = {},
): void {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (allowedKeys.has(key)) continue;
    const instead = removed[key];
    if (instead !== undefined) throw new Error(`Config key ${path}.${key} is no longer supported: ${instead}`);
    throw new Error(`Unknown config key ${path}.${key}.`);
  }
}

/** One account's sign-in settings: the same rules for the default `auth` and for every named account. */
function validateAccount(value: unknown, label: string, path: string): void {
  const account = validateObject(value, label, path);
  validateKnownKeys(account, ['email', 'password', 'loginUrl', 'storageState'], `${path}.${label}`);
  for (const key of ['email', 'password', 'storageState']) {
    if (account[key] !== undefined && !isNonEmptyString(account[key])) {
      throw new Error(`${label}.${key} must be a non-empty string in ${path}.`);
    }
  }
  validateLogin(account, `${path} ${label}`);
}

/** Everything a config file can set. */
export const CONFIG_KEYS = [
  'version',
  'url',
  'output',
  'provider',
  'model',
  'browser',
  'persona',
  'maxSteps',
  'maxConcurrentPersonas',
  'screenshots',
  'trace',
  'responses',
  'auth',
  'accounts',
  'safety',
  'restoreData',
  'uploads',
  'scope',
  'expect',
  'runs',
] as const satisfies ReadonlyArray<keyof AppwalkConfig>;

/** Checks settings in the form of the config file. `path` says where they came from, for the messages. */
export function validateConfig(value: unknown, path: string): AppwalkConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`Config must contain an object: ${path}`);
  const config = value as Record<string, unknown>;
  validateKnownKeys(config, CONFIG_KEYS, path);
  if (config.version !== 1) throw new Error(`Unsupported config version in ${path}. Expected version: 1.`);
  if (config.provider !== undefined && !isProvider(config.provider)) throw new Error(`Invalid provider in ${path}.`);
  if (config.model !== undefined && !isNonEmptyString(config.model))
    throw new Error(`model must be a non-empty string in ${path}.`);
  if (config.browser !== undefined && !isBrowserEngine(config.browser)) {
    throw new Error(`browser must be one of chromium, firefox, or webkit in ${path}.`);
  }
  if (config.persona !== undefined && !isNonEmptyString(config.persona))
    throw new Error(`persona must be a non-empty string in ${path}.`);
  if (config.url !== undefined) assertConfigUrl(config.url, path);
  if (config.output !== undefined && !isNonEmptyString(config.output))
    throw new Error(`output must be a non-empty string in ${path}.`);
  if (config.restoreData !== undefined && !isNonEmptyString(config.restoreData))
    throw new Error(`restoreData must be a command, written as one text, in ${path}.`);
  if (config.maxSteps !== undefined) validateMaxSteps(config.maxSteps, 'maxSteps', path);
  if (config.maxConcurrentPersonas !== undefined) {
    validateMaxSteps(config.maxConcurrentPersonas, 'maxConcurrentPersonas', path);
  }
  if (config.screenshots !== undefined && typeof config.screenshots !== 'boolean') {
    throw new Error(`screenshots must be a boolean in ${path}.`);
  }
  if (config.trace !== undefined && typeof config.trace !== 'boolean') {
    throw new Error(`trace must be a boolean in ${path}.`);
  }
  if (config.responses !== undefined) {
    const responses = validateObject(config.responses, 'responses', path);
    validateKnownKeys(responses, ['maxVariants', 'maxFixtureBytes'], `${path}.responses`);
    if (responses.maxVariants !== undefined)
      validateNonNegativeInteger(responses.maxVariants, 'responses.maxVariants', path);
    if (responses.maxFixtureBytes !== undefined)
      validateNonNegativeInteger(responses.maxFixtureBytes, 'responses.maxFixtureBytes', path);
  }
  if (config.scope !== undefined && !isNonEmptyString(config.scope))
    throw new Error(`scope must be a non-empty string in ${path}.`);
  if (config.auth !== undefined) {
    validateAccount(config.auth, 'auth', path);
  }
  const accountNames = new Set<string>([DEFAULT_ACCOUNT, NOBODY]);
  if (config.accounts !== undefined) {
    const accounts = validateObject(config.accounts, 'accounts', path);
    for (const [name, account] of Object.entries(accounts)) {
      if (name === DEFAULT_ACCOUNT) {
        throw new Error(`accounts.${name} is reserved in ${path}: the "auth" section defines the default account.`);
      }
      if (name === NOBODY) {
        throw new Error(`accounts.${name} is reserved in ${path}: it means a run without a login.`);
      }
      if (!isValidAccountName(name)) {
        throw new Error(
          `accounts.${name} is not a valid account name in ${path}: use lowercase letters, digits and underscores, starting with a letter.`,
        );
      }
      validateAccount(account, `accounts.${name}`, path);
      accountNames.add(name);
    }
  }
  if (config.safety !== undefined) {
    const safety = validateObject(config.safety, 'safety', path);
    validateKnownKeys(safety, ['allowDestructive', 'config', ...RULE_LISTS, ...ORIGIN_LISTS], `${path}.safety`, {
      blockMethods: `only ${SAFE_METHODS_TEXT} pass unless allowDestructive is true; allow a single address with a URL allow rule instead.`,
    });
    if (safety.allowDestructive !== undefined && typeof safety.allowDestructive !== 'boolean') {
      throw new Error(`safety.allowDestructive must be a boolean in ${path}.`);
    }
    for (const key of RULE_LISTS) {
      if (safety[key] !== undefined) validateStringList(safety[key], `safety.${key}`, path);
    }
    for (const key of ORIGIN_LISTS) {
      if (safety[key] === undefined) continue;
      validateStringList(safety[key], `safety.${key}`, path);
      for (const origin of safety[key] as string[]) {
        try {
          normalizeOrigin(origin);
        } catch (error) {
          throw new Error(`safety.${key} in ${path}: ${(error as Error).message}`, { cause: error });
        }
      }
    }
    if (safety.config !== undefined && !isNonEmptyString(safety.config)) {
      throw new Error(`safety.config must be a non-empty string in ${path}.`);
    }
  }
  if (config.uploads !== undefined) {
    const uploads = validateObject(config.uploads, 'uploads', path);
    validateKnownKeys(uploads, ['dir'], `${path}.uploads`);
    if (uploads.dir !== undefined && !isNonEmptyString(uploads.dir)) {
      throw new Error(`uploads.dir must be a non-empty string in ${path}.`);
    }
  }
  if (config.runs !== undefined) {
    const runs = config.runs;
    if (!Array.isArray(runs) || runs.some((run) => !run || typeof run !== 'object' || Array.isArray(run))) {
      throw new Error(`runs must be a list of run objects in ${path}.`);
    }
    for (const [index, run] of (runs as unknown[]).entries()) {
      const runConfig = run as Record<string, unknown>;
      validateKnownKeys(
        runConfig,
        ['name', 'persona', 'maxSteps', 'scope', 'expect', 'account'],
        `${path}.runs[${index}]`,
        Object.fromEntries(
          ['email', 'password', 'loginUrl', 'storageState'].map((key) => [
            key,
            'declare the login under accounts and name it in the run with "account".',
          ]),
        ),
      );
      if (!isNonEmptyString(runConfig.name)) throw new Error(`runs[${index}].name is required in ${path}.`);
      if (runConfig.persona !== undefined && !isNonEmptyString(runConfig.persona)) {
        throw new Error(`runs[${index}].persona must be a non-empty string in ${path}.`);
      }
      if (runConfig.maxSteps !== undefined) validateMaxSteps(runConfig.maxSteps, `runs[${index}].maxSteps`, path);
      if (runConfig.scope !== undefined && !isNonEmptyString(runConfig.scope)) {
        throw new Error(`runs[${index}].scope must be a non-empty string in ${path}.`);
      }
      if (runConfig.expect !== undefined) validateStringList(runConfig.expect, `runs[${index}].expect`, path);
      if (runConfig.account !== undefined) {
        if (!isNonEmptyString(runConfig.account) || !accountNames.has(runConfig.account)) {
          throw new Error(
            `runs[${index}].account must name an account declared under accounts (or "${DEFAULT_ACCOUNT}" or "${NOBODY}") in ${path}.`,
          );
        }
      }
    }
  }
  if (config.expect !== undefined) validateStringList(config.expect, 'expect', path);
  return config as unknown as AppwalkConfig;
}

export function loadAppwalkConfig(path: string): AppwalkConfig {
  return validateConfig(expandConfig(parse(readFileSync(path, 'utf-8'))), path);
}

/** Fills in the variables of the environment, except in the command that restores the data. The shell that runs it reads
 * them by itself. Filled in here, a password would end up in the generated tests. */
function expandConfig(parsed: unknown): unknown {
  if (!isRecord(parsed) || parsed.restoreData === undefined) return expandStrings(parsed);
  const { restoreData, ...rest } = parsed;
  return { ...(expandStrings(rest) as object), restoreData };
}
