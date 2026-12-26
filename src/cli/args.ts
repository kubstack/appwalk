import {
  loadAppwalkConfig,
  type AppwalkConfig,
  validateResolvedOptions,
  type BrowserEngine,
  type RunConfig,
  type ProviderName,
} from '../config.js';
import { dirname, resolve } from 'node:path';
import type { LogLevel } from '../logging/logger.js';
import { EXIT_CODES } from '../exit-codes.js';
import { PERSONAS } from '../agent/personas.js';
import { normalizeOrigin } from '../safety/origin-policy.js';
import { DEFAULT_ACCOUNT, type Accounts } from '../accounts.js';
import packageJson from '../../package.json' with { type: 'json' };
import { findOption, usageText, type Command, type OptionSpec } from './options.js';
import { SAFE_METHODS_TEXT } from '../safety/methods.js';

const DEFAULT_OUTPUT_DIR = './appwalk-output';
const DEFAULT_MAX_STEPS = 25;
const DEFAULT_MAX_CONCURRENT_PERSONAS = 1;

export interface CliArgs {
  command: Command;
  url: string;
  email?: string;
  password?: string;
  output: string;
  maxSteps: number;
  maxConcurrentPersonas: number;
  model?: string;
  provider?: ProviderName;
  browserEngine: BrowserEngine;
  allowDestructive: boolean;
  /** Origins besides the target's own that `navigate` and `apiRequest` may reach, each written as a browser reports it. */
  allowOrigins: string[];
  safetyConfigPath?: string;
  storageStatePath?: string;
  /** The named accounts of the config. The default account is `email`/`password`/`storageStatePath` above. */
  accounts: Accounts;
  /** The account this run signs in as; a run's own `CliArgs` carry that account's login in the fields above. */
  accountName: string;
  /** Directory of files the agent may upload; defaults to ./agent-inputs/uploads. */
  uploadsDir?: string;
  screenshots: boolean;
  trace: boolean;
  responseVariantMax?: number;
  responseFixtureMaxBytes?: number;
  personaName?: string;
  scope?: string;
  expectations: string[];
  flowSelection?: number[];
  configPath?: string;
  runs?: RunConfig[];
  cliSpecified: Set<string>;
  logLevel: LogLevel;
}

function printUsage(error?: string, command?: Command): never {
  if (error) console.error(error);
  console.error(usageText(command));
  process.exit(EXIT_CODES.executionError);
}

/** What was asked for rather than done wrong: said on stdout, and the command succeeds. */
function printAndExit(text: string): never {
  process.stdout.write(`${text}\n`);
  process.exit(EXIT_CODES.success);
}

function appwalkVersion(): string {
  return (packageJson as { version: string }).version;
}

/** The text of a value for an option that takes one, or the error saying why it cannot be taken. */
function valueFor(option: OptionSpec, flag: string, raw: string | undefined): unknown {
  if (raw === undefined) throw new Error(`${flag} requires a value.`);
  // A value that is itself an option means the value was left out: `--scope --verbose`.
  if (findOption(raw) || HELP_FLAGS.has(raw) || VERSION_FLAGS.has(raw)) {
    throw new Error(`${flag} requires a value, but the next argument is the option "${raw}".`);
  }
  if (raw === '') throw new Error(`Option "${flag}" needs a value that is not empty.`);
  if (option.kind === 'integer') {
    if (!/^\d+$/.test(raw)) throw new Error(`Option "${flag}" needs a whole number, got "${raw}".`);
    return Number(raw);
  }
  return option.read ? option.read(raw) : raw;
}

const HELP_FLAGS = new Set(['-h', '--help']);
const VERSION_FLAGS = new Set(['-V', '--version']);

