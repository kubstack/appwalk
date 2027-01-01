import { DEFAULT_ACCOUNT } from '../accounts.js';
import { resolveAuthMethod } from '../auth-method.js';
import { referenceAddressKeys } from '../security/address-keys.js';
import type { AddressKeys } from '../security/address-parameters.js';
import { findCredentialReferences, parameterOf, type CredentialKind } from '../security/credential-references.js';
import { escapeJsString } from './locator.js';
import type { CodegenAccount, CodegenOptions, FlowEntries } from './suite-types.js';

/** The name of the account a flow signs in as. */
export function accountNameOf(flow: FlowEntries): string {
  return flow.account ?? DEFAULT_ACCOUNT;
}

export function accountOf(options: CodegenOptions, flow: FlowEntries): CodegenAccount {
  return options.accounts?.[accountNameOf(flow)] ?? {};
}

/** Whether an account logs in with credentials. Decided once, here, so the login call and the helper it
 * imports can never disagree: the same rule the live run follows (`resolveAuthMethod`). */
export function usesCredentialLogin(account: CodegenAccount): boolean {
  return (
    resolveAuthMethod({
      storageState: account.storageStatePath,
      email: account.username,
      password: account.password,
    }) === 'credentials'
  );
}

/** The addresses a test opens before the first step of its flow, in this order. */
export interface OpeningAddresses {
  /** The page with the login form, when it is one of its own. */
  login?: string;
  /** The one the user gave. */
  url: string;
  /** Where the flow starts. */
  start: string;
}

/** The addresses a test of a flow opens before its first step, with the keys in them as references. */
export function openingAddresses(flow: FlowEntries, options: CodegenOptions): OpeningAddresses {
  const account = accountOf(options, flow);
  const referenced = (address: string) => referenceAddressKeys(address, options.addressKeys);
  return {
    ...(usesCredentialLogin(account) && account.loginUrl ? { login: referenced(account.loginUrl) } : {}),
    url: referenced(options.url),
    start: referenced(flow.startUrl ?? options.url),
  };
}

/** What the tests of these flows read when they run: parts of a login, and keys in the addresses. */
export function referencedCredentials(flows: FlowEntries[], options: CodegenOptions): CredentialKind[] {
  const kinds = new Set<CredentialKind>();
  for (const flow of flows) {
    const addresses = Object.values(openingAddresses(flow, options)).join(' ');
    for (const kind of findCredentialReferences(addresses)) kinds.add(kind);
    for (const entry of flow.entries) {
      if (!entry.toolCall || entry.error) continue;
      const text = JSON.stringify([entry.toolCall.input, entry.result?.expectation ?? null]);
      for (const kind of findCredentialReferences(text)) kinds.add(kind);
    }
  }
  return [...kinds];
}

/** The parameters whose keys these references name. */
export function referencedParameters(kinds: readonly CredentialKind[]): string[] {
  return kinds.flatMap((kind) => parameterOf(kind) ?? []);
}

/** What the credentials file holds: the login of every account that needs one, and the keys in the addresses. */
export interface SuiteSecrets {
  accounts?: Record<string, { username?: string; password?: string }>;
  address?: AddressKeys;
}

/** The credentials file's content, without the parts the suite does not need or was not given. */
export function suiteSecrets(
  options: CodegenOptions,
  names: ReadonlySet<string>,
  parameters: ReadonlySet<string>,
): SuiteSecrets | undefined {
  const keys = Object.entries(options.addressKeys ?? {}).filter(([name]) => parameters.has(name));
  if (names.size === 0 && keys.length === 0) return undefined;
  const accounts = [...names].map((name) => {
    const { username, password } = options.accounts?.[name] ?? {};
    return [name, { username, password }];
  });
  return {
    ...(accounts.length > 0 ? { accounts: Object.fromEntries(accounts) } : {}),
    ...(keys.length > 0 ? { address: Object.fromEntries(keys) } : {}),
  };
}

/** The generated code that names an account's stored session: beside the spec when it was copied, else its path. */
export function storageStateExpression(account: CodegenAccount): string {
  return account.storageStateArtifactPath
    ? `suiteFile('${escapeJsString(account.storageStateArtifactPath)}')`
    : `'${escapeJsString(account.storageStatePath!)}'`;
}

/** The tests of one account that signs in with a stored session, inside the block that sets that session. */
export function sessionBlock(options: CodegenOptions, account: string, tests: string[]): string {
  const signIn = options.accounts![account]!;
  const state = storageStateExpression(signIn);
  // A copied session is found through the running test, and none is running yet where the block is declared.
  const setting = signIn.storageStateArtifactPath ? `({}, use) => use(${state})` : state;
  return [
    `test.describe('${escapeJsString(account)}', () => {`,
    `  test.use({ storageState: ${setting} });`,
    '',
    ...tests,
    '});',
  ].join('\n');
}
