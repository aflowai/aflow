import { defineConfig } from 'tsup';

/**
 * `@aflow/run-view` is bundled, code and types both, because it is not
 * published (Plan 348 §2): a host installing this package from the registry
 * gets the reducer inside it. Both builds read the reducer from its source, so
 * this one does not wait on that package's own.
 *
 * The code bundles every runtime import, so the built files import nothing a
 * host resolves. A browser host gets no Node built-in: values come from
 * `@aflow/schemas/agent-client` and only types from the schemas root. `zod`
 * is bundled at the version schemas is written against, so a host's own zod
 * major never stands in for it. The declarations still name `@aflow/schemas`
 * for types, which is why it stays a dependency.
 * `src/browserBundle.test.ts` loads the built files as a browser host would.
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
  // The entries share chunks, so a host loading two of them gets one zod and
  // one `AgentClientError`, which `instanceof` needs across entries.
  splitting: true,
  clean: true,
  sourcemap: true,
  noExternal: ['@aflow/run-view', '@aflow/schemas', 'zod'],
  platform: 'browser',
  esbuildOptions(options) {
    options.conditions = ['ts-source'];
  },
});
