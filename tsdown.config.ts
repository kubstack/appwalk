import { defineConfig } from 'tsdown';
import { thirdPartyNotices } from './scripts/third-party-notices.mjs';

export default defineConfig({
  entry: ['src/cli/index.ts'],
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  dts: false,
  clean: true,
  // The AI SDKs are devDependencies on purpose: tsdown puts those into the bundle, so a user installs only the code
  // Appwalk runs instead of about 100 MB of types and source maps. The plugin checks their licenses.
  deps: { onlyBundle: false },
  // In files of their own, so that a chat command can start without them; `npm run test:package` checks that it does.
  outputOptions: { codeSplitting: { groups: [{ name: 'ai-sdks', test: /node_modules/ }] } },
  plugins: [thirdPartyNotices()],
});
