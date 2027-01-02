import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import marketplace from '../../.claude-plugin/marketplace.json' with { type: 'json' };
import packageJson from '../../package.json' with { type: 'json' };
import { buildPlugin } from '../../scripts/build-plugin.js';
import { guideText } from '../../src/chat/guide.js';

function built(appwalkPackage?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-plugin-'));
  try {
    buildPlugin(directory, appwalkPackage);
    const read = (path: string) => readFileSync(join(directory, path), 'utf8');
    const manifest = JSON.parse(read('.claude-plugin/plugin.json')) as Record<string, string>;
    const portable = JSON.parse(read('plugin.json')) as {
      name: string;
      version: string;
      extensions: { 'com.openai': { interface: Record<'shortDescription' | 'composerIcon' | 'logo', string> } };
    };
    const [, frontMatter, guide] = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/.exec(read('skills/walk/SKILL.md'))!;
    return {
      manifest,
      portable,
      skill: parse(frontMatter!) as { name: string; description: string },
      guide: guide!,
      hasIcon: existsSync(join(directory, manifest.icon!)),
      hasPortableIcons: [
        portable.extensions['com.openai'].interface.composerIcon,
        portable.extensions['com.openai'].interface.logo,
      ].every((icon) => existsSync(join(directory, icon))),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('the plugin runs exactly the version of Appwalk it is released with', () => {
  const { manifest, guide } = built();
  assert.equal(manifest.version, packageJson.version);
  const packages = [...guide.matchAll(/npx (?:-\S+ )*(\S+)/g)].map(([, name]) => name);
  assert.ok(packages.length >= 2);
  assert.deepEqual([...new Set(packages)], [`${packageJson.name}@${packageJson.version}`]);
});

test('the plugin tells the assistant the same as `appwalk chat`', () => {
  const spec = `${packageJson.name}@${packageJson.version}`;
  assert.equal(built().guide.replaceAll(spec, packageJson.name), `${guideText()}\n`);
});

test('an assistant loads the skill as it is, without running anything', () => {
  const { skill, guide } = built();
  assert.equal(skill.name, 'walk');
  assert.ok(skill.description.length <= 1024, 'the limit of the Agent Skills format');
  // Claude Code runs !`command` in a skill at once and puts arguments in place of $1 and $ARGUMENTS.
  assert.doesNotMatch(guide, /!`|\$\d|\$ARGUMENTS/);
});

test('the plugin can be built for another package, to try it before a release', () => {
  assert.match(built('file:/tmp/appwalk.tgz').guide, /npx -y file:\/tmp\/appwalk\.tgz chat <command>/);
});

test('the marketplace of the repository offers the plugin under its own name, from the branch of the releases', () => {
  const { manifest, hasIcon } = built();
  const [plugin] = marketplace.plugins;
  assert.equal(plugin?.name, manifest.name);
  assert.deepEqual(plugin?.source, { source: 'github', repo: 'kubstack/appwalk', ref: 'plugin' });
  assert.ok(hasIcon);
});

test('ChatGPT finds the same plugin in its own manifest, with an icon', () => {
  const { manifest, portable, hasPortableIcons } = built();
  assert.equal(portable.name, manifest.name);
  assert.equal(portable.version, manifest.version);
  assert.ok(hasPortableIcons);
  assert.ok(portable.extensions['com.openai'].interface.shortDescription.length <= 30, 'the limit of its directory');
});
