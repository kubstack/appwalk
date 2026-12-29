// A tsdown plugin that writes dist/THIRD-PARTY-NOTICES.md: the licenses of the packages whose code ends up in the
// bundle. Their licenses allow that as long as the text travels with the code. The list comes from the bundle itself,
// so it follows every dependency update; a package whose license is unknown or needs a closer look fails the build.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Licenses that ask for nothing more than keeping their text with the code. */
const PERMISSIVE_LICENSES = new Set(['0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'MIT', 'Unlicense']);

/** `LICENSE`, `licence.md`, `LICENSE-MIT`, `NOTICE.txt`; not source files such as `notices.js`. */
const LICENSE_FILE = /^(licen[sc]e|copying|notice)(-[\w.]+)?(\.(md|txt))?$/i;

/** The directory of the installed package a bundled module comes from, if it comes from one. */
function packageDirectory(moduleId) {
  return /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(moduleId.replace(/^\0/, ''))?.[1];
}

/** Every license text of a package, including those of code it carries from others (`src/_vendor/qs/LICENSE.md`). */
function licenseFiles(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.slice(directory.length).includes('node_modules'))
    .sort()
    .map((path) => readFileSync(path, 'utf8').trim());
}

/** Some packages carry their license only as the last section of the README. */
function readmeLicense(directory) {
  const readme = join(directory, 'README.md');
  if (!existsSync(readme)) return [];
  const section = /^(?:#+ *)?licen[sc]e *\n(?:[-=]+\n)?([\s\S]+)/im.exec(readFileSync(readme, 'utf8'))?.[1];
  return section?.includes('Copyright') ? [section.trim()] : [];
}

function notice(directory) {
  const { name, version, license, author, homepage } = JSON.parse(
    readFileSync(join(directory, 'package.json'), 'utf8'),
  );
  if (!PERMISSIVE_LICENSES.has(license)) {
    throw new Error(`${name} would be bundled under the license "${license}". Check what it asks for first.`);
  }
  const texts = licenseFiles(directory);
  if (texts.length === 0) texts.push(...readmeLicense(directory));
  if (texts.length === 0) {
    // The package names its license but publishes no text, so there is only the name of the license to pass on.
    const by = typeof author === 'string' ? author : author?.name;
    texts.push(
      `Published under the ${license} license${by ? ` by ${by}` : ''}, without a license text. ${homepage ?? ''}`,
    );
  }
  const quoted = [...new Set(texts)].map((text) => `\`\`\`\`text\n${text}\n\`\`\`\``);
  return `## ${name} ${version}\n\nLicense: ${license}\n\n${quoted.join('\n\n')}\n`;
}

export function thirdPartyNotices() {
  return {
    name: 'third-party-notices',
    generateBundle(_options, bundle) {
      const modules = Object.values(bundle).flatMap((output) => (output.type === 'chunk' ? output.moduleIds : []));
      const directories = [...new Set(modules.map(packageDirectory).filter(Boolean))].sort();
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD-PARTY-NOTICES.md',
        source: [
          '# Third-party notices\n\nAppwalk contains code of the packages below, each under its own license.\n',
          ...directories.map(notice),
        ].join('\n'),
      });
    },
  };
}
