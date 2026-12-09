import { defineConfig } from 'tsup';

/**
 * `@aflow/run-view` is bundled, code and types both, because it is not
 * published (Plan 348 §2): a host installing this package from the registry
 * gets the reducer inside it. `@aflow/schemas` is published, so it stays an
 * import. Both builds read the reducer from its source, so this one does not
 * wait on that package's own.
 *
 * The declaration build maps the package to its source by path. Resolved as a
 * package, its own relative imports survive into the bundle as imports of
 * files this package does not ship. It compiles that source under the
 * reducer's own relaxed flags (`packages/run-view/tsconfig.json`); this
 * package's code is checked strictly by `tsc -b`.
 */
export default defineConfig({
  entry: ['src/index.ts', 'src/sidecar/index.ts', 'src/testing/index.ts'],
  format: ['esm', 'cjs'],
  dts: {
    resolve: ['@aflow/run-view'],
    compilerOptions: {
      composite: false,
      baseUrl: '.',
      rootDir: '..',
      paths: { '@aflow/run-view': ['../run-view/src/index.ts'] },
      noPropertyAccessFromIndexSignature: false,
      exactOptionalPropertyTypes: false,
      noUncheckedIndexedAccess: false,
    },
  },
  splitting: false,
  clean: true,
  sourcemap: true,
  noExternal: ['@aflow/run-view'],
  external: ['@aflow/schemas'],
  esbuildOptions(options) {
    options.conditions = ['ts-source'];
  },
});
