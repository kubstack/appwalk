import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { index: 'src/cli/index.ts', 'mcp-server': 'src/mcp/index.ts' },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  dts: false,
  clean: true,
});
