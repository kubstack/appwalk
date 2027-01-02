import { accountsOf, DEFAULT_ACCOUNT, type Accounts } from '../accounts.js';
import { PERSONAS } from '../agent/personas.js';
import type { AppwalkConfig, BrowserEngine, ProviderName, RunConfig } from '../config.js';
import type { SafetyConfig } from '../safety/guard.js';
import { normalizeOrigin } from '../safety/origin-policy.js';
import { addressKeysOf } from '../security/address-keys.js';
import type { AddressKeys } from '../security/address-parameters.js';
import type { RestoreCommand } from './restore-data.js';

/** Everything an execution is told, whoever tells it: the command line, a config file or a chat. */
export interface RunOptions {
  url: string;
  email?: string;
  password?: string;
  /** The page with the login form, when it is not found from `url`. */
  loginUrl?: string;
  output: string;
  maxSteps: number;
  maxConcurrentPersonas: number;
  model?: string;
  provider?: ProviderName;
  browserEngine: BrowserEngine;
  allowDestructive: boolean;
  /** Origins besides the target's own that `navigate` and `apiRequest` may reach, each written as a browser reports it. */
  allowOrigins: string[];
  /** The only origins, besides those above, that a page may load anything from. Absent: whatever it asks for. */
  loadOnlyFrom?: string[];
  /** URL rules given directly; they apply together with the ones in the file at `safetyConfigPath`. */
  safetyRules?: SafetyConfig;
  safetyConfigPath?: string;
  storageStatePath?: string;
  /** The named accounts of the config. The default account is `email`/`password`/`loginUrl`/`storageStatePath` above. */
  accounts: Accounts;
  /** The account this run signs in as; a run's own options carry that account's login in the fields above. */
  accountName: string;
  /** Directory of files the agent may upload; defaults to ./agent-inputs/uploads. */
  uploadsDir?: string;
  /** Puts the data of the application back before every flow, its replay and its test. */
  restoreData?: RestoreCommand;
  screenshots: boolean;
  trace: boolean;
  responseVariantMax?: number;
  responseFixtureMaxBytes?: number;
  personaName?: string;
  scope?: string;
  expectations: string[];
  runs?: RunConfig[];
}

/** What applies when nothing else is said. */
export function defaultRunOptions(): Omit<RunOptions, 'url'> {
  return {
    output: './appwalk-output',
    maxSteps: 25,
    maxConcurrentPersonas: 1,
    browserEngine: 'chromium',
    allowDestructive: false,
    allowOrigins: [],
    screenshots: false,
    trace: false,
    accounts: {},
    accountName: DEFAULT_ACCOUNT,
    expectations: [],
  };
}

/** The keys in the addresses that an execution was given: the one to test, and the login pages. */
export function addressKeysIn(options: Pick<RunOptions, 'url' | 'accounts' | 'loginUrl'>): AddressKeys {
  return addressKeysOf([options.url, ...Object.values(accountsOf(options)).map(({ loginUrl }) => loginUrl)]);
}

/** What a config sets, in the terms of a run. A setting the config leaves out is left out here too. `resolvePath` says
 * what a path written in the config is relative to. */
export function optionsFromConfig(config: AppwalkConfig, resolvePath: (path: string) => string): Partial<RunOptions> {
  const path = (value: string | undefined) => (value === undefined ? undefined : resolvePath(value));
  const { auth, safety, responses } = config;
  const settings: Partial<RunOptions> = {
    url: config.url,
    output: path(config.output),
    provider: config.provider,
    model: config.model,
    browserEngine: config.browser,
    personaName: config.persona,
    maxSteps: config.maxSteps,
    maxConcurrentPersonas: config.maxConcurrentPersonas,
    screenshots: config.screenshots,
    trace: config.trace,
    responseVariantMax: responses?.maxVariants,
    responseFixtureMaxBytes: responses?.maxFixtureBytes,
    email: auth?.email,
    password: auth?.password,
    loginUrl: auth?.loginUrl,
    storageStatePath: path(auth?.storageState),
    accounts: Object.fromEntries(
      Object.entries(config.accounts ?? {}).map(([name, account]) => [
        name,
        { ...account, storageState: path(account.storageState) },
      ]),
    ),
    allowDestructive: safety?.allowDestructive,
    allowOrigins: safety?.allowOrigins?.map(normalizeOrigin),
    loadOnlyFrom: safety?.loadOnlyFrom?.map(normalizeOrigin),
    safetyRules:
      safety?.allow || safety?.block || safety?.ignoreBlocked
        ? { allow: safety.allow, block: safety.block, ignoreBlocked: safety.ignoreBlocked }
        : undefined,
    safetyConfigPath: path(safety?.config),
    restoreData:
      config.restoreData === undefined ? undefined : { command: config.restoreData, directory: resolvePath('.') },
    uploadsDir: path(config.uploads?.dir),
    scope: config.scope,
    expectations: config.expect,
    runs: config.runs,
  };
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
}

/** The checks that need the whole of a run's options: they stop an execution before any run has started, not when a run
 * begins after the earlier ones have already used their budget. */
export function assertRunnable(options: RunOptions): void {
  assertKnownPersonas(options);
  assertExpectationScopes(options);
  if (options.restoreData && options.maxConcurrentPersonas > 1) {
    throw new Error(
      'restoreData needs the personas to go one after another: it would change the data under the ones still exploring. Leave maxConcurrentPersonas out, or set it to 1.',
    );
  }
}

function assertKnownPersonas(options: RunOptions): void {
  const names = [options.personaName, ...(options.runs ?? []).map((run) => run.persona)];
  const unknown = names.find((name) => name !== undefined && !Object.hasOwn(PERSONAS, name));
  if (unknown !== undefined) {
    throw new Error(`Unknown persona "${unknown}". Available: ${Object.keys(PERSONAS).join(', ')}`);
  }
}

/** Expectations describe what should hold within a scoped exploration, so each run that has some needs a scope: its
 * own, or the global one. A global `expect` is fine when every run that inherits it has a scope of its own. */
function assertExpectationScopes(options: RunOptions): void {
  const runs = options.runs?.length ? options.runs : [{ name: undefined, expect: undefined, scope: undefined }];
  for (const run of runs) {
    const expectations = run.expect ?? options.expectations;
    const scope = run.scope ?? options.scope;
    if (expectations.length === 0 || scope?.trim()) continue;
    const which = run.name ? `Run "${run.name}" has` : 'The run has';
    throw new Error(
      `${which} expectations but no scope. Pass --scope, or set scope globally or on that run: expectations describe what should hold within a scoped exploration.`,
    );
  }
}
