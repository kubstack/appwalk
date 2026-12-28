import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PERSONAS } from '../agent/personas.js';
import { validateConfig } from '../config.js';
import { assertRunnable, defaultRunOptions, optionsFromConfig, type RunOptions } from '../execution/run-options.js';
import { assertSiteAllowed, isWritableSite, type SitePolicy } from './site-policy.js';

const NEEDS_ACCOUNT = 'needs an account on the tested site, and signing in is not possible here yet';

/** Personas the connector cannot send, with the reason to give the user. The command line has them all. */
export const UNAVAILABLE_PERSONAS: Readonly<Record<string, string>> = {
  rosa: NEEDS_ACCOUNT,
  iris: NEEDS_ACCOUNT,
  gail: NEEDS_ACCOUNT,
  uma: 'uploads files the user prepared, which is not possible here yet',
};
const HOSTED_PERSONAS = Object.entries(PERSONAS).filter(([key]) => !(key in UNAVAILABLE_PERSONAS));

const shortText = z.string().trim().min(1).max(2_000);
const addressRules = z.array(z.string().min(1).max(500)).max(50);
const DEFAULTS = defaultRunOptions();

const RUN = z.strictObject({
  persona: z
    .enum(HOSTED_PERSONAS.map(([key]) => key) as [string, ...string[]])
    .optional()
    .describe('Who explores; the personas are listed in the guide. Without one it is a general exploration.'),
  name: shortText.max(100).optional().describe('What the run is called in the report. Default: the persona.'),
  maxSteps: z.number().int().min(1).optional().describe('Actions of this run, when not the shared number.'),
  scope: shortText.optional().describe('What this run looks at, when not the shared scope.'),
  expect: z.array(shortText).max(10).optional().describe('What this run checks, when not the shared list.'),
});

/**
 * Everything about a walk that is up to the user, in the fields of the configuration file. The guide is written from
 * these descriptions, so a setting cannot exist without the host knowing of it.
 */
export const WALK_SETTINGS = z.strictObject({
  url: z.string().max(2_000).optional().describe('Required. The address every persona starts at.'),
  runs: z
    .array(RUN)
    .min(1)
    .optional()
    .describe('Required. Who explores: one entry for each persona, as many as the user wants, one after another.'),
  scope: shortText
    .optional()
    .describe(
      'What to look at, in the words of the user, such as "search and booking". Default: the whole application.',
    ),
  expect: z
    .array(shortText)
    .max(10)
    .optional()
    .describe('Statements to verify, such as "The cart shows the selected item". They need a scope. Default: none.'),
  maxSteps: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      `How many actions each persona has, with no upper limit. More finds more, takes longer and uses more of what the user may use of you. Default: ${DEFAULTS.maxSteps}.`,
    ),
  screenshots: z
    .boolean()
    .optional()
    .describe('Also show you a picture of the page after each action, for layout and graphics. Slower. Default: off.'),
  browser: z.enum(['chromium']).optional().describe('Only Chromium is available here. Default: chromium.'),
  safety: z
    .strictObject({
      allow: addressRules
        .optional()
        .describe('Chosen actions: addresses that may receive data, such as https://shop.example/api/cart.'),
      allowDestructive: z
        .boolean()
        .optional()
        .describe('Everything: every request of the site passes, except to the addresses in `block`. Default: false.'),
      block: addressRules
        .optional()
        .describe('Forbidden: addresses no request may reach, such as https://shop.example/admin/**.'),
      allowOrigins: z
        .array(z.string().max(300))
        .max(10)
        .optional()
        .describe('Other origins of the same application, such as its API, that may be opened directly.'),
    })
    .optional()
    .describe('What Appwalk may change on the site. Default: nothing.'),
});

export type WalkSettings = z.infer<typeof WALK_SETTINGS>;

/** Settings of the configuration file that the connector does not take, with the reason to give the user. */
export const UNAVAILABLE_SETTINGS: Readonly<Record<string, string>> = {
  auth: 'signing in to the tested site is not possible yet; never ask for a password in the conversation',
  accounts: 'signing in to the tested site is not possible yet',
  uploads: 'files of the user cannot be used here yet, so the persona uma is missing too',
  responses: 'variants of server responses need a model of their own, which only the command line has',
  trace: 'Playwright traces are saved only by the command line',
  persona: 'said for each entry of runs',
  maxConcurrentPersonas: 'personas take turns, because one conversation leads them all',
  provider: 'not needed: you decide the steps',
  model: 'not needed: you decide the steps',
  output: 'the report comes with the result',
};

/** Settings that were checked and can be started as they are. */
export interface WalkPlan {
  id: string;
  settings: WalkSettings;
  options: RunOptions;
}

