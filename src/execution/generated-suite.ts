import { DEFAULT_ACCOUNT, type Accounts } from '../accounts.js';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { GENERATED_CREDENTIALS_FILE, generatedStorageStateFile } from '../codegen/generated-file-names.js';
import { generateSpecBundle } from '../codegen/spec.js';
import type {
  CodegenAccount,
  CodegenOptions,
  ExpectedTestResult,
  FlowEntries,
  GeneratedSpecBundle,
  GeneratedTest,
} from '../codegen/suite-types.js';
import { SPEC_LABEL, type ArtifactRow } from '../report/terminal-summary.js';
import { GENERATED_IGNORE_CONTENT, GENERATED_IGNORE_FILE } from '../codegen/generated-file-names.js';

/** Why a flow with a problem has no test, although the replay repeated it. */
export const NO_FAILING_CHECK =
  'None of its checks fails because of the problem, so a test would pass while the problem is still there.';

/** A flow that could not be turned into a test; `index` is its position in the flows that were passed in. */
export interface SkippedFlow {
  index: number;
  name: string;
  reason: string;
}

export interface GeneratedSuiteOutput {
  /** The files with the tests: of what works, and of the problems. Empty when no flow has a test. */
  specs: Array<{ path: string; expected: ExpectedTestResult; testCount: number }>;
  /** Flows left out because they could not be generated; the rest of the suite was written without them. */
  skippedFlows: SkippedFlow[];
  /** Positions of the flows with a problem that none of their checks shows, so that they have no test. */
  uncheckedProblems: number[];
  fixtureHelperPath?: string;
  credentialsPath?: string;
  /** The parameters of the address whose key was not given, so that the tests have to get it when they run. */
  missingKeys: string[];
  /** The stored sessions copied beside the spec, one per account that signs in with one. */
  storageStatePaths: string[];
  /** Titles of tests emitted as `test.fixme` because they use a value that had to be redacted. */
  fixmeTests: string[];
  tests: GeneratedTest[];
}

