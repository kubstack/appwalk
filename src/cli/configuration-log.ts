import { accountsOf, DEFAULT_ACCOUNT } from '../accounts.js';
import { resolveAuthMethod, type AuthInputs } from '../auth-method.js';
import { chip } from '../logging/logger.js';
import { renderRows, type ArtifactRow } from '../report/terminal-summary.js';
import { SAFE_METHODS_TEXT } from '../safety/methods.js';
import type { Redactor } from '../security/redaction.js';
import type { CliArgs } from './args.js';
import { createPersonaRuns } from '../execution/orchestrate.js';

interface ResolvedRunLog {
  name: string;
  persona: string;
  account: string;
  /** How the account signs in, decided the way the run decides it. */
  authentication: string;
  maxSteps: number;
  scope?: string;
  expectations: string[];
  /** True only when this run's config explicitly overrides the global scope/expect, so the panel can show the
   * global value once instead of repeating it per run. */
  scopeOverridden: boolean;
  expectationsOverridden: boolean;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** How an account signs in. A stored session wins over credentials, exactly as it does when the run starts. */
function describeAuthentication(auth: AuthInputs): string {
  const method = resolveAuthMethod(auth);
  if (method === 'credentials') {
    return `credentials (${oneLine(auth.email ?? '')})${auth.loginUrl ? ` at ${auth.loginUrl}` : ''}`;
  }
  return method === 'storageState' ? 'storage state' : 'anonymous';
}

/** The runs as the execution will start them: the same list, names, accounts and settings the orchestration uses. */
export function resolvedRuns(args: CliArgs): ResolvedRunLog[] {
  const accounts = accountsOf(args);
  return createPersonaRuns(args).map(({ name, args: run }, index) => ({
    name,
    persona: run.personaName ?? 'default',
    account: run.accountName,
    authentication: describeAuthentication(accounts[run.accountName] ?? {}),
    maxSteps: run.maxSteps,
    scope: run.scope,
    expectations: run.expectations,
    scopeOverridden: args.runs?.[index]?.scope !== undefined,
    expectationsOverridden: args.runs?.[index]?.expect !== undefined,
  }));
}

/** The Configuration panel, as text for the terminal. What the user typed (scope and expectations are free text)
 * passes through the same redactor as the log. */
export function renderConfiguration(args: CliArgs, redactor: Redactor, colorEnabled: boolean): string {
  const runs = resolvedRuns(args);
  const shown = (text: string): string => redactor.text(oneLine(text));
  const signsIn = (description: string): string => redactor.withoutAddressKeys(description);
  const safety = args.allowDestructive
    ? 'destructive requests allowed'
    : `only ${SAFE_METHODS_TEXT} pass, what could change the application is stopped and not tried`;

  const rows: ArtifactRow[] = [
    { label: 'source', value: args.configPath ?? 'CLI arguments' },
    { label: 'target', value: redactor.withoutAddressKeys(args.url) },
    { label: 'provider', value: String(args.provider) },
    { label: 'model', value: String(args.model) },
    { label: 'browser', value: args.browserEngine },
    { label: 'output root', value: args.output },
    { label: 'authentication', value: signsIn(describeAuthentication(accountsOf(args)[DEFAULT_ACCOUNT] ?? {})) },
    ...(Object.keys(args.accounts).length > 0
      ? [{ label: 'accounts', value: Object.keys(args.accounts).join(', ') }]
      : []),
    { label: 'screenshots', value: args.screenshots ? 'enabled' : 'disabled' },
    {
      label: 'response variants',
      value: (args.responseVariantMax ?? 0) > 0 ? `up to ${args.responseVariantMax}` : 'disabled',
    },
    {
      label: 'response fixture limit',
      value: args.responseFixtureMaxBytes !== undefined ? `${args.responseFixtureMaxBytes} bytes` : 'default',
    },
    {
      label: 'safety',
      value: [
        safety,
        ...(args.allowOrigins.length > 0 ? [`other allowed origins: ${args.allowOrigins.join(', ')}`] : []),
        ...(args.loadOnlyFrom ? [`loads only from: ${['the application', ...args.loadOnlyFrom].join(', ')}`] : []),
        ...(args.safetyRules?.allow ? [`always allowed: ${args.safetyRules.allow.join(', ')}`] : []),
        ...(args.safetyRules?.block ? [`always blocked: ${args.safetyRules.block.join(', ')}`] : []),
        ...(args.safetyRules?.ignoreBlocked
          ? [`not counted when blocked: ${args.safetyRules.ignoreBlocked.join(', ')}`]
          : []),
        ...(args.safetyConfigPath ? [`URL rules: ${args.safetyConfigPath}`] : []),
      ].join('; '),
    },
    ...(args.restoreData ? [{ label: 'before every flow', value: shown(args.restoreData.command) }] : []),
    { label: 'runs', value: String(runs.length) },
    ...(args.scope ? [{ label: 'scope', value: shown(args.scope) }] : []),
    ...(args.scope && args.expectations.length > 0
      ? [{ label: 'expectations', value: String(args.expectations.length) }]
      : []),
  ];
  const lines = renderRows(rows, colorEnabled);
  if (args.scope && args.expectations.length > 0) {
    args.expectations.forEach((expectation, index) => lines.push(`    ${index + 1}. ${shown(expectation)}`));
  }
  // Each run only lists what actually distinguishes it (persona, max steps) plus scope/expect
  // when THAT run overrides the global value: repeating an identical global scope three times
  // over is noise, not information.
  runs.forEach((run, index) => {
    lines.push('');
    const runRows: ArtifactRow[] = [
      { label: `run ${index + 1}`, value: run.name },
      { label: 'persona', value: run.persona },
      ...(run.account !== DEFAULT_ACCOUNT
        ? [{ label: 'account', value: `${run.account}: ${signsIn(run.authentication)}` }]
        : []),
      { label: 'max steps', value: String(run.maxSteps) },
      ...(run.scopeOverridden ? [{ label: 'scope', value: run.scope ? shown(run.scope) : 'none' }] : []),
      ...(run.expectationsOverridden ? [{ label: 'expectations', value: String(run.expectations.length) }] : []),
    ];
    lines.push(...renderRows(runRows, colorEnabled));
    if (run.expectationsOverridden) {
      run.expectations.forEach((expectation, expectationIndex) => {
        lines.push(`    ${expectationIndex + 1}. ${shown(expectation)}`);
      });
    }
  });

  return `\n${chip('Configuration', colorEnabled)}\n${lines.join('\n')}\n`;
}

/** The debug record of what the execution resolved to. No secret is in it: only whether a password was given. */
export function configurationDetails(args: CliArgs): Record<string, unknown> {
  return {
    command: args.command,
    url: args.url,
    provider: args.provider,
    model: args.model,
    browserEngine: args.browserEngine,
    output: args.output,
    configPath: args.configPath,
    screenshots: args.screenshots,
    responseVariants: args.responseVariantMax ?? 0,
    responseFixtureMaxBytes: args.responseFixtureMaxBytes,
    auth: {
      method: resolveAuthMethod({
        storageState: args.storageStatePath,
        email: args.email,
        password: args.password,
      }),
      email: args.email,
      passwordProvided: Boolean(args.password),
      loginUrl: args.loginUrl,
    },
    accounts: Object.keys(args.accounts),
    safety: {
      allowDestructive: args.allowDestructive,
      allowOrigins: args.allowOrigins,
      loadOnlyFrom: args.loadOnlyFrom,
    },
    restoreData: args.restoreData,
    runs: resolvedRuns(args),
  };
}
