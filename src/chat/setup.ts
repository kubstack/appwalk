import { accountsOf, DEFAULT_ACCOUNT } from '../accounts.js';
import { PERSONAS, usualAccountOf } from '../agent/personas.js';
import { resolveAuthMethod } from '../auth-method.js';
import { assertRunnable, defaultRunOptions, optionsFromConfig, type RunOptions } from '../execution/run-options.js';
import { CONFIG_KEYS, expandStrings, validateConfig, type AppwalkConfig } from '../config.js';
import { assistedAccounts, withStoredSessions, type SessionFile } from './login-settings.js';

type Setting = Exclude<(typeof CONFIG_KEYS)[number], 'version'>;

/** Settings of the configuration file that a chat does not take, with the reason. */
export const UNAVAILABLE_SETTINGS: Readonly<Partial<Record<Setting, string>>> = {
  persona: 'said for each entry of runs',
  maxConcurrentPersonas: 'personas take turns, because one conversation leads them all',
  restoreData: 'a command, which only a person may write, so it works in the command line alone',
  provider: 'not needed: you decide the steps',
  model: 'not needed: you decide the steps',
};

const { maxSteps, output } = defaultRunOptions();

/** Everything about a walk that is up to the user, as the guide explains it. */
export const SETTINGS: Readonly<Partial<Record<Setting, string>>> = {
  url: 'Required. The address every persona starts at.',
  runs: 'Required. Who explores, one after another: a list of {"persona": key}, as many as the user wants. An entry may have its own "maxSteps", "scope", "expect" and "account". An entry without a persona, {}, is a general exploration.',
  scope: 'What to look at, in the words of the user, such as "search and booking". Default: the whole application.',
  expect:
    'A list of statements to verify, such as "The cart shows the selected item". They need a scope. Default: none.',
  maxSteps: `How many actions each persona has, with no upper limit. More finds more, takes longer and uses more of what the user may use of you. Default: ${maxSteps}.`,
  screenshots:
    'true: also give you a picture of the page after each action, for layout and graphics, and show each problem as a picture in the report. Default: false.',
  safety:
    'What Appwalk may change on the site, see below: {"allow": [addresses], "block": [addresses], "ignoreBlocked": [addresses that may stay stopped without a result being left open], "allowDestructive": true or false, "allowOrigins": [other origins of the same application, such as its API or a login on another domain], "loadOnlyFrom": [other origins its pages may load from]}. Default: change nothing, and let the pages load what they ask for.',
  auth: 'The login for the tested site, see below: {"email": user name or e-mail, "password": password, "loginUrl": address of the page with the login form, when it is not the start page}, {"signIn": true} to sign in step by step together with the user, or {"storageState": file with a stored Playwright session}. Default: visit without signing in.',
  accounts:
    'More logins by name, {"seller": {"email": ..., "password": ..., "loginUrl": ...}}, for an entry of runs that names one as its "account".',
  responses:
    '{"maxVariants": number}: how many changed server responses to try for each thing that worked, such as an empty list or another status. You propose them when asked. Default: 0.',
  uploads:
    'Files a persona may upload: {"dir": folder}. Default: only the sample files of Appwalk, which Uma and Dana use.',
  browser: 'Only chromium. Default: chromium.',
  trace: 'true: also save Playwright traces, for programmers. Default: false.',
  output: `The folder for the report and the tests. Default: ${output}.`,
};

/** Checks the settings and completes them with the defaults. What it throws is meant for the assistant. */
export function planWalk(
  settings: Record<string, unknown>,
  sessionFile: SessionFile = (account) => `session-${account}.json`,
): RunOptions {
  const refused = Object.entries(UNAVAILABLE_SETTINGS).find(([key]) => key in settings);
  if (refused) throw new Error(`"${refused[0]}" cannot be set: ${refused[1]}.`);
  const { url, runs } = settings;
  const missing = [
    ...(url ? [] : ['url: which address to test']),
    ...(Array.isArray(runs) && runs.length > 0
      ? []
      : [
          'runs: which personas to send. Do not choose them yourself: read the page at the address if you have not yet, then give the user your first answer with all they can decide, as point 3 of the guide says, and wait for their reply',
        ]),
  ];
  if (missing.length > 0) throw new Error(`Not ready yet. Ask the user for:\n- ${missing.join('\n- ')}`);

  const named = (runs as unknown[]).map((run) =>
    typeof run === 'object' && run !== null
      ? { name: (run as { persona?: string }).persona ?? 'general', ...run }
      : run,
  );
  const config = validateConfig(
    expandStrings({ version: 1, ...withStoredSessions(settings, sessionFile), runs: named }),
    'the settings',
  );
  const args: RunOptions = {
    url: '',
    ...defaultRunOptions(),
    ...optionsFromConfig(config, (path) => path),
  };
  assertRunnable(args);
  assertPersonasReady(args);
  assertPossibleInChat(args, config);
  return args;
}

/** The settings of a check of an earlier walk. Everything else is repeated the way the walk did it. */
const CHECK_SETTINGS: readonly Setting[] = ['url', 'auth', 'accounts'];

