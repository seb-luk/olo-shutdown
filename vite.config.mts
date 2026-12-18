import { existsSync } from 'node:fs';
import * as path from 'node:path';
import dts from 'vite-plugin-dts';
import { defineConfig } from 'vitest/config';

const { NX_WORKSPACE_ROOT } = process.env;

// In the monorepo, use the source of olo-logger and olo-platform. In the standalone repository, use the packages from npm.
const loggerSource = path.join(import.meta.dirname, '../olo-logger/src/index.ts');
const platformSource = path.join(import.meta.dirname, '../olo-platform/src/index.ts');

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: NX_WORKSPACE_ROOT ? '../../node_modules/.vite/packages/olo-shutdown' : './node_modules/.vite',
  resolve: existsSync(loggerSource) ? { alias: { 'olo-logger': loggerSource, 'olo-platform': platformSource } } : {},
  plugins: [
    // In the monorepo, tsconfig.build.json reads the built declarations of olo-logger, which Nx builds first.
    // Its source would end up outside rootDir. pathsToAliases and the alias above would turn 'olo-logger' into a relative path.
    dts({
      tsconfigPath: path.join(import.meta.dirname, 'tsconfig.build.json'),
      exclude: ['src/**/*.spec.ts', 'src/globals.d.ts'],
      pathsToAliases: false,
      aliasesExclude: ['olo-logger', 'olo-platform'],
    }),
  ],
  build: {
    outDir: NX_WORKSPACE_ROOT ? '../../dist/packages/olo-shutdown' : './dist',
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2022',
    lib: {
      entry: { index: 'src/index.ts', node: 'src/node/index.ts' },
      formats: ['es'],
    },
    rolldownOptions: {
      external: ['olo-logger', /^node:/],
    },
  },
  test: {
    name: 'olo-shutdown',
    watch: false,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    coverage: {
      reportsDirectory: NX_WORKSPACE_ROOT ? '../../coverage/packages/olo-shutdown' : './coverage',
      provider: 'v8',
    },
  },
});