export function parseArgs(argv: string[]): CliArgs {
  const [first, ...rest] = argv;
  if (first !== undefined && HELP_FLAGS.has(first)) printAndExit(usageText());
  if (first !== undefined && VERSION_FLAGS.has(first)) printAndExit(appwalkVersion());
  if (first === 'test') {
    printUsage("The 'test' command is reserved for running generated tests. Use 'run' for the full Appwalk workflow.");
  }
  if (first !== 'explore' && first !== 'generate' && first !== 'run') return printUsage();
  const command: Command = first;
  if (rest.some((token) => HELP_FLAGS.has(token))) printAndExit(usageText(command));

  const args: CliArgs = {
    command,
    url: '',
    output: DEFAULT_OUTPUT_DIR,
    maxSteps: DEFAULT_MAX_STEPS,
    maxConcurrentPersonas: DEFAULT_MAX_CONCURRENT_PERSONAS,
    browserEngine: 'chromium',
    allowDestructive: false,
    allowOrigins: [],
    screenshots: false,
    trace: false,
    accounts: {},
    accountName: DEFAULT_ACCOUNT,
    expectations: [],
    cliSpecified: new Set<string>(),
    logLevel: 'normal',
  };
  const fields = args as unknown as Record<string, unknown>;
  const positionals: string[] = [];
  /** Which spelling gave each field, to say "more than once" and to refuse `--quiet --debug`. */
  const givenAs = new Map<string, string>();

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]!;
    if (!token.startsWith('-') || token === '-') {
      positionals.push(token);
      continue;
    }
    // `--max-steps=5` is `--max-steps 5`.
    const equals = token.startsWith('--') ? token.indexOf('=') : -1;
    const flag = equals > 0 ? token.slice(0, equals) : token;
    const inline = equals > 0 ? token.slice(equals + 1) : undefined;
    const option = findOption(flag);
    if (!option) {
      if (flag === '--block-methods') {
        return printUsage(
          `Option "--block-methods" is no longer supported: only ${SAFE_METHODS_TEXT} pass unless --allow-destructive is set; allow a single address with a URL allow rule instead.`,
        );
      }
      return printUsage(`Unknown option "${flag}".`, command);
    }
    if (!option.commands.includes(command)) {
      return printUsage(`Option "${flag}" does not apply to '${command}'.`, command);
    }
    if (!option.repeatable) {
      const earlier = givenAs.get(option.key);
      if (earlier !== undefined) {
        return printUsage(
          earlier === flag
            ? `Option "${flag}" was specified more than once.`
            : `Options "${earlier}" and "${flag}" cannot be combined.`,
          command,
        );
      }
      givenAs.set(option.key, flag);
    }
    let value: unknown;
    if (option.kind === 'flag') {
      if (inline !== undefined) return printUsage(`Option "${flag}" takes no value.`, command);
      value = option.sets ?? true;
    } else {
      const raw = inline ?? rest[i + 1];
      try {
        value = valueFor(option, flag, raw);
      } catch (error) {
        return printUsage((error as Error).message, command);
      }
      if (inline === undefined) i += 1;
    }
    if (option.repeatable) (fields[option.key] as unknown[]).push(value);
    else fields[option.key] = value;
    if (option.remembered !== false) args.cliSpecified.add(option.key);
  }

  if (positionals.length > 1) return printUsage(`Unexpected positional argument "${positionals[1]}".`, command);
  if (positionals[0] !== undefined) {
    args.url = positionals[0];
    args.cliSpecified.add('url');
  } else if (command === 'generate') {
    return printUsage('generate needs the discovery directory of an earlier execution.', command);
  }
  return args;
}

/** A path written inside the config file is relative to that file, so the same config behaves the same from any
 * working directory. (A path given on the command line stays relative to the working directory.) */
function fromConfig(args: CliArgs, path: string): string {
  return resolve(dirname(resolve(args.configPath!)), path);
}

/** What a config gives a command that generates tests, and a run: the accounts it declares and the origins it allows.
 * A flag given on the command line wins over the config, as for every other option. */
export function applyConfigGenerationInputs(args: CliArgs, config: AppwalkConfig): void {
  if (!args.cliSpecified.has('allowOrigins') && config.safety?.allowOrigins) {
    args.allowOrigins = config.safety.allowOrigins.map(normalizeOrigin);
  }
  if (!args.cliSpecified.has('email') && config.auth?.email) args.email = config.auth.email;
  if (!args.cliSpecified.has('password') && config.auth?.password) args.password = config.auth.password;
  if (!args.cliSpecified.has('storageStatePath') && config.auth?.storageState)
    args.storageStatePath = fromConfig(args, config.auth.storageState);
  args.accounts = Object.fromEntries(
    Object.entries(config.accounts ?? {}).map(([name, account]) => [
      name,
      {
        email: account.email,
        password: account.password,
        storageState: account.storageState ? fromConfig(args, account.storageState) : undefined,
      },
    ]),
  );
}

