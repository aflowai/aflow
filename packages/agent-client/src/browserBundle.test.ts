/**
 * The built client loads in a browser host on its own (Plan 348 §2).
 *
 * A host app bundles this package from its `dist` with its own bundler. That
 * bundler resolves a bare import from the host's `node_modules`, so a bare
 * `zod` would take the host's zod, of whatever major, and a browser has no
 * Node built-in to give a `crypto` or a `buffer`. This test installs the
 * built package into a scratch host beside a zod of another major, bundles it
 * with Vite for a browser with every Node built-in refused, and runs the
 * conformance suite from that bundle in a context holding browser globals only.
 *
 * It reads `dist`, so it needs the package built first, as CI does.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { build, type Plugin } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type * as Client from './index.js';
import type * as Testing from './testing/index.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distRoot = path.join(packageRoot, 'dist');

const HOST_ZOD_VERSION = '4.6.7';
const HOST_ZOD_MARKER = `the host's zod ${HOST_ZOD_VERSION}`;

const nodeBuiltins = new Set(builtinModules.map((name) => name.replace(/^node:/, '')));

function isNodeBuiltin(source: string): boolean {
  if (source.startsWith('node:')) return true;
  const [name] = source.split('/');
  return name !== undefined && nodeBuiltins.has(name);
}

/** Vite would stub a built-in for the browser and warn. A browser host fails on it. */
function refuseNodeBuiltins(): Plugin {
  return {
    name: 'refuse-node-builtins',
    enforce: 'pre',
    resolveId(source, importer) {
      if (isNodeBuiltin(source)) {
        this.error(
          `${source}, imported by ${importer ?? 'the entry'}: a browser has no Node built-in`,
        );
      }
      return null;
    },
  };
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** A host app's tree: the client installed as from the registry, and the host's own zod. */
function scaffoldHost(): string {
  const host = mkdtempSync(path.join(tmpdir(), 'agent-client-host-'));
  writeJson(path.join(host, 'package.json'), {
    name: 'browser-host',
    private: true,
    type: 'module',
  });

  const installed = path.join(host, 'node_modules', '@aflow', 'agent-client');
  mkdirSync(installed, { recursive: true });
  cpSync(path.join(packageRoot, 'package.json'), path.join(installed, 'package.json'));
  cpSync(distRoot, path.join(installed, 'dist'), { recursive: true });

  // Throws on evaluation, and exports none of zod 3's names, so a bare `zod`
  // left in the client's build fails here as it failed in the planner.
  const zod = path.join(host, 'node_modules', 'zod');
  mkdirSync(zod, { recursive: true });
  writeJson(path.join(zod, 'package.json'), {
    name: 'zod',
    version: HOST_ZOD_VERSION,
    type: 'module',
    exports: { '.': './index.js' },
  });
  writeFileSync(
    path.join(zod, 'index.js'),
    `throw new Error(${JSON.stringify(`${HOST_ZOD_MARKER} was loaded by the client`)});\nexport const z = {};\n`,
  );

  writeFileSync(
    path.join(host, 'main.js'),
    [
      "export * as client from '@aflow/agent-client';",
      "export * as sidecar from '@aflow/agent-client/sidecar';",
      "export * as testing from '@aflow/agent-client/testing';",
      '',
    ].join('\n'),
  );
  return host;
}

interface HostBundle {
  client: typeof Client;
  testing: typeof Testing;
  sidecar: Record<string, unknown>;
}

/** The globals a browser tab has that the client and its scripted sidecar read. Nothing of Node's. */
function browserContext(): vm.Context {
  return vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    structuredClone,
    atob,
    btoa,
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    Event,
    EventTarget,
    Headers,
    Request,
    Response,
  });
}

describe('the built client in a browser host', () => {
  let host: string;
  let bundle: string;

  beforeAll(async () => {
    if (!existsSync(path.join(distRoot, 'index.js'))) {
      throw new Error(
        'packages/agent-client/dist is missing. Run `yarn workspace @aflow/agent-client build` first.',
      );
    }
    host = scaffoldHost();
    await build({
      root: host,
      configFile: false,
      logLevel: 'silent',
      plugins: [refuseNodeBuiltins()],
      build: {
        outDir: path.join(host, 'out'),
        emptyOutDir: true,
        minify: false,
        target: 'es2022',
        lib: {
          entry: path.join(host, 'main.js'),
          formats: ['iife'],
          name: 'host',
          fileName: () => 'host.js',
        },
      },
    });
    bundle = readFileSync(path.join(host, 'out', 'host.js'), 'utf8');
  }, 120_000);

  afterAll(() => {
    if (host) rmSync(host, { recursive: true, force: true });
  });

  it('bundles with no Node built-in and none of the host zod', () => {
    expect(bundle).not.toContain(HOST_ZOD_MARKER);
  });

  it('runs the conformance suite from the bundle with browser globals only', async () => {
    const context = browserContext();
    vm.runInContext(bundle, context, { filename: 'host.js' });
    const { client, testing, sidecar } = (context as { host: HostBundle }).host;
    expect(typeof sidecar['sidecarTransport']).toBe('function');

    const scenarios = testing.conformanceSuite(() => {
      const scripted = new testing.ScriptedSidecar();
      const transport = scripted.transport();
      return {
        client: () => client.createAgentClient({ transport }),
        agent: scripted.agentId,
        turnContexts: (sessionId) => Promise.resolve(scripted.turnContextsOf(sessionId)),
        close: () => {
          scripted.dropConnections();
        },
      };
    });
    expect(scenarios.length).toBeGreaterThan(0);
    for (const scenario of scenarios) {
      await scenario.run();
    }
  }, 60_000);
});

// The web product ships the schemas root and zod already. This entry keeps
// both out of the client's build, so the web product carries one copy of each.
describe('the sidecar entry for a host that ships @aflow/schemas', () => {
  it.each(['index.js', 'index.cjs'])('imports the schemas root and nothing else (%s)', (file) => {
    const source = readFileSync(path.join(distRoot, 'sidecar', 'external-schemas', file), 'utf8');
    const specifiers = [...source.matchAll(/(?:from |require\()"([^"]+)"/g)].map((m) => m[1]);
    expect(specifiers).toEqual(['@aflow/schemas']);
  });
});
