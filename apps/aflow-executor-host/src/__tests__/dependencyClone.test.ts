/**
 * Contract: an installation reaches a checkout through one clone where the
 * platform clones a directory, and entry by entry where it does not. Either
 * way the checkout holds its own tree, and a checkout goes in one rename.
 */
import { execFile } from 'node:child_process';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TreeClone } from '../fileTrees.js';

const files = vi.hoisted(() => ({ copied: 0 }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      files.copied += 1;
      return actual.copyFile(...args);
    },
  };
});

const clone = vi.hoisted(() => ({
  calls: [] as Array<{ source: string; destination: string; result: TreeClone }>,
  override: undefined as ((source: string, destination: string) => Promise<TreeClone>) | undefined,
}));

vi.mock('../fileTrees.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../fileTrees.js')>();
  return {
    ...actual,
    cloneTree: async (source: string, destination: string): Promise<TreeClone> => {
      const result = await (clone.override ?? actual.cloneTree)(source, destination);
      clone.calls.push({ source, destination, result });
      return result;
    },
  };
});

const { cloneTree, discardTree } = await import('../fileTrees.js');
const { prepareWorktree, removeWorktree } = await import('../worktree.js');

const run = promisify(execFile);
const onMac = process.platform === 'darwin';

let repo: string;
let scratch: string;

async function git(cwd: string, ...args: string[]): Promise<void> {
  await run('git', ['-C', cwd, ...args]);
}

/** What a successful clonefile(2) makes: the tree, every link as written. */
async function cloneAsWritten(source: string, destination: string): Promise<TreeClone> {
  await cp(source, destination, { recursive: true, verbatimSymlinks: true });
  return { cloned: true };
}

