import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadSafetyConfig } from './run-session.js';
import type {
  DiscoveryManifest,
  DiscoveryManifestFlow,
  DiscoveryManifestRun,
  DiscoveryManifestConditions,
} from './manifest.js';
import { resolveAuthMethod } from '../auth-method.js';
import { runOutcome } from './run-summaries.js';
import type { ExplorationBatch, ExplorationRun } from './orchestrate.js';
import { referenceAddressKeys } from '../security/address-keys.js';
import { referenceCredentials } from '../security/credential-references.js';
import { addressKeysIn, type RunOptions } from './run-options.js';
import { runSecrets, toPersistedAddress } from './persisted-entry.js';
import type { FlowFinding } from './run-types.js';

/** A flow's finding as the manifest records it: on the flow it belongs to, so without the run's flow index. */
function manifestFinding(finding: FlowFinding | undefined): DiscoveryManifestFlow['finding'] {
  if (!finding) return undefined;
  const { status, summary, failure } = finding;
  return { status, summary, ...(failure === undefined ? {} : { failure }) };
}

/** What the persona reported in a flow: a problem of the flow, or the fault of a page, which is a finding of the run. */
function problemOfFlow({ findings, pageFaults }: ExplorationRun, flowIndex: number): FlowFinding | undefined {
  const ownFinding = findings.find((finding) => finding.flowIndex === flowIndex);
  if (ownFinding) return ownFinding;
  const summary = pageFaults.find((fault) => fault.flowIndex === flowIndex && fault.reported !== undefined)?.reported;
  return summary === undefined ? undefined : { flowIndex, status: 'confirmed', summary };
}

/** The faulty pages of a flow that its replay came across too. */
function manifestPageFaults({ pageFaults }: ExplorationRun, flowIndex: number): DiscoveryManifestFlow['pageFaults'] {
  const faults = pageFaults
    .filter((fault) => fault.flowIndex === flowIndex)
    .map(({ sighting, reported }) => ({ ...sighting, ...(reported === undefined ? {} : { reported: true as const }) }));
  return faults.length > 0 ? faults : undefined;
}

/** The rules of a file are kept themselves, because the file may say something else later. */
function conditionsOf(args: RunOptions): DiscoveryManifestConditions {
  const { browserEngine, allowDestructive, allowOrigins, loadOnlyFrom, uploadsDir } = args;
  return {
    browserEngine,
    allowDestructive,
    allowOrigins,
    loadOnlyFrom,
    safetyRules: loadSafetyConfig(args),
    // The files of a walk may be used on another computer, from the same folder of the project.
    uploadsDir: uploadsDir && relative(process.cwd(), uploadsDir),
  };
}

function manifestFor(batch: ExplorationBatch): DiscoveryManifest {
  let nextFlowId = 1;
  const flows: DiscoveryManifestFlow[] = [];
  const runs: DiscoveryManifestRun[] = batch.runs.map((run) => {
    const flowIds: number[] = [];
    for (const [runFlowIndex, flow] of (run.discovery?.flows ?? []).entries()) {
      const id = nextFlowId;
      nextFlowId += 1;
      flowIds.push(id);
      const confirmed = run.confirmedFlows.find(
        (candidate) => candidate.origin === 'discovered' && candidate.sourceFlowIndex === runFlowIndex,
      );
      flows.push({
        id,
        runId: run.runId,
        runFlowIndex,
        name: flow.finalText || 'Flow ' + (runFlowIndex + 1),
        title: flow.title,
        verified: flow.verified,
        replayConfirmed: run.replayConfirmedIds.includes(runFlowIndex + 1),
        startIndex: flow.startIndex,
        endIndex: flow.endIndex,
        startUrl: toPersistedAddress(flow.startAddress, batch.redactor, runSecrets(run.args)),
        startSnapshot: referenceCredentials(flow.startSnapshot, {}),
        signIn: confirmed?.signIn,
        ownNames: confirmed?.ownNames,
        createdNumbers: confirmed?.createdNumbers,
        lastingLocators: confirmed?.lastingLocators,
        changeChecks: confirmed?.changeChecks,
        responseFixtures: confirmed?.responseFixtures,
        origin: 'discovered',
        finding: manifestFinding(problemOfFlow(run, runFlowIndex)),
        problemChecks: flow.problemChecks,
        pageFaults: manifestPageFaults(run, runFlowIndex),
      });
    }
    for (const derived of run.confirmedFlows.filter((flow) => flow.origin === 'derived')) {
      const source = flows.find((flow) => flow.runId === run.runId && flow.runFlowIndex === derived.sourceFlowIndex);
      if (!source) continue;
      const id = nextFlowId;
      nextFlowId += 1;
      flowIds.push(id);
      flows.push({
        id,
        runId: run.runId,
        runFlowIndex: source.runFlowIndex,
        name: derived.name,
        title: derived.title,
        verified: true,
        replayConfirmed: true,
        startIndex: source.startIndex,
        endIndex: source.endIndex,
        startUrl: derived.startUrl ?? source.startUrl,
        signIn: derived.signIn,
        responseFixtures: derived.responseFixtures,
        origin: 'derived',
        sourceFlowId: source.id,
        scenarioId: derived.scenarioId,
        responseVariant: derived.responseVariant,
        problemChecks: derived.problemChecks,
      });
    }
    const outcome = runOutcome(run);
    return {
      id: run.runId,
      name: run.runName,
      account: run.args.accountName,
      auth: resolveAuthMethod({
        storageState: run.args.storageStatePath,
        email: run.args.email,
        password: run.args.password,
      }),
      persona: run.args.personaName,
      personaIntent: outcome.personaIntent,
      devicePreset: outcome.devicePreset,
      timezone: outcome.timezone,
      maxSteps: run.args.maxSteps,
      scope: run.args.scope,
      expectations: run.args.expectations,
      exhausted: outcome.exhausted,
      stopReason: outcome.stopReason,
      flowIds,
      error: run.error,
    };
  });

  return {
    version: 3,
    executionId: batch.executionId,
    url: referenceAddressKeys(batch.args.url, addressKeysIn(batch.args)),
    createdAt: new Date().toISOString(),
    exhausted: batch.runs.some((run) => Boolean(run.discovery?.exhausted)),
    conditions: conditionsOf(batch.args),
    intent: {
      scope: batch.args.scope,
      expectations: batch.args.expectations,
    },
    runs,
    flows,
  };
}

export function writeDiscoveryArtifacts(batch: ExplorationBatch): string {
  const manifestPath = join(batch.args.output, 'discovery.json');
  const manifest = batch.redactor.redact(manifestFor(batch), { preservePathFields: true }) as DiscoveryManifest;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return manifestPath;
}
