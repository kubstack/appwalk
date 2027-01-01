import type { ResponseFixture, ResponseVariant } from '../response/variants.js';
import { assertRelativeUploadPath, type UploadInputPolicy } from '../security/upload-inputs.js';
import { GENERATED_UPLOADS_DIRECTORY } from './generated-file-names.js';
import { validateCodegenStep } from './statements.js';
import type { FlowEntries, GeneratedSpecArtifact, GeneratedSpecFileCopy } from './suite-types.js';

/** Whether the test of a flow sends files, which it finds next to itself. */
export function sendsFiles({ entries }: FlowEntries): boolean {
  return entries.some(({ toolCall, error }) => toolCall?.name === 'uploadFile' && !error);
}

/** The files the flows' successful `uploadFile` steps send, as copies to place under `uploads/`. Fails when a
 * file can no longer be found: a generated test pointing at a missing file would only fail later, elsewhere. */
export function planUploadCopies(
  flows: FlowEntries[],
  uploadInputs: UploadInputPolicy | undefined,
): GeneratedSpecFileCopy[] {
  const paths = new Set<string>();
  for (const flow of flows) {
    for (const entry of flow.entries) {
      if (entry.toolCall?.name !== 'uploadFile' || entry.error) continue;
      const { input } = validateCodegenStep('uploadFile', entry.toolCall.input);
      for (const value of input.filePaths as unknown[])
        paths.add(assertRelativeUploadPath(value, 'Cannot generate uploadFile'));
    }
  }
  if (paths.size === 0) return [];
  if (!uploadInputs) {
    throw new Error(
      'Cannot generate uploadFile: the flows upload files, but no upload input directory was provided. Pass --uploads-dir.',
    );
  }
  return uploadInputs.resolve([...paths].sort()).map((file) => ({
    relativePath: `${GENERATED_UPLOADS_DIRECTORY}/${file.relativePath}`,
    sourcePath: file.absolutePath,
  }));
}

function fixtureFileContent(fixtures: ResponseFixture[]): string {
  return JSON.stringify(fixtures, null, 2) + '\n';
}

function variantFileContent(baselineFile: string, variant: ResponseVariant): string {
  return (
    JSON.stringify(
      {
        base: baselineFile,
        sourceMethod: variant.sourceMethod,
        sourceUrl: variant.sourceUrl,
        sourceOccurrence: variant.sourceOccurrence,
        patches: variant.patches,
      },
      null,
      2,
    ) + '\n'
  );
}

interface FixtureScenarioPlan {
  scenarioNames: string[];
  artifacts: GeneratedSpecArtifact[];
}

/**
 * Only a derived flow (a response variant) replays captured responses: that is what it tests. A discovered flow's test
 * runs against the real application, so its writes reach the server and its reads show what the server really holds;
 * the responses captured with it are written only as the base a variant patches.
 */
export function planFixtureScenarios(flows: FlowEntries[]): FixtureScenarioPlan {
  const scenarioNames = new Array<string>(flows.length);
  const artifacts: GeneratedSpecArtifact[] = [];
  const baseScenarioNames = new Map<string, string>();
  const variantCounts = new Map<string, number>();
  const discoveredFixtures = new Map(
    flows.flatMap((flow) =>
      flow.origin !== 'derived' && flow.fixtureBaseId ? [[flow.fixtureBaseId, flow.responseFixtures] as const] : [],
    ),
  );

  for (let index = 0; index < flows.length; index += 1) {
    const flow = flows[index]!;
    if (flow.origin !== 'derived' || !flow.responseVariant) continue;
    const baseKey = flow.fixtureBaseId ?? `flow-${index + 1}`;
    const baseFixtures = flow.baseResponseFixtures ?? discoveredFixtures.get(baseKey) ?? [];
    if (baseFixtures.length === 0) continue;

    let baseScenario = baseScenarioNames.get(baseKey);
    if (!baseScenario) {
      baseScenario = `flow-${String(baseScenarioNames.size + 1).padStart(3, '0')}.base`;
      baseScenarioNames.set(baseKey, baseScenario);
      artifacts.push({ relativePath: `fixtures/${baseScenario}.json`, content: fixtureFileContent(baseFixtures) });
    }
    const variantNumber = (variantCounts.get(baseKey) ?? 0) + 1;
    variantCounts.set(baseKey, variantNumber);
    const scenario = `${baseScenario.replace(/\.base$/, '')}-variant-${String(variantNumber).padStart(3, '0')}`;
    artifacts.push({
      relativePath: `fixtures/${scenario}.json`,
      content: variantFileContent(`${baseScenario}.json`, flow.responseVariant),
    });
    scenarioNames[index] = scenario;
  }

  return { scenarioNames, artifacts };
}
