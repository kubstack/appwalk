import { dirname, resolve } from 'node:path';
import { loadAppwalkConfig, validateResolvedOptions, type AppwalkConfig } from '../config.js';
import { assertRunnable, defaultRunOptions, optionsFromConfig, type RunOptions } from '../execution/run-options.js';
import { EXIT_CODES } from '../exit-codes.js';
import type { LogLevel } from '../logging/logger.js';
import packageJson from '../../package.json' with { type: 'json' };
import { findOption, usageText, type Command, type OptionSpec } from './options.js';
import { SAFE_METHODS_TEXT } from '../safety/methods.js';
import { PERSONA_GROUPS } from '../agent/personas.js';

/** A command line, parsed: the options of the run it asks for, and what only the command line has. */
export interface CliArgs extends RunOptions {
  command: Command;
  flowSelection?: number[];
  configPath?: string;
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

/** `appwalk personas`: every built-in persona, grouped the way the docs group them, with the key `--persona` takes. */
function personasText(): string {
  const sections = PERSONA_GROUPS.map((group) => {
    const entries = Object.entries(group.personas);
    const width = Math.max(...entries.map(([key]) => key.length)) + 2;
    const rows = entries.map(([key, persona]) => `  ${key.padEnd(width)}${persona.name} — ${persona.summary}`);
    return [`${group.title} — ${group.question}`, ...rows].join('\n');
  });
  return [
    ...sections,
    'Pick one with --persona <key> on `run` or `explore`. See https://github.com/kubstack/appwalk/blob/main/docs/personas.md for the full briefs.',
  ].join('\n\n');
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
  if (first === 'personas') printAndExit(personasText());
  if (first === 'test') {
    printUsage("The 'test' command is reserved for running generated tests. Use 'run' for the full Appwalk workflow.");
  }
  if (first !== 'explore' && first !== 'generate' && first !== 'run') return printUsage();
  const command: Command = first;
  if (rest.some((token) => HELP_FLAGS.has(token))) printAndExit(usageText(command));

  const args: CliArgs = {
    command,
    url: '',
    ...defaultRunOptions(),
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

/** Takes over what the config sets and the command line does not: a flag wins over the config for every option. A path
 * written inside the config file is relative to that file, so the same config behaves the same from any working
 * directory. (A path given on the command line stays relative to the working directory.) */
function fillFromConfig(args: CliArgs, config: AppwalkConfig, only?: ReadonlyArray<keyof RunOptions>): void {
  const settings = optionsFromConfig(config, (path) => resolve(dirname(resolve(args.configPath!)), path));
  const taken = Object.entries(settings).filter(
    ([key]) => !args.cliSpecified.has(key) && (!only || only.includes(key as keyof RunOptions)),
  );
  Object.assign(args, Object.fromEntries(taken));
}

/** What a config gives the `generate` command: the accounts it declares and the origins it allows. */
export function applyConfigGenerationInputs(args: CliArgs, config: AppwalkConfig): void {
  fillFromConfig(args, config, ['allowOrigins', 'email', 'password', 'loginUrl', 'storageStatePath', 'accounts']);
}

export function applyConfig(args: CliArgs): CliArgs {
  if (args.configPath) fillFromConfig(args, loadAppwalkConfig(args.configPath));
  const place = args.configPath ?? '--config';
  if (!args.url) {
    return printUsage(
      args.configPath
        ? `Missing URL. Pass it positionally or define url in ${args.configPath}.`
        : `Missing URL for '${args.command}'.`,
    );
  }
  if (!args.provider) return printUsage(`Missing provider. Pass --provider or define provider in ${place}.`);
  if (!args.model) return printUsage(`Missing model. Pass --model or define model in ${place}.`);
  try {
    validateResolvedOptions(args as unknown as Record<string, unknown>, 'CLI options');
    assertRunnable(args);
  } catch (error) {
    return printUsage((error as Error).message);
  }
  return args;
}
