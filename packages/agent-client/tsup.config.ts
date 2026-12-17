import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Plugin } from 'esbuild';
import { defineConfig } from 'tsup';

const schemasForBrowser = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../schemas/src/agentClient/index.ts',
);

/**
 * The bundled reducer imports values from the schemas root, which reaches
 * Node built-ins. Every value it and this package read at runtime is
 * re-exported by `@aflow/schemas/agent-client`, so the root resolves there. A
 * value missing from that subpath fails this build with no matching export.
 */
const schemasRootToBrowserSubpath: Plugin = {
  name: 'schemas-root-to-browser-subpath',
  setup(build) {
    build.onResolve({ filter: /^@aflow\/schemas$/ }, () => ({ path: schemasForBrowser }));
  },
};

/**
 * Every value `@aflow/schemas/agent-client` carries is the root's too, so an
 * import of either stays an import of the root, and the web product's one
 * copy of the root serves both.
 */
const schemasToRoot: Plugin = {
  name: 'schemas-to-root',
  setup(build) {
    build.onResolve({ filter: /^@aflow\/schemas(\/agent-client)?$/ }, () => ({
      path: '@aflow/schemas',
      external: true,
    }));
  },
};

/**
 * Two builds.
 *
 * The published entries bundle every runtime import, so the built files
 * import nothing a host resolves. A browser host gets no Node built-in, and
 * `zod` is bundled at the version schemas is written against, so a host's
 * own zod major never stands in for it. The declarations still name
 * `@aflow/schemas` for types, which is why it stays a dependency.
 * `src/browserBundle.test.ts` loads the built files as a browser host would.
 *
 * `./sidecar/external-schemas` is the sidecar entry with `@aflow/schemas`
 * left an import of the schemas root. The web product ships the schemas root
 * and zod already, and through this entry it keeps one copy of each. A host
 * that does not ship `@aflow/schemas` itself uses `./sidecar`.
 *
 * `@aflow/run-view` is bundled, code and types both, because it is not
 * published (Plan 348 §2): a host installing this package from the registry
 * gets the reducer inside it. Both builds read the reducer from its source, so
 * this one does not wait on that package's own.
 *
 * The declaration build maps the package to its source by path. Resolved as a
 * package, its own relative imports survive into the bundle as imports of
 * files this package does not ship. It compiles that source under the
 * reducer's own relaxed flags (`packages/run-view/tsconfig.json`); this
 * package's code is checked strictly by `tsc -b`.
 */
export default defineConfig([
  {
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
    // `yarn build` empties `dist` first. The two builds run together, so
    // neither may clean what the other writes.
    clean: false,
    sourcemap: true,
    noExternal: ['@aflow/run-view', '@aflow/schemas', 'zod'],
    platform: 'browser',
    esbuildPlugins: [schemasRootToBrowserSubpath],
    esbuildOptions(options) {
      options.conditions = ['ts-source'];
    },
  },
  {
    entry: { 'sidecar/external-schemas/index': 'src/sidecar/index.ts' },
    format: ['esm', 'cjs'],
    dts: false,
    clean: false,
    sourcemap: true,
    // tsup's own external rule would keep the subpath as written, so this
    // build marks schemas external through `schemasToRoot` alone.
    noExternal: ['@aflow/run-view', '@aflow/schemas'],
    external: ['zod'],
    platform: 'browser',
    esbuildPlugins: [schemasToRoot],
    esbuildOptions(options) {
      options.conditions = ['ts-source'];
    },
  },
]);
