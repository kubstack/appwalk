import type { CliArgs } from './args.js';
import { normalizeOrigin } from '../safety/origin-policy.js';

export type Command = 'explore' | 'generate' | 'run' | 'check';

export const COMMANDS: readonly Command[] = ['explore', 'generate', 'run', 'check'];

const EXPLORING: readonly Command[] = ['explore', 'run'];
/** The commands that open the application. */
const BROWSING: readonly Command[] = [...EXPLORING, 'check'];
/** The commands with results of their own. What `check` finds goes beside the report of the walk. */
const WRITING: readonly Command[] = [...EXPLORING, 'generate'];

/**
 * What a command line can say. Parsing, the usage text and the check that a command is given only options that mean
 * something to it all read this one list; nothing else names an option.
 */
export interface OptionSpec {
  /** Every spelling, the long one last when there are two. */
  flags: readonly string[];
  /** The field of `CliArgs` it sets, and the name under which `cliSpecified` remembers that it was given. */
  key: keyof CliArgs & string;
  /** `flag` takes no value, `text` takes one, `integer` takes a whole number. */
  kind: 'flag' | 'text' | 'integer';
  /** How the value is named in the usage text. */
  placeholder?: string;
  commands: readonly Command[];
  help: string;
  /** May be given more than once; each value is added. */
  repeatable?: boolean;
  /** What a flag sets its field to; true when not given. */
  sets?: unknown;
  /** Turns the text into the value the field holds, or throws an error saying what is wrong with it. */
  read?: (raw: string) => unknown;
  /** False for a field the config cannot give either, so there is no need to remember that the command line did. */
  remembered?: false;
}

function readFlowSelection(raw: string): number[] {
  const ids = raw.split(',').map((part) => Number(part.trim()));
  if (ids.some((id) => !Number.isInteger(id) || id < 1)) {
    throw new Error(`Invalid --flows value "${raw}". Use a comma-separated list such as 1,3.`);
  }
  return [...new Set(ids)];
}

function readOrigin(raw: string): string {
  try {
    return normalizeOrigin(raw);
  } catch (error) {
    throw new Error(`--allow-origin: ${(error as Error).message}`, { cause: error });
  }
}

