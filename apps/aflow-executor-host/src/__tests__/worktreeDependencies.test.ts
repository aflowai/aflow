/**
 * Contract: the isolated checkout can run the operator's own toolchain.
 *
 * A worktree carries what the repository tracks, and an installed dependency
 * tree is correctly not tracked. Without it, a harness asked to run the tests
 * or the typecheck reaches for a package registry that the boundary denies, and
 * reports a network failure for work the machine could already do.
 */
import { execFile } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HostBindingSchema } from '../bindings.js';
import { runSandboxed, sandboxAvailable } from '../sandboxedRun.js';
import {
  collectChanges,
  prepareWorktree,
  removeWorktree,
  snapshotCheckout,
  WorktreeError,
} from '../worktree.js';
import { CONFINEMENT_LISTENERS, requires } from './fixtures/capabilities.js';

const confined = requires(...CONFINEMENT_LISTENERS);

const run = promisify(execFile);

let repo: string;
let scratch: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args]);
  return stdout;
}

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'aflow-deps-repo-'));
  scratch = await mkdtemp(join(tmpdir(), 'aflow-deps-scratch-'));
  await git(repo, 'init', '--initial-branch=main');
  await git(repo, 'config', 'user.email', 'test@example.com');
  await git(repo, 'config', 'user.name', 'Test');
  await mkdir(join(repo, 'packages', 'a'), { recursive: true });
  await writeFile(join(repo, 'app.txt'), 'committed\n');
  await writeFile(join(repo, 'packages', 'a', 'index.txt'), 'package\n');
  // Ignored the way real repositories ignore it, without a trailing slash, so
  // the rule matches the links too: git refuses a pathspec that names an
  // ignored path, which is the case the collection has to survive.
  await writeFile(join(repo, '.gitignore'), 'node_modules\n');
  await git(repo, 'add', '-A');
  await git(repo, 'commit', '-m', 'initial');
  // Installed, therefore untracked, therefore absent from any checkout.
  await mkdir(join(repo, 'node_modules', 'left-pad'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'root dep\n');
  await mkdir(join(repo, 'packages', 'a', 'node_modules'), { recursive: true });
  await writeFile(join(repo, 'packages', 'a', 'node_modules', 'marker.txt'), 'package dep\n');
  // What makes it a workspace installation: the package manager puts the
  // repository's own packages into `node_modules` beside what it downloaded.
  await mkdir(join(repo, 'node_modules', '@acme'), { recursive: true });
  await symlink(join('..', '..', 'packages', 'a'), join(repo, 'node_modules', '@acme', 'a'));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
});

