import type { EvidenceEntry } from '../evidence/log.js';
import type { ResponseFixture, ResponseVariant } from '../response/variants.js';
import type { AddressKeys } from '../security/address-parameters.js';
import type { UploadInputPolicy } from '../security/upload-inputs.js';
import type { CreatedNumberSource } from '../verify/created-numbers.js';
import type { LastingLocators } from '../verify/lasting-names.js';

/** How one account signs in inside the generated suite. */
export interface CodegenAccount {
  username?: string;
  password?: string;
  /** The page with the login form, when it is not the page the tests start on. */
  loginUrl?: string;
  storageStatePath?: string;
  /** Set by writeGeneratedSuite when the stored session has been copied beside the generated spec. */
  storageStateArtifactPath?: string;
}

export interface CodegenOptions {
  url: string;
  /** The keys in `url` and in the login pages. A test has them as references, and reads them when it runs. */
  addressKeys?: AddressKeys;
  /** The accounts the flows sign in as, by name. A flow's account is `flow.account`, or `default`. */
  accounts?: Record<string, CodegenAccount>;
  /** Origins besides `url`'s own that a `navigate` or `apiRequest` step may reach; any other step target is refused. */
  allowedOrigins?: string[];
  /** Where `uploadFile` steps find their files. Required to generate a flow that uploads; the files are
   * copied beside the spec so the suite does not depend on this directory afterwards. */
  uploadInputs?: UploadInputPolicy;
  /** The command each test runs first, to put the data back. `writeGeneratedSuite` makes `directory` relative to the tests. */
  restoreData?: { command: string; directory: string };
}

export interface FlowEntries {
  /** Human-readable flow summary — codegen turns it into a stable test title. */
  name: string;
  /** Short stable title supplied by the agent, when available. */
  title?: string;
  entries: EvidenceEntry[];
  /** URL captured at the flow's starting point, when it differs from the global CLI URL. */
  startUrl?: string;
  /** Names the flow gave to records it created (see `findOwnNames`). Its test makes them new on every run; a derived
   * flow has none, since the captured responses it runs on hold the names used while exploring. */
  ownNames?: string[];
  /** Numbers the application gave to records the flow created and used, with where its test reads the new ones. */
  createdNumbers?: CreatedNumberSource[];
  /** What lasts of the names its steps look for (see `findLastingLocators`), by the locator with the whole name. */
  lastingLocators?: LastingLocators;
  /** Observed JSON responses to replay deterministically before the flow starts. */
  responseFixtures?: ResponseFixture[];
  /** Stable identity of the baseline fixture set shared by this flow and its variants. */
  fixtureBaseId?: string;
  /** Original fixtures used to derive a variant. Present when a variant is generated standalone. */
  baseResponseFixtures?: ResponseFixture[];
  /** Validated response patch that produced this derived flow. */
  responseVariant?: ResponseVariant;
  origin?: 'discovered' | 'derived';
  /** The user said what to expect, so the checks of the flow say what the user did and not what the agent came across. */
  checksUserExpectations?: boolean;
  /** The agent reported a problem in the flow, so a check that did not hold is what the application gets wrong. */
  reportsProblem?: boolean;
  /** The failed checks that show that problem, by their number in the flow (`checksOf`). Undefined when the agent did
   * not say which. */
  problemChecks?: number[];
  /** The checks whose numbers changed in the replay by as much as while exploring, by their number in the flow
   * (`checksOf`). The test looks for that change, not for the numbers. */
  changeChecks?: number[];
  /** Name of a Playwright `devices` entry the flow was discovered/replayed under (e.g. "iPhone 17").
   * A device profile is only settable at context creation, so a flow that needs one gets its own
   * explicit context in the generated test instead of the shared ambient `page` fixture — otherwise
   * the regression test would silently run on a plain desktop context. */
  devicePreset?: string;
  /** IANA time zone the flow was discovered and replayed in. It needs a context of its own for the same reason. */
  timezone?: string;
  /** The account the flow signs in as (`default` when omitted): its login or session is what the generated test uses. */
  account?: string;
  /** Names the sign-in the flow started from. Flows with the same one shared a session in the walk, so their tests may
   * share one too. Undefined when the walk did not sign in with a password, or is from before this was noted. */
  signIn?: string;
}

export interface GeneratedSpecArtifact {
  relativePath: string;
  content: string;
}

/** An existing file the generated suite needs beside the spec, copied rather than generated. */
export interface GeneratedSpecFileCopy {
  relativePath: string;
  sourcePath: string;
}

/** One of the files with tests. */
export interface GeneratedSpec {
  relativePath: string;
  content: string;
  /** What its tests should do; every file holds one kind only. */
  expected: ExpectedTestResult;
  testCount: number;
}

export interface GeneratedSpecBundle {
  /** A file without tests is not among them. */
  specs: GeneratedSpec[];
  artifacts: GeneratedSpecArtifact[];
  fileCopies: GeneratedSpecFileCopy[];
  /** Titles of the tests emitted as `test.fixme`, because they use a value that had to be redacted. */
  fixmeTests: string[];
  /** The parameters of the address whose key the tests need and the suite was not given. */
  missingKeys: string[];
  /** The tests in the order of their flows. A flow whose problem no check shows has none. */
  tests: GeneratedTest[];
}

/** What a test should do as long as the application stays as it is: a test of a problem fails until that is fixed. */
export type ExpectedTestResult = 'pass' | 'fail';

export interface GeneratedTest {
  title: string;
  code: string;
  /** Emitted as `test.fixme`. */
  skipped: boolean;
  expected: ExpectedTestResult;
  /** The position of its flow in the flows that were passed in. */
  flowIndex: number;
}
