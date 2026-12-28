import { PERSONAS } from '../agent/personas.js';
import type { CliArgs } from '../cli/args.js';
import { assertRunnable, defaultRunOptions, optionsFromConfig } from '../cli/run-options.js';
import { CONFIG_KEYS, validateConfig, type AppwalkConfig } from '../config.js';

const NEEDS_ACCOUNT = 'needs an account on the tested site, and signing in is not possible in a chat yet';

/** Personas a chat cannot send, with the reason to give the user. */
export const UNAVAILABLE_PERSONAS: Readonly<Record<string, string>> = {
  rosa: NEEDS_ACCOUNT,
  iris: NEEDS_ACCOUNT,
  gail: NEEDS_ACCOUNT,
};

type Setting = Exclude<(typeof CONFIG_KEYS)[number], 'version'>;

/** Settings of the configuration file that a chat does not take, with the reason. */
export const UNAVAILABLE_SETTINGS: Readonly<Partial<Record<Setting, string>>> = {
  auth: 'signing in to the tested site is not possible in a chat yet; never ask for a password in the conversation',
  accounts: 'signing in to the tested site is not possible in a chat yet',
  responses: 'variants of server responses need a model of their own, which only the command line has',
  persona: 'said for each entry of runs',
  maxConcurrentPersonas: 'personas take turns, because one conversation leads them all',
  provider: 'not needed: you decide the steps',
  model: 'not needed: you decide the steps',
};

const { maxSteps, output } = defaultRunOptions();

/** Everything about a walk that is up to the user, as the guide explains it. */
export const SETTINGS: Readonly<Partial<Record<Setting, string>>> = {
  url: 'Required. The address every persona starts at.',
  runs: 'Required. Who explores, one after another: a list of {"persona": key}, as many as the user wants. An entry may have its own "maxSteps", "scope" and "expect". An entry without a persona, {}, is a general exploration.',
  scope: 'What to look at, in the words of the user, such as "search and booking". Default: the whole application.',
  expect:
    'A list of statements to verify, such as "The cart shows the selected item". They need a scope. Default: none.',
  maxSteps: `How many actions each persona has, with no upper limit. More finds more, takes longer and uses more of what the user may use of you. Default: ${maxSteps}.`,
  screenshots: 'true: also save a picture of the page after each action, for layout and graphics. Default: false.',
  safety:
    'What Appwalk may change on the site, see below: {"allow": [addresses], "block": [addresses], "allowDestructive": true or false, "allowOrigins": [other origins of the same application, such as its API]}. Default: change nothing.',
  uploads: 'Files a persona may upload: {"dir": folder}. Uma needs them. Default: none.',
  browser: 'Only chromium. Default: chromium.',
  trace: 'true: also save Playwright traces, for programmers. Default: false.',
  output: `The folder for the report and the tests. Default: ${output}.`,
};

/** Checks the settings and completes them with the defaults. What it throws is meant for the assistant. */
export function planWalk(settings: Record<string, unknown>): CliArgs {
  const refused = Object.entries(UNAVAILABLE_SETTINGS).find(([key]) => key in settings);
  if (refused) throw new Error(`"${refused[0]}" cannot be set: ${refused[1]}.`);
  const { url, runs } = settings;
  const missing = [
    ...(url ? [] : ['url: which address to test']),
    ...(Array.isArray(runs) && runs.length > 0 ? [] : ['runs: which personas to send; offer the ones from the guide']),
  ];
  if (missing.length > 0) throw new Error(`Not ready yet. Ask the user for:\n- ${missing.join('\n- ')}`);

  const named = (runs as unknown[]).map((run) =>
    typeof run === 'object' && run !== null
      ? { name: (run as { persona?: string }).persona ?? 'general', ...run }
      : run,
  );
  const config = validateConfig({ version: 1, ...settings, runs: named }, 'the settings');
  const args: CliArgs = {
    command: 'run',
    url: '',
    ...defaultRunOptions(),
    ...optionsFromConfig(config, (path) => path),
    cliSpecified: new Set(),
    logLevel: 'normal',
  };
  assertRunnable(args);
  assertPossibleInChat(args, config);
  return args;
}

