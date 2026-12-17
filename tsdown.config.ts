import { defineConfig } from 'tsdown'

/**
 * Builds the Git Bash plugin host bundle as ESM for Node. Official DSH packages
 * stay external, matching first-party plugins: the host supplies them through
 * the installation's module table and peer dependencies.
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
    sourcemap: true,
    clean: true,
    deps: { neverBundle: [/^@deepseek-ai\//] },
    report: false,
  },
])