function storageStateFileContent(path: string): string {
  try {
    return JSON.stringify(JSON.parse(readFileSync(path, 'utf8')), null, 2) + '\n';
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read storage state ${path}: ${detail}`, { cause: error });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Generates what can be generated. A flow that fails on its own is skipped (with its response variants, which are
 * derived from it), so one unusable flow does not cost the suite, or the report of the run, all the others. A
 * problem that every flow shares (the target URL, say) leaves nothing to generate and fails as a whole.
 */
function generateIsolated(
  flows: FlowEntries[],
  options: CodegenOptions,
): { bundle: GeneratedSpecBundle; usable: FlowEntries[]; skipped: SkippedFlow[] } {
  try {
    return { bundle: generateSpecBundle(flows, options), usable: flows, skipped: [] };
  } catch (error) {
    const failures = new Map<number, string>();
    flows.forEach((flow, index) => {
      try {
        generateSpecBundle([flow], options);
      } catch (flowError) {
        failures.set(index, errorMessage(flowError));
      }
    });
    // A variant is a patch on its base flow's captured responses; without the base it has nothing to patch.
    flows.forEach((flow, index) => {
      if (failures.has(index) || flow.origin !== 'derived' || flow.baseResponseFixtures?.length) return;
      const baseFailed = flows.some(
        (other, otherIndex) =>
          failures.has(otherIndex) && other.origin !== 'derived' && other.fixtureBaseId === flow.fixtureBaseId,
      );
      if (baseFailed) failures.set(index, 'its base flow could not be generated');
    });
    const usable = flows.filter((_, index) => !failures.has(index));
    if (usable.length === 0) {
      const reasons = [...new Set(failures.values())].slice(0, 3).join('; ');
      throw new Error(`No flow could be generated: ${reasons || errorMessage(error)}`, { cause: error });
    }
    const skipped = [...failures].map(([index, reason]) => ({ index, name: flows[index]!.name, reason }));
    return { bundle: generateSpecBundle(usable, options), usable, skipped };
  }
}

/** What the suite needs to know of the accounts: each one's login, or the stored session (read here, copied below). */
export function toCodegenAccounts(accounts: Accounts): Record<string, CodegenAccount> {
  return Object.fromEntries(
    Object.entries(accounts).map(([name, account]) => [
      name,
      {
        username: account.email,
        password: account.password,
        loginUrl: account.loginUrl,
        storageStatePath: account.storageState,
      },
    ]),
  );
}

/** A `.gitignore` that is already in the directory belongs to the user. */
function writeIgnoreFile(directory: string): void {
  const path = join(directory, GENERATED_IGNORE_FILE);
  if (!existsSync(path)) writeFileSync(path, GENERATED_IGNORE_CONTENT);
}

export function writeGeneratedSuite(
  directory: string,
  allFlows: FlowEntries[],
  options: CodegenOptions,
): GeneratedSuiteOutput {
  // Only the accounts some flow signs in as; a stored session is copied beside the spec so the suite carries it.
  const usedNames = new Set(allFlows.map((flow) => flow.account ?? DEFAULT_ACCOUNT));
  const accounts: Record<string, CodegenAccount> = {};
  const storageStates: Array<{ relativePath: string; content: string }> = [];
  for (const name of usedNames) {
    const account = options.accounts?.[name];
    if (!account) continue;
    if (account.storageStatePath) {
      const relativePath = generatedStorageStateFile(name);
      storageStates.push({ relativePath, content: storageStateFileContent(account.storageStatePath) });
      accounts[name] = { ...account, storageStateArtifactPath: relativePath };
    } else {
      accounts[name] = account;
    }
  }
  const restoreData = options.restoreData && {
    ...options.restoreData,
    directory: relative(resolve(directory), options.restoreData.directory).replaceAll('\\', '/'),
  };
  const { bundle, usable, skipped: skippedFlows } = generateIsolated(allFlows, { ...options, accounts, restoreData });
  for (const { relativePath, content } of bundle.specs) writeFileSync(join(directory, relativePath), content);

  // What the tests need is of no use without them.
  const artifacts = bundle.specs.length > 0 ? [...bundle.artifacts, ...storageStates] : [];
  const sensitive = new Set([GENERATED_CREDENTIALS_FILE, ...storageStates.map(({ relativePath }) => relativePath)]);
  if (artifacts.some(({ relativePath }) => sensitive.has(relativePath))) writeIgnoreFile(directory);
  for (const artifact of artifacts) {
    const artifactPath = join(directory, artifact.relativePath);
    mkdirSync(dirname(artifactPath), { recursive: true });
    if (sensitive.has(artifact.relativePath)) {
      writeFileSync(artifactPath, artifact.content, { mode: 0o600 });
      chmodSync(artifactPath, 0o600);
    } else {
      writeFileSync(artifactPath, artifact.content);
    }
  }

  for (const copy of bundle.fileCopies) {
    const copyPath = join(directory, copy.relativePath);
    mkdirSync(dirname(copyPath), { recursive: true });
    copyFileSync(copy.sourcePath, copyPath);
  }

  const tests = bundle.tests.map((test) => ({ ...test, flowIndex: allFlows.indexOf(usable[test.flowIndex]!) }));
  const settled = new Set([...tests.map(({ flowIndex }) => flowIndex), ...skippedFlows.map(({ index }) => index)]);
  return {
    specs: bundle.specs.map(({ relativePath, expected, testCount }) => ({
      path: join(directory, relativePath),
      expected,
      testCount,
    })),
    skippedFlows,
    uncheckedProblems: [...allFlows.keys()].filter((index) => !settled.has(index)),
    fixtureHelperPath: artifacts.some((artifact) => artifact.relativePath === 'fixtures.ts')
      ? join(directory, 'fixtures.ts')
      : undefined,
    credentialsPath: artifacts.some((artifact) => artifact.relativePath === GENERATED_CREDENTIALS_FILE)
      ? join(directory, GENERATED_CREDENTIALS_FILE)
      : undefined,
    missingKeys: bundle.missingKeys,
    storageStatePaths: bundle.specs.length > 0 ? storageStates.map((state) => join(directory, state.relativePath)) : [],
    fixmeTests: bundle.fixmeTests,
    tests,
  };
}

/** The files with the tests, for the lists of what was written. */
export function specRows({ specs }: Pick<GeneratedSuiteOutput, 'specs'>): ArtifactRow[] {
  return specs.map(({ path, expected, testCount }) => ({
    label: `${SPEC_LABEL[expected]} (${testCount})`,
    value: path,
  }));
}

/** Tells the user which tests were generated skipped, and why, or nothing when there are none. */
export function skippedTestsNotice(titles: readonly string[]): string | undefined {
  if (titles.length === 0) return undefined;
  const quoted = titles.map((title) => `"${title}"`).join(', ');
  return `${titles.length} test${titles.length === 1 ? ' was' : 's were'} generated as test.fixme because ${titles.length === 1 ? 'it uses' : 'they use'} a value Appwalk had to redact and cannot store: ${quoted}. Replace each [REDACTED] in the spec (%5BREDACTED%5D inside an address) with the real value, then change test.fixme to test.`;
}
