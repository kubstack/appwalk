// Builds the plugin that brings Appwalk to Claude and ChatGPT: a skill with the guide of `appwalk chat`, for one exact
// version of the package. Nobody edits the result. A release publishes it to the branch `plugin`, after the package it
// runs is on npm (.github/workflows/release.yml), and the plugin directory takes new versions from there.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { stringify } from 'yaml';
import packageJson from '../package.json' with { type: 'json' };
import { guideText } from '../src/chat/guide.js';

const root = resolve(import.meta.dirname, '..');
const DOCS = `${packageJson.repository.url.replace(/^git\+|\.git$/g, '')}/blob/main/docs`;

const MANIFEST = {
  // The name is permanent: whoever has the plugin would lose it with another one.
  name: 'appwalk',
  displayName: 'Appwalk',
  version: packageJson.version,
  description:
    "Built your app with AI? AI personas use it like real people and show you what's broken, with steps your AI can follow to fix it.",
  author: { name: 'Jakub Mareš', url: 'https://github.com/kubzej' },
  homepage: 'https://appwalk.dev',
  repository: packageJson.repository.url.replace(/^git\+/, ''),
  license: packageJson.license,
  keywords: ['testing', 'qa', 'bug-finding', 'exploratory-testing', 'playwright', 'web-app'],
  icon: './.claude-plugin/icon.png',
  documentationUrl: `${DOCS}/chat.md`,
  supportUrl: packageJson.bugs.url,
  privacyPolicyUrl: 'https://appwalk.dev/privacy',
};

// ChatGPT reads an icon, a website and a category only from a manifest in the portable format, which lies in the root.
// What the two have in common is taken from the one for Claude: https://developers.openai.com/plugins/build/plugins
const PORTABLE_MANIFEST = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: MANIFEST.name,
  version: MANIFEST.version,
  description: MANIFEST.description,
  author: MANIFEST.author,
  homepage: MANIFEST.homepage,
  repository: MANIFEST.repository,
  license: MANIFEST.license,
  keywords: MANIFEST.keywords,
  extensions: {
    'com.openai': {
      interface: {
        displayName: MANIFEST.displayName,
        shortDescription: 'Find bugs in your web app', // at most 30 characters
        longDescription: MANIFEST.description,
        developerName: MANIFEST.author.name,
        category: 'Developer Tools',
        capabilities: [],
        websiteURL: MANIFEST.homepage,
        supportURL: MANIFEST.supportUrl,
        privacyPolicyURL: MANIFEST.privacyPolicyUrl,
        defaultPrompt: ['Find bugs on https://your-app.example'],
        composerIcon: './assets/icon.png',
        logo: './assets/icon.png',
      },
    },
  },
};

const SKILL = {
  name: 'walk',
  description:
    'Explore a web application in a real browser as one or more personas (a newcomer, somebody on a phone, somebody who breaks forms and others), find its bugs, and write a report with the steps to repeat them and Playwright tests. Use when the user wants a website or web app tested, checked, tried out or searched for bugs or usability problems, wants to know after a fix whether the problems of an earlier walk are gone, or mentions Appwalk. Not for running tests that already exist or for only reading a page.',
};

/** Writes the plugin into an empty `directory`. `appwalkPackage` is what npx runs. */
export function buildPlugin(directory: string, appwalkPackage = `${packageJson.name}@${packageJson.version}`): void {
  const write = (path: string, text: string) => {
    const file = join(directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  rmSync(directory, { recursive: true, force: true });
  write('.claude-plugin/plugin.json', `${JSON.stringify(MANIFEST, null, 2)}\n`);
  write('plugin.json', `${JSON.stringify(PORTABLE_MANIFEST, null, 2)}\n`);
  write(
    `skills/${SKILL.name}/SKILL.md`,
    `---\n${stringify(SKILL, { lineWidth: 0 })}---\n\n${guideText(appwalkPackage)}\n`,
  );
  for (const icon of [MANIFEST.icon, PORTABLE_MANIFEST.extensions['com.openai'].interface.logo]) {
    cpSync(join(root, 'plugin/icon.png'), join(directory, icon));
  }
  cpSync(join(root, 'plugin/README.md'), join(directory, 'README.md'));
  cpSync(join(root, 'LICENSE'), join(directory, 'LICENSE'));
}

if (import.meta.filename === process.argv[1]) {
  const { values } = parseArgs({ options: { package: { type: 'string' } } });
  buildPlugin(join(root, 'dist-plugin'), values.package);
}
