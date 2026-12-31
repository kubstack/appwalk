import { defineConfig } from 'tsdown';
import { BUNDLED_PACKAGES } from './scripts/bundled-packages.mjs';
import { thirdPartyNotices } from './scripts/third-party-notices.mjs';

export default defineConfig({
  entry: ['src/cli/index.ts'],
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  dts: false,
  clean: true,
  // `onlyBundle: false` only silences the list of what they bring along: the notices plugin checks those packages.
  deps: {
    alwaysBundle: (id) => BUNDLED_PACKAGES.some((name) => id === name || id.startsWith(`${name}/`)),
    onlyBundle: false,
  },
  // In files of their own, so that a chat command can start without them; `npm run test:package` checks that it does.
  outputOptions: {
    codeSplitting: {
      groups: [
        { name: 'public-suffixes', test: /node_modules[\\/]tldts/, priority: 1 },
        { name: 'ai-sdks', test: /node_modules/ },
      ],
    },
  },
  plugins: [thirdPartyNotices()],
});