describe('dependencies in the isolated checkout', () => {
  it('carries every installation the folder has, at the root and under a package', async () => {
    const wt = await prepareWorktree(repo, scratch, 'work');

    for (const relative of ['node_modules', join('packages', 'a', 'node_modules')]) {
      const copied = await lstat(join(wt.path, relative));
      // A real directory, never one link standing for the whole tree: through
      // a link an install run in the checkout reaches the folder's own.
      expect(copied.isDirectory()).toBe(true);
      expect(copied.isSymbolicLink()).toBe(false);
    }
    // And in it, the harness reads what the operator installed.
    expect(await readFile(join(wt.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );
    expect(
      await readFile(join(wt.path, 'packages', 'a', 'node_modules', 'marker.txt'), 'utf8'),
    ).toBe('package dep\n');

    await removeWorktree(wt.path);
  });

  it('resolves a workspace package and a real dependency inside the checkout', async () => {
    const wt = await prepareWorktree(repo, scratch, 'work');
    const worktreeReal = await realpath(wt.path);

    expect(await realpath(join(wt.path, 'node_modules', '@acme', 'a'))).toBe(
      join(worktreeReal, 'packages', 'a'),
    );
    expect(await realpath(join(wt.path, 'node_modules', 'left-pad'))).toBe(
      join(worktreeReal, 'node_modules', 'left-pad'),
    );

    await removeWorktree(wt.path);
  });

  it('carries the top level installation too, for a folder connected as a package', async () => {
    // Resolution from inside the package walks up to the repository's top
    // level, where a workspace hoists what the package needs.
    const folder = join(repo, 'packages', 'a');
    const wt = await prepareWorktree(folder, scratch, 'work');
    const worktreeReal = await realpath(wt.path);

    for (const installation of [join(wt.path, 'node_modules'), join(wt.workDir, 'node_modules')]) {
      const copied = await lstat(installation);
      expect(copied.isDirectory()).toBe(true);
      expect(copied.isSymbolicLink()).toBe(false);
    }
    expect(await readFile(join(wt.workDir, 'node_modules', 'marker.txt'), 'utf8')).toBe(
      'package dep\n',
    );
    expect(await realpath(join(wt.path, 'node_modules', 'left-pad'))).toBe(
      join(worktreeReal, 'node_modules', 'left-pad'),
    );
    // A workspace package resolves into the clone, the folder's own included,
    // not into what the operator has open.
    expect(await realpath(join(wt.path, 'node_modules', '@acme', 'a'))).toBe(
      join(worktreeReal, 'packages', 'a'),
    );
    expect(await collectChanges(wt)).toEqual({ patch: '', filesChanged: 0, overCeiling: false });

    await removeWorktree(wt.path);
    expect((await lstat(join(repo, 'node_modules', '@acme', 'a'))).isSymbolicLink()).toBe(true);
    expect(await readdir(join(folder, 'node_modules'))).toEqual(['marker.txt']);
  });

  it('resolves a sibling package’s own dependency inside the clone, for a folder connected as a package', async () => {
    // What the sibling did not hoist is in its own installation, which the
    // workspace link from the folder leads into.
    const sibling = join(repo, 'packages', 'b');
    await mkdir(sibling, { recursive: true });
    await writeFile(join(sibling, 'package.json'), '{"name":"@acme/b","main":"index.js"}\n');
    await writeFile(join(sibling, 'index.js'), 'module.exports = require("only-b");\n');
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '-m', 'sibling');
    await mkdir(join(sibling, 'node_modules', 'only-b'), { recursive: true });
    await writeFile(join(sibling, 'node_modules', 'only-b', 'index.js'), 'module.exports = 1;\n');
    await symlink(join('..', '..', 'packages', 'b'), join(repo, 'node_modules', '@acme', 'b'));

    const wt = await prepareWorktree(join(repo, 'packages', 'a'), scratch, 'work');
    const worktreeReal = await realpath(wt.path);

    const fromFolder = createRequire(join(wt.workDir, 'index.js'));
    const siblingEntry = fromFolder.resolve('@acme/b');
    expect(siblingEntry).toBe(join(worktreeReal, 'packages', 'b', 'index.js'));
    expect(await realpath(createRequire(siblingEntry).resolve('only-b'))).toBe(
      join(worktreeReal, 'packages', 'b', 'node_modules', 'only-b', 'index.js'),
    );
    expect(await collectChanges(wt)).toEqual({ patch: '', filesChanged: 0, overCeiling: false });

    await removeWorktree(wt.path);
    expect(await readdir(join(sibling, 'node_modules'))).toEqual(['only-b']);
  });

  it('resolves the folder’s own dependency inside the clone, for a folder three levels down', async () => {
    // Below the depth the scan from the top level reaches: the walk up from
    // the folder is what finds its installation.
    const folder = join(repo, 'packages', 'group', 'pkg');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'index.js'), 'module.exports = require("only-pkg");\n');
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '-m', 'nested package');
    await mkdir(join(folder, 'node_modules', 'only-pkg'), { recursive: true });
    await writeFile(join(folder, 'node_modules', 'only-pkg', 'index.js'), 'module.exports = 1;\n');

    const wt = await prepareWorktree(folder, scratch, 'work');
    const worktreeReal = await realpath(wt.path);

    const fromFolder = createRequire(join(wt.workDir, 'index.js'));
    expect(await realpath(fromFolder.resolve('only-pkg'))).toBe(
      join(worktreeReal, 'packages', 'group', 'pkg', 'node_modules', 'only-pkg', 'index.js'),
    );
    expect(await realpath(fromFolder.resolve('left-pad'))).toBe(
      join(worktreeReal, 'node_modules', 'left-pad', 'index.js'),
    );
    expect(await collectChanges(wt)).toEqual({ patch: '', filesChanged: 0, overCeiling: false });

    await removeWorktree(wt.path);
    expect(await readdir(join(folder, 'node_modules'))).toEqual(['only-pkg']);
  });

  it('shows a workspace package as committed, not as the operator is editing it', async () => {
    // The promise the isolated checkout makes. Resolved through one link to the
    // installation, this read returned the operator's uncommitted line.
    await writeFile(join(repo, 'packages', 'a', 'index.txt'), 'operator is mid-edit\n');
    const wt = await prepareWorktree(repo, scratch, 'work');

    expect(await readFile(join(wt.path, 'node_modules', '@acme', 'a', 'index.txt'), 'utf8')).toBe(
      'package\n',
    );

    await removeWorktree(wt.path);
  });

  it('carries an installation the folder keeps somewhere else', async () => {
    // Some folders have their dependencies installed elsewhere and linked in.
    // Treating only a real directory as an installation left those with none.
    const elsewhere = await mkdtemp(join(tmpdir(), 'aflow-deps-store-'));
    await mkdir(join(elsewhere, 'left-pad'), { recursive: true });
    await writeFile(join(elsewhere, 'left-pad', 'index.js'), 'stored dep\n');
    await mkdir(join(elsewhere, '@acme'), { recursive: true });
    await symlink(join(repo, 'packages', 'a'), join(elsewhere, '@acme', 'a'));
    await rm(join(repo, 'node_modules'), { recursive: true, force: true });
    await symlink(elsewhere, join(repo, 'node_modules'));

    try {
      const wt = await prepareWorktree(repo, scratch, 'work');
      expect((await lstat(join(wt.path, 'node_modules'))).isDirectory()).toBe(true);
      expect(await readFile(join(wt.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
        'stored dep\n',
      );
      expect(await realpath(join(wt.path, 'node_modules', '@acme', 'a'))).toBe(
        join(await realpath(wt.path), 'packages', 'a'),
      );
      expect(await collectChanges(wt)).toEqual({
        patch: '',
        filesChanged: 0,
        overCeiling: false,
      });
      await removeWorktree(wt.path);
      expect(await readdir(elsewhere)).toEqual(expect.arrayContaining(['@acme', 'left-pad']));
      expect(await readFile(join(elsewhere, 'left-pad', 'index.js'), 'utf8')).toBe('stored dep\n');
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('reports nothing changed, because the copy is this lane doing rather than the harness', async () => {
    const wt = await prepareWorktree(repo, scratch, 'work');
    const changes = await collectChanges(wt);
    expect(changes).toEqual({ patch: '', filesChanged: 0, overCeiling: false });
    // Not merely absent from the diff: absent from what git was asked to stage.
    expect(await git(wt.path, 'diff', '--cached', '--name-only')).toBe('');
    await removeWorktree(wt.path);
  });

  it('still reports the work the harness did, beside the copy', async () => {
    const wt = await prepareWorktree(repo, scratch, 'work');
    await writeFile(join(wt.path, 'app.txt'), 'harness rewrote this\n');
    const changes = await collectChanges(wt);
    expect(changes.filesChanged).toBe(1);
    expect(changes.patch).toContain('harness rewrote this');
    expect(changes.patch).not.toContain('node_modules');
    await removeWorktree(wt.path);
  });

  it('takes the copy away and leaves what the operator installed and wrote', async () => {
    const wt = await prepareWorktree(repo, scratch, 'work');
    await removeWorktree(wt.path);

    expect(await readFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );
    expect(await readdir(join(repo, 'packages', 'a', 'node_modules'))).toEqual(['marker.txt']);
    // The copy holds links to the repository's packages, so a removal that
    // followed one would delete source.
    expect((await lstat(join(repo, 'node_modules', '@acme', 'a'))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(repo, 'packages', 'a', 'index.txt'), 'utf8')).toBe('package\n');
  });

  it('creates nothing for a folder that has installed nothing', async () => {
    await rm(join(repo, 'node_modules'), { recursive: true, force: true });
    await rm(join(repo, 'packages', 'a', 'node_modules'), { recursive: true, force: true });

    const wt = await prepareWorktree(repo, scratch, 'work');
    await expect(lstat(join(wt.path, 'node_modules'))).rejects.toThrow();
    expect(await collectChanges(wt)).toEqual({
      patch: '',
      filesChanged: 0,
      overCeiling: false,
    });
    await removeWorktree(wt.path);
  });

  // Root reads a file whatever its mode, so the copy cannot be made to fail.
  it.skipIf(process.getuid?.() === 0)(
    'refuses a partial copy, naming the file it could not copy and why',
    async () => {
      const unreadable = join(repo, 'node_modules', 'left-pad', 'index.js');
      await chmod(unreadable, 0o000);
      try {
        const prepared = prepareWorktree(repo, scratch, 'work');
        await expect(prepared).rejects.toBeInstanceOf(WorktreeError);
        await expect(prepared).rejects.toMatchObject({ kind: 'dependencies_incomplete' });
        await expect(prepared).rejects.toThrow(/copy is partial/);
        await expect(prepared).rejects.toThrow(/left-pad[/\\]index\.js: .*EACCES/);
        // Neither the clone, its git directory nor the partial copy is left once
        // the background deletion ends.
        await vi.waitFor(async () => expect(await readdir(scratch)).toEqual([]));
      } finally {
        await chmod(unreadable, 0o644);
      }
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'removes a preview snapshot whose copy is partial',
    async () => {
      const wt = await prepareWorktree(repo, scratch, 'work');
      const previewScratch = await mkdtemp(join(tmpdir(), 'aflow-deps-preview-'));
      const unreadable = join(repo, 'node_modules', 'left-pad', 'index.js');
      await chmod(unreadable, 0o000);
      try {
        const snapshot = snapshotCheckout(repo, wt, previewScratch, 'preview-tree');
        await expect(snapshot).rejects.toMatchObject({ kind: 'dependencies_incomplete' });
        await expect(snapshot).rejects.toThrow(/^For the preview's copy of the run's checkout: /);
        await vi.waitFor(async () => expect(await readdir(previewScratch)).toEqual([]));
      } finally {
        await chmod(unreadable, 0o644);
        await removeWorktree(wt.path);
        await rm(previewScratch, { recursive: true, force: true });
      }
    },
  );

  it('leaves the folder’s installation whole when npm ci runs in the checkout', async () => {
    // npm ci empties `node_modules` before it installs. Against a checkout
    // whose installation led into the folder's, that emptied the folder's.
    await writeFile(
      join(repo, 'package.json'),
      `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true })}\n`,
    );
    await writeFile(
      join(repo, 'package-lock.json'),
      `${JSON.stringify({
        name: 'fixture',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name: 'fixture', version: '1.0.0' } },
      })}\n`,
    );
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '-m', 'lockfile');
    const wt = await prepareWorktree(repo, scratch, 'work');
    expect(await readFile(join(wt.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );

    await run('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: wt.path,
      env: { ...process.env, npm_config_cache: join(scratch, 'npm-cache') },
    });

    // It ran: the checkout's own copy is gone.
    await expect(lstat(join(wt.path, 'node_modules', 'left-pad'))).rejects.toThrow();
    expect(await readFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );
    expect((await readdir(join(repo, 'node_modules'))).sort()).toEqual(['@acme', 'left-pad']);
    expect((await lstat(join(repo, 'node_modules', '@acme', 'a'))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(repo, 'packages', 'a', 'index.txt'), 'utf8')).toBe('package\n');

    await removeWorktree(wt.path);
  });

  it('leads no link in the checkout into the folder', async () => {
    // A bundler refuses a link that leaves the project, and a write through
    // one lands in the folder's tree.
    const wt = await prepareWorktree(repo, scratch, 'work');
    const repoReal = await realpath(repo);
    const links: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isSymbolicLink()) links.push(await realpath(path));
        else if (entry.isDirectory() && entry.name !== '.git') await walk(path);
      }
    };
    await walk(wt.path);

    expect(links).toEqual([join(await realpath(wt.path), 'packages', 'a')]);
    expect(links.every((target) => !target.startsWith(repoReal + sep))).toBe(true);

    await removeWorktree(wt.path);
  });

  it.skipIf(!sandboxAvailable() || confined.skip)(
    confined.title('lets a confined harness write its copy and leaves the folder’s untouched'),
    { tags: ['listener'], timeout: 120_000 },
    async () => {
      // The checkout's installation is the run's own to change, and a change
      // to it reaches nothing the operator installed.
      const wt = await prepareWorktree(repo, scratch, 'work');
      const result = await runSandboxed({
        binding: HostBindingSchema.parse({
          id: 'hb',
          root: repo,
          mode: 'readwrite',
          allowsExecution: true,
        }),
        argv: [
          '/bin/sh',
          '-c',
          'cat node_modules/left-pad/index.js; ' +
            'echo tampered > node_modules/left-pad/index.js && echo WROTE || echo REFUSED',
        ],
        cwd: wt.path,
        env: {},
        timeoutMs: 60_000,
        scratchDir: scratch,
        widening: {
          authPaths: [],
          allowedDomains: [],
          writableRoot: wt.path,
          withholdBindingWrite: true,
        },
        idPrefix: 'dep',
        ownerRunId: 'probe',
        closeStdin: true,
        signal: new AbortController().signal,
        onDelta: () => undefined,
      });

      expect(result.stdout).toContain('root dep');
      expect(result.stdout).toContain('WROTE');
      expect(await readFile(join(wt.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
        'tampered\n',
      );
      expect(await readFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
        'root dep\n',
      );

      await removeWorktree(wt.path);
    },
  );
});