export const OPTIONS: readonly OptionSpec[] = [
  {
    flags: ['--flows'],
    key: 'flowSelection',
    kind: 'text',
    placeholder: 'ids',
    commands: ['generate', 'check'],
    help: 'Flows to generate or check, e.g. 1,3 (default: every confirmed one)',
    read: readFlowSelection,
    remembered: false,
  },
  {
    flags: ['--url'],
    key: 'checkedUrl',
    kind: 'text',
    placeholder: 'url',
    commands: ['check'],
    help: 'Where the application runs now, when not at the address of the walk',
  },
  {
    flags: ['-e', '--email'],
    key: 'email',
    kind: 'text',
    placeholder: 'email',
    commands: COMMANDS,
    help: 'Login username/email',
  },
  {
    flags: ['-p', '--password'],
    key: 'password',
    kind: 'text',
    placeholder: 'password',
    commands: COMMANDS,
    help: 'Login password',
  },
  {
    flags: ['--login-url'],
    key: 'loginUrl',
    kind: 'text',
    placeholder: 'url',
    commands: COMMANDS,
    help: 'Page with the login form, when it is not found from the start page',
  },
  {
    flags: ['-o', '--output'],
    key: 'output',
    kind: 'text',
    placeholder: 'dir',
    commands: WRITING,
    help: 'Output root; each execution gets a subdirectory (default: ./appwalk-output)',
  },
  {
    flags: ['-n', '--max-steps'],
    key: 'maxSteps',
    kind: 'integer',
    placeholder: 'number',
    commands: EXPLORING,
    help: 'Exploration action budget (default: 25)',
  },
  {
    flags: ['--max-concurrent-personas'],
    key: 'maxConcurrentPersonas',
    kind: 'integer',
    placeholder: 'number',
    commands: EXPLORING,
    help: 'How many persona runs explore at once (default: 1)',
  },
  {
    flags: ['-m', '--model'],
    key: 'model',
    kind: 'text',
    placeholder: 'model',
    commands: EXPLORING,
    help: 'Provider model (required)',
  },
  {
    flags: ['--provider'],
    key: 'provider',
    kind: 'text',
    placeholder: 'name',
    commands: EXPLORING,
    help: 'anthropic, gemini, ollama, grok or openai (required)',
  },
  {
    flags: ['--browser'],
    key: 'browserEngine',
    kind: 'text',
    placeholder: 'engine',
    commands: BROWSING,
    help: 'chromium, firefox or webkit (default: chromium)',
  },
  {
    flags: ['--allow-destructive'],
    key: 'allowDestructive',
    kind: 'flag',
    commands: BROWSING,
    help: 'Let every request method through (URL rules still apply)',
  },
  {
    flags: ['--allow-origin'],
    key: 'allowOrigins',
    kind: 'text',
    placeholder: 'origin',
    commands: COMMANDS,
    help: 'Let the agent reach another origin, type there and sign in there (repeatable)',
    repeatable: true,
    read: readOrigin,
  },
  {
    flags: ['--safety-config'],
    key: 'safetyConfigPath',
    kind: 'text',
    placeholder: 'path',
    commands: BROWSING,
    help: 'JSON URL allow/block rules',
  },
  {
    flags: ['--storage-state'],
    key: 'storageStatePath',
    kind: 'text',
    placeholder: 'path',
    commands: COMMANDS,
    help: 'Pre-authenticated Playwright storage state',
  },
  {
    flags: ['--uploads-dir'],
    key: 'uploadsDir',
    kind: 'text',
    placeholder: 'dir',
    commands: COMMANDS,
    help: 'Files the agent may upload and generated tests reuse (default: ./agent-inputs/uploads)',
  },
  {
    flags: ['--screenshots'],
    key: 'screenshots',
    kind: 'flag',
    commands: EXPLORING,
    help: 'Send screenshots to the model, and show the problems as pictures in the report',
  },
  {
    flags: ['--trace'],
    key: 'trace',
    kind: 'flag',
    commands: EXPLORING,
    help: 'Save a Playwright trace (.zip) for exploration and each replayed flow (not response scenarios)',
  },
  {
    flags: ['--response-variant-max'],
    key: 'responseVariantMax',
    kind: 'integer',
    placeholder: 'number',
    commands: EXPLORING,
    help: 'Maximum derived response scenarios',
  },
  {
    flags: ['--response-fixture-max-bytes'],
    key: 'responseFixtureMaxBytes',
    kind: 'integer',
    placeholder: 'number',
    commands: EXPLORING,
    help: 'Maximum captured fixture size',
  },
  {
    flags: ['--persona'],
    key: 'personaName',
    kind: 'text',
    placeholder: 'name',
    commands: EXPLORING,
    help: 'Built-in exploration persona',
  },
  {
    flags: ['--scope'],
    key: 'scope',
    kind: 'text',
    placeholder: 'text',
    commands: EXPLORING,
    help: 'Natural-language exploration objective',
  },
  {
    flags: ['--expect'],
    key: 'expectations',
    kind: 'text',
    placeholder: 'text',
    commands: EXPLORING,
    help: 'Acceptance criterion (repeatable; requires --scope)',
    repeatable: true,
  },
  {
    flags: ['--config'],
    key: 'configPath',
    kind: 'text',
    placeholder: 'path',
    commands: COMMANDS,
    help: 'YAML config',
  },
  {
    flags: ['--quiet'],
    key: 'logLevel',
    kind: 'flag',
    sets: 'quiet',
    commands: COMMANDS,
    help: 'Only final results and errors',
  },
  {
    flags: ['--verbose'],
    key: 'logLevel',
    kind: 'flag',
    sets: 'verbose',
    commands: COMMANDS,
    help: 'Detailed user-facing progress',
  },
  {
    flags: ['--debug'],
    key: 'logLevel',
    kind: 'flag',
    sets: 'debug',
    commands: COMMANDS,
    help: 'Developer diagnostics',
  },
];

export function findOption(flag: string): OptionSpec | undefined {
  return OPTIONS.find((option) => option.flags.includes(flag));
}

const TARGET_NAME: Record<Command, string> = {
  explore: '<url>',
  generate: '<discovery-dir>',
  run: '<url>',
  check: '<discovery-dir>',
};

function describe(option: OptionSpec): string {
  const names = option.flags.join(', ');
  return option.placeholder ? `${names} <${option.placeholder}>` : names;
}

/** The usage text for one command, or for all of them. Built from `OPTIONS`, so it cannot disagree with the parser. */
export function usageText(command?: Command): string {
  const commands = command ? [command] : COMMANDS;
  const options = OPTIONS.filter((option) => !command || option.commands.includes(command));
  const width = Math.max(...options.map((option) => describe(option).length)) + 2;
  const lines = options.map((option) => {
    const only = command || option.commands.length === COMMANDS.length ? '' : ` (${option.commands.join(', ')})`;
    return `  ${describe(option).padEnd(width)}${option.help}${only}`;
  });
  return [
    'Usage:',
    ...commands.map((name) => `  appwalk ${name} ${TARGET_NAME[name]} [options]`),
    ...(command ? [] : ['  appwalk chat  (for AI assistants: explore from a conversation, without an API key)']),
    '  appwalk --help | --version',
    '',
    'Options:',
    ...lines,
    '  -h, --help'.padEnd(width + 2) + 'Show this text (also appwalk <command> --help)',
    '  -V, --version'.padEnd(width + 2) + 'Show the version',
    '',
    'Generate and check read discovery.json and evidence.jsonl from the discovery directory.',
  ].join('\n');
}
