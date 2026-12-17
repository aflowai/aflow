/**
 * Guard: the loopback grant comes from the process environment and nowhere
 * else. A definition's serverUrl is agent-writable (`mcp.server.upsert`, a
 * bundle install, a connector update), so the URL never grants loopback reach
 * on its own. `pinOperatorLoopbackUrl` pins only a URL in the policy's
 * `operatorLoopbackUrls`, and this test fails when any source other than
 * `mcpPrivateNetworkPolicy` fills that list or reads the variable it comes
 * from. A new producer must read an operator-only input, never a stored row
 * or a request.
 */
import { access, readdir, readFile } from 'node:fs/promises';
import { dirname, join, parse, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

async function findRepoRoot(from: string): Promise<string> {
  let dir = from;
  const { root } = parse(dir);
  while (dir !== root) {
    try {
      await access(join(dir, 'yarn.lock'));
      return dir;
    } catch {
      dir = dirname(dir);
    }
  }
  throw new Error(`repo root not found above ${from}`);
}

const repoRoot = await findRepoRoot(dirname(fileURLToPath(import.meta.url)));

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '.next', '__tests__'].includes(entry.name)) continue;
      out.push(...(await sourceFiles(full)));
      continue;
    }
    if (!/\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) continue;
    if (/\.test\.|\.spec\.|\.d\.ts$/.test(entry.name)) continue;
    out.push(full);
  }
  return out;
}

async function filesMatching(pattern: RegExp): Promise<string[]> {
  const matches: string[] = [];
  for (const top of ['apps', 'packages', 'scripts']) {
    for (const file of await sourceFiles(join(repoRoot, top))) {
      if (pattern.test(await readFile(file, 'utf8'))) {
        matches.push(relative(repoRoot, file));
      }
    }
  }
  return matches.sort();
}

describe('the loopback grant', () => {
  it('is filled only from the environment, by mcpPrivateNetworkPolicy', async () => {
    expect(await filesMatching(/\boperatorLoopbackUrls\s*:/)).toEqual([
      'packages/network-safety/src/index.ts',
      'packages/oauth/src/mcpBinding.ts',
    ]);
    expect(await filesMatching(/\bmcpLoopbackServerUrls\s*\(/)).toEqual([
      'packages/oauth/src/mcpBinding.ts',
      'packages/schemas/src/models/mcpPrivateNetwork.ts',
    ]);
    expect(await filesMatching(/\bMCP_LOOPBACK_SERVER_URLS_ENV\b/)).toEqual([
      'packages/schemas/src/models/mcpEgressRefusal.ts',
      'packages/schemas/src/models/mcpPrivateNetwork.ts',
    ]);
  });

  it('is read from the variable alone, never from a stored row', async () => {
    const source = await readFile(join(repoRoot, 'packages/oauth/src/mcpBinding.ts'), 'utf8');
    expect(source).toMatch(/operatorLoopbackUrls:\s*mcpLoopbackServerUrls\(env\)/);
  });
});
