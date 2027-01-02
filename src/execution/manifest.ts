import { readFileSync, statSync } from 'node:fs';
import type { Accounts } from '../accounts.js';
import type { PersonaIntent } from '../agent/personas.js';
import { formatArtifactIssues, MAX_ARTIFACT_FILE_BYTES, validateDiscoveryManifest } from '../artifacts/validation.js';
import type { AuthMethod } from '../auth-method.js';
import type { FlowEntries } from '../codegen/suite-types.js';
import type { EvidenceEntry } from '../evidence/log.js';
import type { ReportStopReason } from '../report/contract.js';
import type { ResponseFixture, ResponseVariant } from '../response/variants.js';
import type { CreatedNumberSource } from '../verify/created-numbers.js';
import type { LastingLocators } from '../verify/lasting-names.js';
import type { PageFaultSighting } from '../verify/page-fault-sightings.js';
import type { RunOptions } from './run-options.js';
import { codegenStartUrl, fixtureBaseId } from './run-types.js';

export interface DiscoveryManifestFlow {
  id: number;
  runId: string;
  runFlowIndex: number;
  name: string;
  title?: string;
  verified: boolean;
  replayConfirmed: boolean;
  startIndex: number;
  endIndex: number;
  startUrl: string;
  /** The page it started on, which no step of the evidence shows. Not in the files of older versions. */
  startSnapshot?: string;
  /** The sign-in the flow started from, which the tests of flows with the same one share (see `signInName`). */
  signIn?: string;
  /** Names the flow gave to records it created (see `findOwnNames`); its test makes them new on every run. */
  ownNames?: string[];
  /** The numbers of the records it created and used, with where its test reads the new ones. */
  createdNumbers?: CreatedNumberSource[];
  /** What lasts of the names its steps look for (see `findLastingLocators`), by the locator with the whole name. */
  lastingLocators?: LastingLocators;
  /** The checks its test makes by the change of their numbers, by their number in the flow (`checksOf`). */
  changeChecks?: number[];
  responseFixtures?: ResponseFixture[];
  origin?: 'discovered' | 'derived';
  sourceFlowId?: number;
  scenarioId?: string;
  responseVariant?: ResponseVariant;
  finding?: {
    status: 'confirmed' | 'suspected';
    summary: string;
    failure?: string;
  };
  /** The failed checks that show the problem, by their number in the flow (`checksOf`). */
  problemChecks?: number[];
  /** The faulty pages that it and its replay came across. */
  pageFaults?: DiscoveryManifestPageFault[];
}

export interface DiscoveryManifestPageFault extends PageFaultSighting {
  /** Set when this fault is the problem the persona reported in the flow, which is then told in `finding` too. */
  reported?: true;
}

/** How the walk used the application, and what it was allowed to do there, so that its steps are repeated the same way. */
export type DiscoveryManifestConditions = Pick<
  RunOptions,
  'browserEngine' | 'allowDestructive' | 'allowOrigins' | 'loadOnlyFrom' | 'safetyRules' | 'uploadsDir'
>;

export interface DiscoveryManifest {
  version: 3;
  executionId?: string;
  url: string;
  createdAt: string;
  exhausted: boolean;
  /** Not in the files of older versions. */
  conditions?: DiscoveryManifestConditions;
  intent: {
    scope?: string;
    expectations: string[];
  };
  runs: DiscoveryManifestRun[];
  flows: DiscoveryManifestFlow[];
}

export interface DiscoveryManifestRun {
  id: string;
  name: string;
  /** The account the run signed in as, and how: `generate` must be given that account's login or session again. */
  account: string;
  auth: AuthMethod;
  persona?: string;
  personaIntent?: PersonaIntent;
  /** The persona's Playwright device profile, so `generate` reproduces the emulation the run explored with. */
  devicePreset?: string;
  /** The persona's time zone, for the same reason. */
  timezone?: string;
  maxSteps: number;
  scope?: string;
  expectations: string[];
  exhausted: boolean;
  stopReason?: ReportStopReason;
  flowIds: number[];
  error?: string;
}

export function loadManifest(path: string): DiscoveryManifest {
  if (statSync(path).size > MAX_ARTIFACT_FILE_BYTES) {
    throw new Error(`Discovery manifest exceeds the ${MAX_ARTIFACT_FILE_BYTES} byte safety limit: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    throw new Error(`Invalid discovery manifest ${path}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const issues = validateDiscoveryManifest(parsed);
  if (issues.length > 0) throw new Error(`Invalid discovery manifest ${path}: ${formatArtifactIssues(issues)}`);
  return parsed as DiscoveryManifest;
}

/**
 * The flows a manifest's selected entries describe, each with the evidence of its own steps and with what its run
 * carries: device, account, and the grouping of a base flow with its variants. This is the mirror of what `run`
 * hands to code generation straight from its exploration.
 */
export function flowsFromManifest(
  manifest: DiscoveryManifest,
  entries: EvidenceEntry[],
  selected: DiscoveryManifestFlow[],
  accounts: Accounts = {},
): FlowEntries[] {
  const runs = new Map(manifest.runs.map((run) => [run.id, run]));
  return selected.map((flow) => {
    const run = runs.get(flow.runId)!;
    const flowEntries = entries.filter((entry) =>
      flow.origin === 'derived'
        ? entry.runId === flow.runId && entry.scenarioId === flow.scenarioId
        : entry.runId === flow.runId && entry.scenarioId === undefined && entry.flowIndex === flow.runFlowIndex,
    );
    const source = flow.origin === 'derived' ? manifest.flows.find(({ id }) => id === flow.sourceFlowId) : undefined;
    return {
      name: `${run.name}: ${flow.name}`,
      title: flow.title,
      entries: flowEntries,
      startUrl: codegenStartUrl(flow.runFlowIndex, flow.startUrl, accounts[run.account]?.loginUrl),
      ownNames: flow.ownNames,
      createdNumbers: flow.createdNumbers,
      lastingLocators: flow.lastingLocators,
      changeChecks: flow.changeChecks,
      responseFixtures: flow.responseFixtures,
      origin: flow.origin,
      fixtureBaseId: fixtureBaseId(flow.runId, flow.runFlowIndex),
      checksUserExpectations: run.expectations.length > 0,
      reportsProblem: (source ?? flow).finding !== undefined,
      problemChecks: flow.problemChecks,
      baseResponseFixtures: source?.responseFixtures,
      responseVariant: flow.responseVariant,
      devicePreset: run.devicePreset,
      timezone: run.timezone,
      account: run.account,
      signIn: flow.signIn,
    };
  });
}
