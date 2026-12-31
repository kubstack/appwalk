import { writeFileSync } from 'node:fs';
import type { Browser, LaunchOptions, Page } from 'playwright';
import { DEFAULT_ACCOUNT } from '../accounts.js';
import { entersData } from '../agent/entering.js';
import { pageObservation } from '../agent/loop-helpers.js';
import { PAGE_CONTENT_GUIDANCE, pageContent } from '../agent/page-content.js';
import { executeToolCall, TOOL_DEFINITIONS } from '../agent/tools.js';
import { validateToolInput } from '../agent/validation.js';
import { resolveLocator } from '../browser/locator.js';
import { toStepResult } from '../browser/snapshot.js';
import type { RunOptions } from '../execution/run-options.js';
import type { FlowBaselineState } from '../execution/browser-lifecycle.js';
import { appLogger } from '../logging/logger-state.js';
import { hiddenLoginName } from '../execution/orchestrate.js';
import { navigateOrLogin, RunSession } from '../execution/run-session.js';
import type { LlmProvider, ToolCall, ToolDefinition } from '../providers/provider.js';
import type { StepName } from '../agent/steps.js';
import { assertEntryAllowed } from '../safety/origin-policy.js';
import type { Redactor } from '../security/redaction.js';

/** What a login may take. Nothing here reports, measures or breaks anything: that is for the personas. */
const SIGN_IN_ACTIONS: ReadonlySet<string> = new Set<StepName>([
  ...(['navigate', 'click', 'fill', 'select', 'pressKey', 'check', 'uncheck'] as const),
  ...(['goBack', 'reload', 'scroll', 'waitFor'] as const),
]);

const SIGNED_IN: ToolDefinition = {
  name: 'signedIn',
  description:
    'Ends the sign-in, once the page shows that you are signed in. Appwalk opens the page again in two new browsers, one with the session and one without it. What you name must be there only with the session.',
  inputSchema: {
    type: 'object',
    properties: {
      locator: {
        type: 'string',
        minLength: 1,
        description:
          'An element that only a signed-in user sees, such as the name of the user or a button to sign out. Not a greeting that is shown once.',
      },
    },
    required: ['locator'],
  },
};

const ACTIONS = [...TOOL_DEFINITIONS.filter(({ name }) => SIGN_IN_ACTIONS.has(name)), SIGNED_IN];

const PROOF_SHOWS_WITHIN_MS = 10_000;
/** The page without the session has loaded by then, as the other one has. */
const PROOF_STAYS_AWAY_MS = 3_000;

/** The field is on the page the assistant was just shown. */
const FIELD_ANSWERS_WITHIN_MS = 2_000;

export interface SignInOptions {
  account: string;
  /** Where the session goes. */
  file: string;
  args: RunOptions;
  /** The assistant, which decides the steps. */
  assistant: Pick<LlmProvider, 'start' | 'continue'>;
  launchOptions: LaunchOptions;
  redactor: Redactor;
  signal: AbortSignal;
}

/**
 * Lets the assistant sign in to an account by hand, before any persona explores, and stores the session. That covers
 * every login a person can do with what the user knows, and from then on the account is one with a stored session, as
 * if the user had brought the file. Nothing done here is recorded, and the safety rules, which would stop a login from
 * being sent, are not in force yet.
 */
export async function signIn(options: SignInOptions): Promise<void> {
  const { account, args, launchOptions, redactor } = options;
  const visitor: RunOptions = { ...args, email: undefined, password: undefined, storageStatePath: undefined };
  const session = new RunSession(`sign-in-${account}`, visitor, redactor, appLogger, launchOptions);
  try {
    const browser = await session.lifecycle.launchBrowser();
    const page = await openAs(session, browser, args.url);
    const state = await signInStepByStep(session, page, options);
    writeFileSync(options.file, JSON.stringify(state), { mode: 0o600 });
    appLogger.info(`Signed in as account "${account}".`);
  } finally {
    await session.close();
  }
}

