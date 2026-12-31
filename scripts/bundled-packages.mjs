// The dependencies whose code the build puts into the bundle, so that a user installs only what Appwalk runs instead
// of about 100 MB of types and source maps.
//
// In the repository they are normal dependencies: users do get their code, and Dependabot has to title their updates
// (and those of the packages they use) as a fix, which is what releases them. The published package must not list them,
// or npm would install them again next to the bundle. npm runs this file around packing: `prepack`
// takes them out of package.json and `postpack` puts the file back.
//
// Only the packed file may be published (`npm publish ./<file>.tgz`). A plain `npm publish` reads package.json again
// after `postpack` and would tell the registry, which npm asks when installing, that the packages are still needed.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const BUNDLED_PACKAGES = ['@anthropic-ai/sdk', '@google/genai', 'openai', 'tldts'];

const manifestPath = join(resolve(import.meta.dirname, '..'), 'package.json');
const originalPath = `${manifestPath}.original`;

function restoreManifest() {
  if (existsSync(originalPath)) renameSync(originalPath, manifestPath);
}

function leaveOutBundledPackages() {
  // What an interrupted pack left behind; without this, its shortened file would be kept as the original.
  restoreManifest();
  const original = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(original);
  for (const name of BUNDLED_PACKAGES) delete manifest.dependencies[name];
  writeFileSync(originalPath, original);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

if (process.argv[2] === 'prepack') leaveOutBundledPackages();
if (process.argv[2] === 'postpack') restoreManifest();
if (process.argv[2] === 'refuse-publish') {
  console.error('Publish the packed file instead: npm pack, then npm publish ./<file>.tgz. See .github/RELEASING.md.');
  process.exitCode = 1;
}