/** Checks the settings for checking a walk again. `walkUrl` is where that walk found the application. */
export function planCheck(settings: Record<string, unknown>, walkUrl: string): RunOptions {
  const unknown = Object.keys(settings).find((key) => !(CHECK_SETTINGS as readonly string[]).includes(key));
  if (unknown) {
    throw new Error(
      `"${unknown}" cannot be set for a check, which repeats the walk as it was. It takes only ${CHECK_SETTINGS.join(', ')}.`,
    );
  }
  if (assistedAccounts(settings).length > 0) {
    throw new Error(
      'A check signs in by itself, so "signIn" cannot be used. It needs the user name and the password, or a file with a stored session as "storageState".',
    );
  }
  const config = validateConfig(expandStrings({ version: 1, url: walkUrl, ...settings }), 'the settings');
  return { url: '', ...defaultRunOptions(), ...optionsFromConfig(config, (path) => path) };
}

/** Some personas need a login from the user first. */
function assertPersonasReady(args: RunOptions): void {
  for (const { persona = '', account = usualAccountOf(persona) } of args.runs ?? []) {
    if (PERSONAS[persona]?.login === 'required' && resolveAuthMethod(accountsOf(args)[account] ?? {}) === 'anonymous') {
      throw new Error(`${PERSONAS[persona].name} needs a login. Ask the user for one, as the guide says.`);
    }
  }
}

function assertPossibleInChat({ url, allowOrigins }: RunOptions, { browser, safety }: AppwalkConfig): void {
  if (browser !== undefined && browser !== 'chromium') throw new Error('Only chromium can be used in a chat.');
  if (safety?.config !== undefined)
    throw new Error('Write the rules into safety.allow, safety.block and safety.ignoreBlocked.');
  const origins = [new URL(url).origin, ...allowOrigins];
  const elsewhere = safety?.allow?.find((rule) => !origins.some((origin) => rule.startsWith(`${origin}/`)));
  if (elsewhere !== undefined) {
    throw new Error(`safety.allow: "${elsewhere}" must be a full address that starts with ${origins.join('/ or ')}/.`);
  }
}

/** The whole setup in words, defaults included, for the user to agree to. */
export function describeSetup(args: RunOptions, settings: Record<string, unknown>): string {
  const line = (label: string, value: string, setting: Setting) =>
    `${label}: ${value}${setting in settings ? '' : ' (default)'}`;
  const assisted = assistedAccounts(settings);
  const loginOf = (account: string) =>
    assisted.includes(account)
      ? 'the account you sign in to with the user before the start'
      : describeLogin(args, account);
  const runs = args.runs ?? [];
  const actions = runs.reduce((sum, run) => sum + (run.maxSteps ?? args.maxSteps), 0);
  const lines = [
    `Address, where every persona starts: ${args.url}`,
    line('May change on the site', describeChanges(args), 'safety'),
    ...(args.allowOrigins.length > 0 ? [`Other addresses of the application: ${args.allowOrigins.join(', ')}`] : []),
    ...(args.safetyRules?.ignoreBlocked
      ? [`Not sent, but does not matter: ${args.safetyRules.ignoreBlocked.join(', ')}`]
      : []),
    `Pages load from: ${describeLoading(args)}`,
    line('Signs in as', loginOf(DEFAULT_ACCOUNT), 'auth'),
    line('Scope', args.scope ?? 'the whole application', 'scope'),
    line('To verify', args.expectations.join('; ') || 'nothing in particular', 'expect'),
    line('Actions for each persona', String(args.maxSteps), 'maxSteps'),
    `Actions together: up to ${actions}, each of them a step of this conversation`,
    line('Screenshots', args.screenshots ? 'on, the report shows the problems as pictures too' : 'off', 'screenshots'),
    line('Changed server responses for each thing that worked', String(args.responseVariantMax ?? 0), 'responses'),
    ...(args.trace ? ['Playwright traces: on'] : []),
    ...(args.uploadsDir ? [`Files to upload: ${args.uploadsDir}`] : []),
    line('Report and tests', args.output, 'output'),
    'Personas, in this order:',
    ...runs.map((run, index) => {
      const account = run.account ?? usualAccountOf(run.persona);
      const own = [
        ...(account === DEFAULT_ACCOUNT ? [] : [`signs in as ${loginOf(account)}`]),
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

/** Who a persona is on the site, without the password. */
function describeLogin(args: RunOptions, account: string): string {
  const login = accountsOf(args)[account] ?? {};
  const method = resolveAuthMethod(login);
  if (method === 'anonymous') return 'nobody';
  if (method === 'storageState') return `the session stored in ${login.storageState}`;
  return login.loginUrl ? `${login.email}, on the page ${login.loginUrl}` : login.email!;
}

function describeLoading({ loadOnlyFrom }: RunOptions): string {
  if (!loadOnlyFrom) return 'the application and any other site they ask for, such as statistics or fonts (default)';
  return ['only the application', ...loadOnlyFrom].join(', ');
}

function describeChanges({ allowDestructive, safetyRules }: RunOptions): string {
  const blocked = safetyRules?.block?.length ? `; never reaches ${safetyRules.block.join(', ')}` : '';
  if (allowDestructive) return `everything a visitor of the site can change${blocked}`;
  const allowed = safetyRules?.allow ?? [];
  const [what, rest] =
    allowed.length > 0 ? [`only what is sent to ${allowed.join(', ')}`, 'else '] : ['nothing, it only reads', ''];
  return `${what}; whatever ${rest}could change something there is stopped and not tried${blocked}`;
}