/** Completes the settings with the saved ones and the defaults, and checks them. What it throws is meant for the host. */
export function planWalk(chosen: WalkSettings, saved: WalkSettings | undefined, policy: SitePolicy): WalkPlan {
  const settings: WalkSettings = {
    ...saved,
    ...chosen,
    ...(saved?.safety || chosen.safety ? { safety: { ...saved?.safety, ...chosen.safety } } : {}),
  };
  const missing = [
    ...(settings.url ? [] : ['url: which address to test']),
    ...(settings.runs?.length ? [] : ['runs: which personas to send; offer the ones from the guide']),
  ];
  if (missing.length > 0) throw new Error(`Not ready yet. Ask the user for:\n- ${missing.join('\n- ')}`);

  const runs = settings.runs!.map((run) => ({ ...run, name: run.name ?? run.persona ?? 'general exploration' }));
  const config = validateConfig({ version: 1, ...settings, runs }, 'the settings');
  const options = { ...DEFAULTS, ...optionsFromConfig(config, (path) => path) } as RunOptions;
  assertRunnable(options);
  assertPermitted(options, policy);
  return { id: randomUUID(), settings, options };
}

function assertPermitted(options: RunOptions, policy: SitePolicy): void {
  const { origin } = new URL(options.url);
  for (const wanted of [origin, ...options.allowOrigins]) assertSiteAllowed(policy, wanted);
  const allow = options.safetyRules?.allow ?? [];
  if ((options.allowDestructive || allow.length > 0) && !isWritableSite(policy, origin)) {
    throw new Error(
      `${origin} may only be read here. Tell the user that changes need the command line for now, and leave out safety.allow and safety.allowDestructive.`,
    );
  }
  const writable = policy.writableSites === 'any' ? [origin] : [...policy.writableSites];
  const elsewhere = allow.find((rule) => !writable.some((site) => rule.startsWith(`${site}/`)));
  if (elsewhere !== undefined) {
    throw new Error(
      `safety.allow: "${elsewhere}" must be a full address on a site that may be changed here: ${writable.join(', ')}.`,
    );
  }
}

/** The whole setup in words, defaults included, for the user to agree to. */
export function describePlan({ options, settings }: WalkPlan): string {
  const chosen = (value: string, given: unknown) => (given === undefined ? `${value} (default)` : value);
  const runs = options.runs ?? [];
  const actions = runs.reduce((sum, run) => sum + (run.maxSteps ?? options.maxSteps), 0);
  const lines = [
    `Address: ${options.url}`,
    `May change on the site: ${chosen(describeChanges(options), settings.safety)}`,
    ...(options.allowOrigins.length > 0
      ? [`Other addresses of the application: ${options.allowOrigins.join(', ')}`]
      : []),
    `Scope: ${chosen(options.scope ?? 'the whole application', settings.scope)}`,
    `To verify: ${chosen(options.expectations.join('; ') || 'nothing in particular', settings.expect)}`,
    `Actions for each persona: ${chosen(String(options.maxSteps), settings.maxSteps)}`,
    `Actions together: up to ${actions}, each of them a step of this conversation`,
    `Screenshots: ${chosen(options.screenshots ? 'on' : 'off', settings.screenshots)}`,
    `Browser: ${chosen(options.browserEngine, settings.browser)}`,
    'Personas, in this order:',
    ...runs.map((run, index) => {
      const own = [
        ...(run.maxSteps === undefined ? [] : [`${run.maxSteps} actions`]),
        ...(run.scope === undefined ? [] : [`scope: ${run.scope}`]),
        ...(run.expect === undefined ? [] : [`to verify: ${run.expect.join('; ') || 'nothing in particular'}`]),
      ];
      const who = run.persona
        ? `${PERSONAS[run.persona]!.name}: ${PERSONAS[run.persona]!.summary}`
        : 'No persona: general exploration.';
      return `${index + 1}. ${who}${own.length > 0 ? ` (${own.join(', ')})` : ''}`;
    }),
  ];
  return lines.join('\n');
}

function describeChanges({ allowDestructive, safetyRules }: RunOptions): string {
  const blocked = safetyRules?.block?.length ? `; never reaches ${safetyRules.block.join(', ')}` : '';
  if (allowDestructive) return `everything a visitor of the site can change${blocked}`;
  const allowed = safetyRules?.allow ?? [];
  return `${allowed.length > 0 ? `only what is sent to ${allowed.join(', ')}` : 'nothing, it only reads'}${blocked}`;
}

/** The personas a walk may send, as the guide lists them. */
export function hostedPersonas(): Array<{ key: string; name: string; summary: string }> {
  return HOSTED_PERSONAS.map(([key, { name, summary }]) => ({ key, name, summary }));
}
