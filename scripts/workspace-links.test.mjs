/**
 * Contract: a check links a workspace its copied installation predates, as an
 * install links one, and never writes into an installation outside the checkout.
 */
import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { linkMissingWorkspaces } from './workspace-links.mjs';

const dirs = [];

function scratch() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'workspace-links-')));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('linking workspaces the installation predates', () => {
  it('links a new workspace as Yarn does, and leaves an installed one alone', () => {
    const repo = scratch();
    mkdirSync(path.join(repo, 'packages/old'), { recursive: true });
    mkdirSync(path.join(repo, 'packages/new'), { recursive: true });
    mkdirSync(path.join(repo, 'node_modules/@acme'), { recursive: true });
    symlinkSync('../../packages/old', path.join(repo, 'node_modules/@acme/old'), 'dir');

    const result = linkMissingWorkspaces(repo, [
      { name: '@acme/old', dir: 'packages/old' },
      { name: '@acme/new', dir: 'packages/new' },
    ]);

    expect(result).toEqual({ linked: ['@acme/new'], refused: [] });
    expect(readlinkSync(path.join(repo, 'node_modules/@acme/new'))).toBe('../../packages/new');
    expect(realpathSync(path.join(repo, 'node_modules/@acme/new'))).toBe(
      path.join(repo, 'packages/new'),
    );
  });

  it('refuses to write into an installation outside the checkout', () => {
    const repo = scratch();
    const folder = scratch();
    mkdirSync(path.join(repo, 'packages/new'), { recursive: true });
    mkdirSync(path.join(folder, 'node_modules/@acme'), { recursive: true });
    symlinkSync(path.join(folder, 'node_modules'), path.join(repo, 'node_modules'), 'dir');

    const result = linkMissingWorkspaces(repo, [{ name: '@acme/new', dir: 'packages/new' }]);

    expect(result).toEqual({ linked: [], refused: ['@acme/new'] });
  });
});