function assertPossibleInChat({ url, allowOrigins }: CliArgs, { browser, runs, safety, uploads }: AppwalkConfig): void {
  for (const { persona = '', account } of runs ?? []) {
    const reason = UNAVAILABLE_PERSONAS[persona];
    if (reason) throw new Error(`${PERSONAS[persona]!.name} cannot be sent: ${reason}.`);
    if (account !== undefined) throw new Error(`"account" cannot be set: ${UNAVAILABLE_SETTINGS.accounts}.`);
    if (persona === 'uma' && !uploads?.dir) {
      throw new Error('Uma uploads files. Ask the user for some, and name their folder in "uploads".');
    }
  }
  if (browser !== undefined && browser !== 'chromium') throw new Error('Only chromium can be used in a chat.');
  if (safety?.config !== undefined) throw new Error('Write the rules into safety.allow and safety.block.');
  const origins = [new URL(url).origin, ...allowOrigins];
  const elsewhere = safety?.allow?.find((rule) => !origins.some((origin) => rule.startsWith(`${origin}/`)));
  if (elsewhere !== undefined) {
    throw new Error(`safety.allow: "${elsewhere}" must be a full address that starts with ${origins.join('/ or ')}/.`);
  }
}

/** The whole setup in words, defaults included, for the user to agree to. */
export function describeSetup(args: CliArgs, settings: Record<string, unknown>): string {
  const line = (label: string, value: string, setting: Setting) =>
    `${label}: ${value}${setting in settings ? '' : ' (default)'}`;
  const runs = args.runs ?? [];
  const actions = runs.reduce((sum, run) => sum + (run.maxSteps ?? args.maxSteps), 0);
  const lines = [
    `Address: ${args.url}`,
    line('May change on the site', describeChanges(args), 'safety'),
    ...(args.allowOrigins.length > 0 ? [`Other addresses of the application: ${args.allowOrigins.join(', ')}`] : []),
    line('Scope', args.scope ?? 'the whole application', 'scope'),
    line('To verify', args.expectations.join('; ') || 'nothing in particular', 'expect'),
    line('Actions for each persona', String(args.maxSteps), 'maxSteps'),
    `Actions together: up to ${actions}, each of them a step of this conversation`,
    line('Screenshots', args.screenshots ? 'on' : 'off', 'screenshots'),
    ...(args.trace ? ['Playwright traces: on'] : []),
    ...(args.uploadsDir ? [`Files to upload: ${args.uploadsDir}`] : []),
    line('Report and tests', args.output, 'output'),
    'Personas, in this order:',
    ...runs.map((run, index) => {
      const own = [
        ...(run.maxSteps === undefined ? [] : [`${run.maxSteps} actions`]),
        ...(run.scope === undefined ? [] : [`scope: ${run.scope}`]),
        ...(run.expect === undefined ? [] : [`to verify: ${run.expect.join('; ') || 'nothing in particular'}`]),
      ];
      const persona = run.persona === undefined ? undefined : PERSONAS[run.persona]!;
      const who = persona ? `${persona.name}: ${persona.summary}` : 'No persona: general exploration.';
      return `${index + 1}. ${who}${own.length > 0 ? ` (${own.join(', ')})` : ''}`;
    }),
  ];
  return lines.join('\n');
}

function describeChanges({ allowDestructive, safetyRules }: CliArgs): string {
  const blocked = safetyRules?.block?.length ? `; never reaches ${safetyRules.block.join(', ')}` : '';
  if (allowDestructive) return `everything a visitor of the site can change${blocked}`;
  const allowed = safetyRules?.allow ?? [];
  return `${allowed.length > 0 ? `only what is sent to ${allowed.join(', ')}` : 'nothing, it only reads'}${blocked}`;
}