async function signInStepByStep(
  session: RunSession,
  page: Page,
  { account, assistant, signal }: SignInOptions,
): Promise<FlowBaselineState> {
  let turn = await assistant.start({
    systemPrompt: instructionsFor(account),
    tools: ACTIONS,
    initialInput: pageObservation(await toStepResult(page)),
    signal,
  });
  while (turn.type === 'tool_call') {
    const { toolCall } = turn;
    let result: string;
    try {
      if (toolCall.name === SIGNED_IN.name) return await provenSession(session, page, toolCall);
      result = pageObservation(await takeStep(session, page, toolCall));
    } catch (error) {
      result = await afterFailure(page, error as Error);
    }
    turn = await assistant.continue({ toolCallId: toolCall.id, toolName: toolCall.name, result }, { signal });
  }
  throw new Error('Nobody signed in, so no persona was sent.');
}

async function takeStep(session: RunSession, page: Page, call: ToolCall): ReturnType<typeof executeToolCall> {
  if (!SIGN_IN_ACTIONS.has(call.name)) {
    throw new Error(`Not an action for signing in. Use one of: ${ACTIONS.map(({ name }) => name).join(', ')}.`);
  }
  if (entersData(call)) assertEntryAllowed(session.guardOptions.originPolicy, page.url(), call.name);
  if (call.name === 'fill') await keepSecret(session, page, call.input);
  return executeToolCall(page, call);
}

/** What signs a user in stays out of everything that is written, as a login from the settings does. */
async function keepSecret(
  { args, redactor }: RunSession,
  page: Page,
  { locator, value }: Record<string, unknown>,
): Promise<void> {
  if (typeof locator !== 'string' || typeof value !== 'string') return;
  redactor.learn([hiddenLoginName(value, args.url)]);
  const field = resolveLocator(page, locator).first();
  const type = await field.getAttribute('type', { timeout: FIELD_ANSWERS_WITHIN_MS }).catch(() => null);
  if (type === 'password') redactor.learnPasswords([value]);
}

async function afterFailure(page: Page, error: Error): Promise<string> {
  return `Failed: ${pageContent(error.message)}\n\n${pageObservation(await toStepResult(page))}`;
}

/** The session of the page, once a new browser shows with it what a visitor without it does not see. */
async function provenSession(session: RunSession, page: Page, call: ToolCall): Promise<FlowBaselineState> {
  const { locator } = validateToolInput(SIGNED_IN, call.input) as { locator: string };
  const state = await page.context().storageState({ indexedDB: true });
  const browser = page.context().browser()!;
  // The personas start at the address of the walk. Where that one looks the same to everyone, this page tells.
  for (const address of new Set([session.args.url, page.url()])) {
    if (!(await shows(session, browser, address, locator, PROOF_SHOWS_WITHIN_MS, state))) continue;
    if (!(await shows(session, browser, address, locator, PROOF_STAYS_AWAY_MS))) return state;
    throw new Error('A visitor who is not signed in sees this too. Name something that only a signed-in user sees.');
  }
  throw new Error(
    'A new browser with this session does not show it. Either you are not signed in yet, or the locator names something else, or the application keeps the login only in the open page. In that last case Appwalk cannot test it signed in: use `stop`, and tell the user.',
  );
}

async function shows(
  session: RunSession,
  browser: Browser,
  address: string,
  locator: string,
  timeout: number,
  state?: FlowBaselineState,
): Promise<boolean> {
  const page = await openAs(session, browser, address, state);
  try {
    return await resolveLocator(page, locator)
      .first()
      .waitFor({ timeout })
      .then(
        () => true,
        () => false,
      );
  } finally {
    await page.context().close();
  }
}

async function openAs(
  session: RunSession,
  browser: Browser,
  address: string,
  state?: FlowBaselineState,
): Promise<Page> {
  const page = await session.lifecycle.createPage(await session.lifecycle.createContext(browser, state));
  await navigateOrLogin(page, session.args, false, address, session.logger);
  return page;
}

function instructionsFor(account: string): string {
  const who = account === DEFAULT_ACCOUNT ? '' : ` with the account the user calls "${account}"`;
  return `Before the first persona explores, sign in to the application${who}, in a browser that Appwalk drives for you. Every persona then starts signed in, and nothing you do now is in the report.

Take one step at a time with the \`act\` command, as in the walk itself. Use only what the user gave you for this: a user name and a password, a code, a link from an e-mail. When the page asks for something you do not have, ask the user for it. The browser waits for you, unless the place where you run ends it when you answer: then use \`start\` again and sign in from the beginning. Do not sign up, change the account, or do anything else than sign in. When you are in, use \`act\` with \`signedIn\`. If it is not possible, use \`stop\` and tell the user why.

${PAGE_CONTENT_GUIDANCE}`;
}
