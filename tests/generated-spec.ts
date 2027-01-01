import { generateSpecBundle } from '../src/codegen/spec.js';
import type { CodegenOptions, FlowEntries, GeneratedSpecBundle } from '../src/codegen/suite-types.js';

/** The code of all tests of a suite, whichever file they are in. */
export function specText({ specs }: Pick<GeneratedSpecBundle, 'specs'>): string {
  return specs.map(({ content }) => content).join('\n');
}

export function generateSpec(flows: FlowEntries[], options: CodegenOptions): string {
  return specText(generateSpecBundle(flows, options));
}