export function applyConfig(args: CliArgs): CliArgs {
  if (!args.configPath) {
    if (!args.url) return printUsage("Missing URL for '" + args.command + "'.");
    if (!args.provider) return printUsage('Missing provider. Pass --provider or define provider in --config.');
    if (!args.model) return printUsage('Missing model. Pass --model or define model in --config.');
    validateResolvedCliOptions(args);
    validatePersonaNames(args);
    validateExpectationScopes(args);
    return args;
  }

  const config = loadAppwalkConfig(args.configPath);
  applyConfigGenerationInputs(args, config);
  if (!args.cliSpecified.has('url') && config.url) args.url = config.url;
  if (!args.cliSpecified.has('output') && config.output) args.output = fromConfig(args, config.output);
  if (!args.cliSpecified.has('provider') && config.provider) args.provider = config.provider;
  if (!args.cliSpecified.has('model') && config.model) args.model = config.model;
  if (!args.cliSpecified.has('browserEngine') && config.browser) args.browserEngine = config.browser;
  if (!args.cliSpecified.has('personaName') && config.persona) args.personaName = config.persona;
  if (!args.cliSpecified.has('maxSteps') && config.maxSteps !== undefined) args.maxSteps = config.maxSteps;
  if (!args.cliSpecified.has('maxConcurrentPersonas') && config.maxConcurrentPersonas !== undefined)
    args.maxConcurrentPersonas = config.maxConcurrentPersonas;
  if (!args.cliSpecified.has('screenshots') && config.screenshots !== undefined) args.screenshots = config.screenshots;
  if (!args.cliSpecified.has('trace') && config.trace !== undefined) args.trace = config.trace;
  if (!args.cliSpecified.has('allowDestructive') && config.safety?.allowDestructive !== undefined)
    args.allowDestructive = config.safety.allowDestructive;
  if (!args.cliSpecified.has('safetyConfigPath') && config.safety?.config)
    args.safetyConfigPath = fromConfig(args, config.safety.config);
  if (!args.cliSpecified.has('uploadsDir') && config.uploads?.dir)
    args.uploadsDir = fromConfig(args, config.uploads.dir);
  if (!args.cliSpecified.has('scope') && config.scope) args.scope = config.scope;
  if (!args.cliSpecified.has('expectations') && config.expect) args.expectations = config.expect;
  args.runs = config.runs;

  if (!args.url) return printUsage('Missing URL. Pass it positionally or define url in ' + args.configPath + '.');
  if (!args.provider)
    return printUsage('Missing provider. Pass --provider or define provider in ' + args.configPath + '.');
  if (!args.model) return printUsage('Missing model. Pass --model or define model in ' + args.configPath + '.');
  if (!args.cliSpecified.has('responseVariantMax') && config.responses?.maxVariants !== undefined) {
    args.responseVariantMax = config.responses.maxVariants;
  }
  if (!args.cliSpecified.has('responseFixtureMaxBytes') && config.responses?.maxFixtureBytes !== undefined) {
    args.responseFixtureMaxBytes = config.responses.maxFixtureBytes;
  }
  validateResolvedCliOptions(args);
  validatePersonaNames(args);
  validateExpectationScopes(args);
  return args;
}

/** Expectations describe what should hold within a scoped exploration, so each run that has some needs a scope: its
 * own, or the global one. A global `expect` is fine when every run that inherits it has a scope of its own. */
function validateExpectationScopes(args: CliArgs): void {
  const runs = args.runs?.length ? args.runs : [{ name: undefined, expect: undefined, scope: undefined }];
  for (const run of runs) {
    const expectations = run.expect ?? args.expectations;
    const scope = run.scope ?? args.scope;
    if (expectations.length > 0 && !scope?.trim()) {
      const which = run.name ? `Run "${run.name}" has` : 'The run has';
      printUsage(
        `${which} expectations but no scope. Pass --scope, or set scope globally or on that run: expectations describe what should hold within a scoped exploration.`,
      );
    }
  }
}

/** The one place a persona name is checked against the known ones, so a misspelt name stops the command before any
 * run has started, not when its run begins after the earlier runs have already used their budget. */
function validatePersonaNames(args: CliArgs): void {
  const names = [args.personaName, ...(args.runs ?? []).map((run) => run.persona)];
  const unknown = names.find((name) => name !== undefined && !Object.hasOwn(PERSONAS, name));
  if (unknown !== undefined) {
    printUsage(`Unknown persona "${unknown}". Available: ${Object.keys(PERSONAS).join(', ')}`);
  }
}

function validateResolvedCliOptions(args: CliArgs): void {
  try {
    validateResolvedOptions(args as unknown as Record<string, unknown>, 'CLI options');
  } catch (error) {
    return printUsage((error as Error).message);
  }
}