beforeEach(async () => {
  files.copied = 0;
  clone.calls = [];
  clone.override = undefined;
  repo = await realpath(await mkdtemp(join(tmpdir(), 'aflow-clone-repo-')));
  scratch = await mkdtemp(join(tmpdir(), 'aflow-clone-scratch-'));
  await git(repo, 'init', '--initial-branch=main');
  await git(repo, 'config', 'user.email', 'test@example.com');
  await git(repo, 'config', 'user.name', 'Test');
  await mkdir(join(repo, 'packages', 'a'), { recursive: true });
  await writeFile(join(repo, 'packages', 'a', 'index.txt'), 'package\n');
  await writeFile(join(repo, '.gitignore'), 'node_modules\n');
  await git(repo, 'add', '-A');
  await git(repo, 'commit', '-m', 'initial');
  await mkdir(join(repo, 'node_modules', 'left-pad'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'root dep\n');
  await mkdir(join(repo, 'node_modules', '@acme'), { recursive: true });
  // Absolute, so a clone that kept it as written would lead into the folder.
  await symlink(join(repo, 'packages', 'a'), join(repo, 'node_modules', '@acme', 'a'));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
});

describe('cloning an installation into a checkout', () => {
  it('clones the installation whole and copies no file one by one', async () => {
    clone.override = cloneAsWritten;
    const wt = await prepareWorktree(repo, scratch, 'work');

    expect(clone.calls).toEqual([
      {
        source: join(repo, 'node_modules'),
        destination: join(wt.path, 'node_modules'),
        result: { cloned: true },
      },
    ]);
    expect(files.copied).toBe(0);
    expect(await readFile(join(wt.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );
    // The link the clone kept as written now leads into the checkout.
    expect(await readlink(join(wt.path, 'node_modules', '@acme', 'a'))).toBe(
      join('..', '..', 'packages', 'a'),
    );
    expect(await realpath(join(wt.path, 'node_modules', '@acme', 'a'))).toBe(
      join(await realpath(wt.path), 'packages', 'a'),
    );

    await removeWorktree(wt.path);
  });

  it.runIf(onMac)('clones through clonefile(2) on macOS', async () => {
    const wt = await prepareWorktree(repo, scratch, 'work');

    expect(clone.calls.map(({ result }) => result)).toEqual([{ cloned: true }]);
    expect(files.copied).toBe(0);
    expect(await realpath(join(wt.path, 'node_modules', '@acme', 'a'))).toBe(
      join(await realpath(wt.path), 'packages', 'a'),
    );

    await removeWorktree(wt.path);
  });

  it('copies entry by entry when the clone fails', async () => {
    clone.override = async () => ({ cloned: false, reason: 'clonefile(2) failed: EXDEV' });
    const wt = await prepareWorktree(repo, scratch, 'work');

    expect(clone.calls).toHaveLength(1);
    expect(files.copied).toBe(1);
    expect(await readFile(join(wt.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );
    expect(await realpath(join(wt.path, 'node_modules', '@acme', 'a'))).toBe(
      join(await realpath(wt.path), 'packages', 'a'),
    );

    await removeWorktree(wt.path);
  });

  it('removes what a failed clone left before it copies entry by entry', async () => {
    clone.override = async (_source, destination) => {
      await mkdir(join(destination, 'half'), { recursive: true });
      await writeFile(join(destination, 'half', 'stray.js'), 'partial\n');
      return { cloned: false, reason: 'osascript failed: timed out' };
    };
    const wt = await prepareWorktree(repo, scratch, 'work');

    expect((await readdir(join(wt.path, 'node_modules'))).sort()).toEqual(['@acme', 'left-pad']);
    expect(await readdir(wt.path)).not.toContainEqual(expect.stringMatching(/^discarded-/));

    await removeWorktree(wt.path);
  });

  it('refuses a destination that is already there, so the caller copies instead', async () => {
    const destination = join(scratch, 'taken');
    await mkdir(destination);
    await writeFile(join(destination, 'kept.txt'), 'kept\n');

    const result = await cloneTree(join(repo, 'node_modules'), destination);

    expect(result.cloned).toBe(false);
    if (!result.cloned) {
      expect(result.reason).toMatch(onMac ? /EEXIST/ : /macOS only/);
    }
    expect(await readdir(destination)).toEqual(['kept.txt']);
  });

  it('gives a run that changed its dependencies its own tree', async () => {
    const first = await prepareWorktree(repo, scratch, 'first');
    await writeFile(join(first.path, 'node_modules', 'left-pad', 'index.js'), 'run edit\n');
    await writeFile(join(first.path, 'node_modules', 'added.js'), 'run added\n');
    await rm(join(first.path, 'node_modules', '@acme'), { recursive: true });

    expect(await readFile(join(first.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'run edit\n',
    );
    expect((await readdir(join(first.path, 'node_modules'))).sort()).toEqual([
      'added.js',
      'left-pad',
    ]);
    // Neither the folder nor the next run sees any of it.
    expect(await readFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );
    expect((await readdir(join(repo, 'node_modules'))).sort()).toEqual(['@acme', 'left-pad']);
    expect((await lstat(join(repo, 'node_modules', '@acme', 'a'))).isSymbolicLink()).toBe(true);
    const second = await prepareWorktree(repo, scratch, 'second');
    expect((await readdir(join(second.path, 'node_modules'))).sort()).toEqual([
      '@acme',
      'left-pad',
    ]);
    expect(await readFile(join(second.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );

    await removeWorktree(first.path);
    await removeWorktree(second.path);
  });
});

describe('discarding a tree', () => {
  it('frees the path at once and deletes the tree in the background', async () => {
    const tree = join(scratch, 'tree');
    await mkdir(join(tree, 'deep', 'deeper'), { recursive: true });
    await writeFile(join(tree, 'deep', 'deeper', 'file.txt'), 'x\n');
    const outside = await mkdtemp(join(tmpdir(), 'aflow-clone-outside-'));
    await writeFile(join(outside, 'keep.txt'), 'keep\n');
    await symlink(outside, join(tree, 'link'));

    try {
      await discardTree(tree);

      await expect(lstat(tree)).rejects.toMatchObject({ code: 'ENOENT' });
      await vi.waitFor(async () => expect(await readdir(scratch)).toEqual([]));
      // A link in the tree goes, and nothing it leads to.
      expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep\n');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('takes a checkout and its installation away in the background', async () => {
    const wt = await prepareWorktree(repo, scratch, 'work');

    await removeWorktree(wt.path);

    await expect(lstat(wt.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(wt.gitDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await vi.waitFor(async () => expect(await readdir(scratch)).toEqual([]));
    expect(await readFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'root dep\n',
    );
    expect(await readFile(join(repo, 'packages', 'a', 'index.txt'), 'utf8')).toBe('package\n');
  });

  it('does nothing for a path that is not there', async () => {
    await discardTree(join(scratch, 'absent'));
    expect(await readdir(scratch)).toEqual([]);
  });
});
