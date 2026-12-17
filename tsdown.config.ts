import { defineConfig } from 'tsdown'

/**
 * Builds the Git Bash plugin host bundle as ESM for Node. The source modules
 * are bundled into `lib/index.js`; runtime dependencies are limited to Node
 * built-ins, so nothing needs to stay external.
 */
export default defineConfig([
  {
    name: 'dsh-tool-gitbash:host',
    entry: { index: 'src/index.ts' },
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outDir: 'lib',
    fixedExtension: false,
    dts: false,
    clean: true,
    report: false,
  },
])