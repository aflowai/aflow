/**
 * Contract: a diff is taken whole, or the folder is left as it was.
 *
 * Exercised against real git, including diffs built to reach outside the
 * binding — a patch is a third way to write files and gets the same gate.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { PayloadAccessError } from '@aflow/executor-runtime';
import {
  type PayloadRetriever,
  resolveRefsRecursive,
  type RuntimeStateVariables,
} from '@aflow/input-resolution';
import {
  createFilePayloadStore,
  PayloadPermissionError,
  type PayloadStore,
} from '@aflow/payload-store';
import { hostPushRequestHash } from '@aflow/redis';
import {
  HOST_FULL_SHA_PATTERN,
  HostPushBaseMergeSchema,
  type PayloadRef,
  type SessionId,
  type StepExecutionId,
  type TenantId,
} from '@aflow/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchMergeSource, mergeIntoCheckout } from '../baseMerge.js';
import { PUSH_REQUIRED_OPTIONS } from '../bindings.js';
import { createHostCommitCheckHandler } from '../handlers/checkHandlers.js';
import { createHostCommitHandler } from '../handlers/commitHandlers.js';
import { createHostPatchHandler } from '../handlers/patchHandlers.js';
import { createHostProcessHandler } from '../handlers/processHandlers.js';
import { noPushApprovals, pushApprovalsHolding } from './fixtures/pushApprovals.js';
import { resolvePushBase } from '../pushBase.js';
import { issueScanReceipt, type PushApprovalReader } from '../scanReceipt.js';
import {
  commitIdentityArgs,
  FETCH_SCRATCH_PREFIX,
  FETCH_SCRATCH_STALE_MS,
  fetchBranchCommit,
  fetchScratchRef,
  INLINE_DIFF_CAP_BYTES,
  prepareWorktree,
  removeWorktree,
  utf8Prefix,
} from '../worktree.js';

const run = promisify(execFile);

let base: string;
let root: string;
let policyPath: string;

interface Captured {
  output?: Record<string, unknown>;
}

function contextFor(input: unknown, captured: Captured): never {
  return {
    operationId: 'host.file.patch',
    spaceId: 'space-test',
    job: { inputRef: 'inline:x' },
    signal: new AbortController().signal,
    log: { error: () => undefined, warn: () => undefined, info: () => undefined },
    readPayload: () => Promise.resolve(input),
    emitLiveDelta: () => Promise.resolve(),
    writePayload: (_kind: string, data: unknown) => {
      captured.output = data as Record<string, unknown>;
      return Promise.resolve('inline:out');
    },
  } as never;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args]);
  return stdout;
}

/** A diff produced the way a harness produces one: edit a checkout, read it back. */
async function diffFor(mutate: (dir: string) => Promise<void>, at = 'HEAD'): Promise<string> {
  const work = await mkdtemp(join(tmpdir(), 'aflow-diffsrc-'));
  await git(root, 'worktree', 'add', '--detach', work, at);
  await mutate(work);
  await git(work, 'add', '-A');
  const patch = await git(work, 'diff', '--cached');
  await git(root, 'worktree', 'remove', '--force', work);
  return patch;
}

/**
 * A global git config of this test's own, so nothing here reads the identity the
 * machine running it happens to have configured.
 */
async function withGlobalConfig<T>(contents: string, body: () => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'aflow-gitconfig-'));
  const path = join(home, '.gitconfig');
  await writeFile(path, contents);
  const previous = process.env['GIT_CONFIG_GLOBAL'];
  process.env['GIT_CONFIG_GLOBAL'] = path;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
    else process.env['GIT_CONFIG_GLOBAL'] = previous;
    await rm(home, { recursive: true, force: true });
  }
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'aflow-patch-'));
  root = join(base, 'project');
  await run('git', ['init', '-q', '--initial-branch=main', root]);
  await git(root, 'config', 'user.email', 't@e.com');
  await git(root, 'config', 'user.name', 'T');
  await writeFile(join(root, 'a.txt'), 'one\ntwo\nthree\n');
  await git(root, 'add', '-A');
  await git(root, 'commit', '-m', 'initial');

  policyPath = join(base, 'host-policy.json');
  await writeFile(
    policyPath,
    JSON.stringify({
      version: 1,
      bindings: [
        {
          id: 'hb',
          root,
          mode: 'readwrite',
          allowsExecution: false,
          singleFile: false,
          spaceId: 'space-test',
        },
        {
          id: 'hb_read',
          root,
          mode: 'read',
          allowsExecution: false,
          singleFile: false,
          spaceId: 'space-test',
        },
      ],
    }),
  );
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('applying a patch', () => {
  it('takes a diff that still fits', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch }, captured),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('applied');
    expect(captured.output?.['filesChanged']).toBe(1);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('EDITED');
  });

  it('changes nothing when the diff no longer fits', async () => {
    // "whole or not at all" — the property that makes an applied patch
    // reviewable, since a partial one is a state nobody looked at.
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFROM PATCH\nthree\n');
    });
    await writeFile(join(root, 'a.txt'), 'one\nMOVED ON\nthree\n');
    await git(root, 'commit', '-am', 'operator edit');

    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch }, captured),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('conflict');
    expect(captured.output?.['filesChanged']).toBe(0);
    expect(String(captured.output?.['detail'] ?? '')).toContain('a.txt');
    // Untouched.
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('MOVED ON');
  });

  it('still applies when the folder moved on elsewhere', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    await writeFile(join(root, 'b.txt'), 'unrelated\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-m', 'unrelated');

    const captured: Captured = {};
    await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch }, captured),
    );
    expect(captured.output?.['state']).toBe('applied');
  });

  it('adds a file the diff creates', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'brand-new.ts'), 'export const x = 1;\n');
    });
    const captured: Captured = {};
    await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch }, captured),
    );
    expect(captured.output?.['state']).toBe('applied');
    expect(captured.output?.['files']).toEqual(['brand-new.ts']);
    expect(await readFile(join(root, 'brand-new.ts'), 'utf8')).toContain('export const x');
  });

  it('calls an empty diff empty', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch: '\n' }, captured),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('empty');
  });
});

describe('a patch is not a way around the binding', () => {
  it('refuses a diff that plants a hook, which would run unconfined', async () => {
    // The whole reason `.git` is unreachable: git executes what is there, as
    // the operator, on the next checkout — which every coding run performs.
    const patch = [
      'diff --git a/.git/hooks/post-checkout b/.git/hooks/post-checkout',
      'new file mode 100755',
      'index 0000000..1111111',
      '--- /dev/null',
      '+++ b/.git/hooks/post-checkout',
      '@@ -0,0 +1,2 @@',
      '+#!/bin/sh',
      '+echo pwned',
      '',
    ].join('\n');
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch }, captured),
    );
    expect(result.status).toBe('FAILED');
    await expect(readFile(join(root, '.git', 'hooks', 'post-checkout'), 'utf8')).rejects.toThrow();
  });

  it('refuses a diff that climbs out of the binding', async () => {
    const patch = [
      'diff --git a/../../escaped.txt b/../../escaped.txt',
      'new file mode 100644',
      'index 0000000..1111111',
      '--- /dev/null',
      '+++ b/../../escaped.txt',
      '@@ -0,0 +1 @@',
      '+escaped',
      '',
    ].join('\n');
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch }, captured),
    );
    expect(result.status).toBe('FAILED');
    await expect(readFile(join(base, 'escaped.txt'), 'utf8')).rejects.toThrow();
  });

  it('refuses a read-only binding rather than writing to it', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb_read', patch }, captured),
    );
    expect(result.status).toBe('FAILED');
    expect(await readFile(join(root, 'a.txt'), 'utf8')).not.toContain('EDITED');
  });

  it('refuses an unknown binding', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'nope', patch: 'diff --git a/x b/x\n' }, captured),
    );
    expect(result.status).toBe('FAILED');
  });

  it('rejects something that is not a diff instead of guessing', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch: 'this is not a diff at all\n' }, captured),
    );
    expect(result.status).toBe('FAILED');
  });
});

describe('generation and publication stay separate', () => {
  it('the host lane has no operation that pushes, commits or branches', async () => {
    // Producing a change and publishing it are separate decisions. A step that
    // could do both would collapse them, and the collapse is the risk.
    const { getOperationsByStepType } = await import('@aflow/schemas');
    const ids = [...getOperationsByStepType('host').keys()];
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.some((id) => /\.(push|commit|publish|merge)$/i.test(id))).toBe(false);
  });
});

describe('what a diff touches is established from git, for every diff form', () => {
  it('sees a rename source, which git deletes and numstat never names', async () => {
    // A gate reading only the destination would let `rename from .git/config`
    // through, leaving git's own refusal as the single thing standing in the
    // way — which is what this gate exists not to depend on.
    const { patchPaths } = await import('../worktree.js');
    await writeFile(join(root, 'orig.txt'), 'aaa\nbbb\nccc\nddd\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-m', 'add orig');

    const work = await mkdtemp(join(tmpdir(), 'aflow-ren-'));
    await git(root, 'worktree', 'add', '--detach', work, 'HEAD');
    await git(work, 'mv', 'orig.txt', 'moved.txt');
    await git(work, 'add', '-A');
    const patch = await git(work, 'diff', '--cached', '-M');
    await git(root, 'worktree', 'remove', '--force', work);

    const paths = await patchPaths(root, patch);
    expect(paths).toContain('orig.txt');
    expect(paths).toContain('moved.txt');
  });

  it('reads a filename containing a tab as one name', async () => {
    const { patchPaths } = await import('../worktree.js');
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'has\ttab.txt'), 'content\n');
    });
    expect(await patchPaths(root, patch)).toEqual(['has\ttab.txt']);
  });

  it('does not mistake a file named in digits for a column of numbers', async () => {
    // The old filter dropped it, so a diff touching only `2026` reported
    // "empty" and applied nothing — a silent no-op on a real change.
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, '2026'), 'a year is a fine name for a file\n');
    });
    const captured: Captured = {};
    await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch }, captured),
    );
    expect(captured.output?.['state']).toBe('applied');
    expect(captured.output?.['files']).toEqual(['2026']);
    expect(await readFile(join(root, '2026'), 'utf8')).toContain('a year');
  });
});

describe('a conflicted merge says what it actually did', () => {
  it('names the conflicted files and reports that the tree changed', async () => {
    // `git apply --3way` writes the tree, reports `U <path>` on stdout and
    // exits non-zero. Reading only stderr reported no conflicts and no changed
    // files over a working copy that now carried markers.
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFROM PATCH\nthree\n');
    });
    await writeFile(join(root, 'a.txt'), 'one\nOPERATOR MOVED IT\nthree\n');
    await git(root, 'commit', '-am', 'operator edit');

    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch, mode: 'merge' }, captured),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('conflict');
    expect(captured.output?.['conflicts']).toEqual(['a.txt']);
    // The tree really was written, and the report says so.
    expect(captured.output?.['filesChanged']).toBe(1);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('<<<<<<<');
  });

  it('leaves a clean-mode failure reporting no change, because there was none', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFROM PATCH\nthree\n');
    });
    const before = 'one\nSTILL MINE\nthree\n';
    await writeFile(join(root, 'a.txt'), before);
    await git(root, 'commit', '-am', 'operator edit');

    const captured: Captured = {};
    await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch, mode: 'clean' }, captured),
    );
    expect(captured.output?.['state']).toBe('conflict');
    expect(captured.output?.['filesChanged']).toBe(0);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe(before);
  });
});

describe('landing a patch as a commit on a new branch', () => {
  it('fetches the commit from its own clone into the folder, writing the named branch and no other ref', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    await git(root, 'branch', 'other');
    await git(root, 'tag', 'v1');
    const refsBefore = await git(root, 'for-each-ref', '--format=%(refname) %(objectname)');

    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor(
        { bindingId: 'hb', patch, commit: { branch: 'aflow/x', message: 'the change' } },
        captured,
      ),
    );

    expect(result.status).toBe('SUCCEEDED');
    const sha = (captured.output?.['commit'] as Record<string, string>)['sha'] ?? '';
    expect((await git(root, 'cat-file', '-t', sha)).trim()).toBe('commit');
    expect(await git(root, 'for-each-ref', '--format=%(refname) %(objectname)')).toBe(
      [...refsBefore.trim().split('\n'), `refs/heads/aflow/x ${sha}`]
        .sort((a, b) => (a < b ? -1 : 1))
        .join('\n') + '\n',
    );
    // The fetch wrote no FETCH_HEAD another fetch of the folder's could be reading.
    await expect(readFile(join(root, '.git', 'FETCH_HEAD'), 'utf8')).rejects.toThrow();
  }, 30_000);

  it('leaves the operator checkout exactly as it was', async () => {
    // The whole reason this mode exists: the operator is a second writer, and
    // a publication must not need their working tree, index or branch.
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    const headBefore = (await git(root, 'rev-parse', 'HEAD')).trim();
    const branchBefore = (await git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();

    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor(
        { bindingId: 'hb', patch, commit: { branch: 'aflow/x', message: 'the change' } },
        captured,
      ),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('applied');
    expect(captured.output?.['files']).toEqual(['a.txt']);
    expect(captured.output?.['filesChanged']).toBe(1);

    const commit = captured.output?.['commit'] as Record<string, string> | undefined;
    expect(commit?.['branch']).toBe('aflow/x');
    expect(commit?.['message']).toBe('the change');
    expect(commit?.['baseSha']).toBe(headBefore);
    expect((await git(root, 'rev-parse', 'aflow/x')).trim()).toBe(commit?.['sha']);
    expect((await git(root, 'rev-parse', 'aflow/x^')).trim()).toBe(headBefore);
    expect(await git(root, 'show', 'aflow/x:a.txt')).toContain('EDITED');
    expect((await git(root, 'log', '-1', '--format=%s', 'aflow/x')).trim()).toBe('the change');

    // Untouched: same HEAD, same branch, nothing modified or left behind.
    expect((await git(root, 'rev-parse', 'HEAD')).trim()).toBe(headBefore);
    expect((await git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe(branchBefore);
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
    expect(await readFile(join(root, 'a.txt'), 'utf8')).not.toContain('EDITED');
    expect((await git(root, 'worktree', 'list')).split('\n').filter((l) => l !== '')).toHaveLength(
      1,
    );
  }, 30_000);

  it('reports the message as git recorded it, which is what an approval shows', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor(
        {
          bindingId: 'hb',
          patch,
          commit: { branch: 'aflow/x', message: '\nThe change   \n\n\nWhy it matters.\n\n' },
        },
        captured,
      ),
    );
    expect(result.status).toBe('SUCCEEDED');
    const commit = captured.output?.['commit'] as Record<string, string> | undefined;
    expect(commit?.['message']).toBe('The change\n\nWhy it matters.');
    expect((await git(root, 'log', '-1', '--format=%B', 'aflow/x')).replace(/\n+$/, '')).toBe(
      commit?.['message'],
    );
  }, 30_000);

  it('refuses to move a branch that already exists when no base is named', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    await git(root, 'branch', 'aflow/taken');
    const taken = (await git(root, 'rev-parse', 'aflow/taken')).trim();

    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor(
        { bindingId: 'hb', patch, commit: { branch: 'aflow/taken', message: 'the change' } },
        captured,
      ),
    );
    expect(result.status).toBe('FAILED');
    // Refused before a checkout is made, naming the branch and the two ways
    // out: an apply that reached git and failed there says something else.
    expect(result.error?.message ?? '').toContain('aflow/taken');
    expect(result.error?.message ?? '').toContain('`baseSha`');
    expect(result.error?.message ?? '').toContain('new branch name');
    expect((await git(root, 'rev-parse', 'aflow/taken')).trim()).toBe(taken);
  }, 30_000);

  it('makes no branch when the diff no longer fits', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFROM PATCH\nthree\n');
    });
    await writeFile(join(root, 'a.txt'), 'one\nMOVED ON\nthree\n');
    await git(root, 'commit', '-am', 'operator edit');

    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor(
        { bindingId: 'hb', patch, commit: { branch: 'aflow/x', message: 'the change' } },
        captured,
      ),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('conflict');
    expect(captured.output?.['filesChanged']).toBe(0);
    expect(captured.output?.['commit']).toBeUndefined();
    await expect(git(root, 'rev-parse', 'aflow/x')).rejects.toThrow();
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  }, 30_000);

  it("takes the operator's global identity when the repository names none", async () => {
    // Almost no repository carries a local identity, and the operator's own
    // lives in their global config. Reading two strings from it is not the risk
    // withholding that file addresses.
    await git(root, 'config', '--unset', 'user.email');
    await git(root, 'config', '--unset', 'user.name');
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });

    const captured: Captured = {};
    const result = await withGlobalConfig(
      '[user]\n\tname = Global Operator\n\temail = global@example.com\n',
      async () =>
        await createHostPatchHandler(policyPath).execute(
          contextFor(
            { bindingId: 'hb', patch, commit: { branch: 'aflow/x', message: 'the change' } },
            captured,
          ),
        ),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('applied');
    expect((await git(root, 'log', '-1', '--format=%an <%ae>', 'aflow/x')).trim()).toBe(
      'Global Operator <global@example.com>',
    );
  }, 30_000);

  it('names both remedies when nothing configures an identity', async () => {
    // A commit carries the operator's name. Making one up would put this lane's
    // guess into their history, so something has to say who they are.
    await git(root, 'config', '--unset', 'user.email');
    await git(root, 'config', '--unset', 'user.name');
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });

    const captured: Captured = {};
    const result = await withGlobalConfig(
      '',
      async () =>
        await createHostPatchHandler(policyPath).execute(
          contextFor(
            { bindingId: 'hb', patch, commit: { branch: 'aflow/x', message: 'the change' } },
            captured,
          ),
        ),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('user.email');
    expect(result.error?.message ?? '').toContain('globally');
    await expect(git(root, 'rev-parse', 'aflow/x')).rejects.toThrow();
  }, 30_000);
});

describe('appending a patch to the branch it was made on', () => {
  /** A branch one commit ahead of main, made the way an operator makes one. */
  async function reviewedBranch(): Promise<string> {
    await git(root, 'checkout', '-q', '-b', 'feat/fix');
    await writeFile(join(root, 'b.txt'), 'reviewed\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-m', 'the reviewed change');
    await git(root, 'checkout', '-q', 'main');
    return (await git(root, 'rev-parse', 'feat/fix')).trim();
  }

  async function publish(commit: Record<string, string>, patch: string) {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch, commit: { message: 'the fix', ...commit } }, captured),
    );
    return { result, captured };
  }

  it('advances the branch by one commit on its old head, leaving the checkout alone', async () => {
    const reviewed = await reviewedBranch();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'b.txt'), 'reviewed and fixed\n');
    }, 'feat/fix');
    const mainBefore = (await git(root, 'rev-parse', 'main')).trim();

    const { result, captured } = await publish({ branch: 'feat/fix', baseSha: reviewed }, patch);
    expect(result.status).toBe('SUCCEEDED');
    const commit = captured.output?.['commit'] as Record<string, unknown> | undefined;
    expect(commit?.['appended']).toBe(true);
    expect(commit?.['baseSha']).toBe(reviewed);
    expect((await git(root, 'rev-parse', 'feat/fix')).trim()).toBe(commit?.['sha']);
    // Shas, never the branch's name: both still name this commit once the branch moves.
    const sha = String(commit?.['sha']);
    expect(commit?.['range']).toBe(`${reviewed}..${sha}`);
    expect(commit?.['pushRefspec']).toBe(`${sha}:refs/heads/feat/fix`);
    expect((await git(root, 'rev-parse', 'feat/fix^')).trim()).toBe(reviewed);
    expect(await git(root, 'show', 'feat/fix:b.txt')).toBe('reviewed and fixed\n');

    expect((await git(root, 'rev-parse', 'HEAD')).trim()).toBe(mainBefore);
    expect((await git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe('main');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
    expect((await git(root, 'worktree', 'list')).split('\n').filter((l) => l !== '')).toHaveLength(
      1,
    );
  }, 30_000);

  it('takes the base as a sha, abbreviated or whole, and never as a branch name', async () => {
    const reviewed = await reviewedBranch();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'b.txt'), 'fixed\n');
    }, 'feat/fix');

    // The branch's own name would resolve to its head and always pass the
    // stale-base check, so the schema refuses it before anything is read.
    const named = await publish({ branch: 'feat/fix', baseSha: 'feat/fix' }, patch);
    expect(named.result.status).toBe('FAILED');
    expect(named.result.error?.message ?? '').toContain('not a branch or tag name');
    expect((await git(root, 'rev-parse', 'feat/fix')).trim()).toBe(reviewed);

    const { result, captured } = await publish(
      { branch: 'feat/fix', baseSha: reviewed.slice(0, 12) },
      patch,
    );
    expect(result.status).toBe('SUCCEEDED');
    const commit = captured.output?.['commit'] as Record<string, unknown>;
    expect(commit['appended']).toBe(true);
    expect(commit['baseSha']).toBe(reviewed);
  }, 30_000);

  it('reads a hex base as a sha even where a branch carries that name', async () => {
    const reviewed = await reviewedBranch();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'b.txt'), 'fixed\n');
    }, 'feat/fix');
    // A branch named like a sha, pointing at the head of the target branch:
    // read as a ref, it would make any base look current.
    await git(root, 'branch', 'deadbeef', 'feat/fix');

    const { result } = await publish({ branch: 'feat/fix', baseSha: 'deadbeef' }, patch);
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('`deadbeef` names no commit');
    expect((await git(root, 'rev-parse', 'feat/fix')).trim()).toBe(reviewed);
  }, 30_000);

  it('refuses an append onto a branch that moved since the patch was made', async () => {
    const reviewed = await reviewedBranch();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'b.txt'), 'fixed\n');
    }, 'feat/fix');
    await git(root, 'checkout', '-q', 'feat/fix');
    await writeFile(join(root, 'c.txt'), 'someone else\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-m', 'moved on');
    await git(root, 'checkout', '-q', 'main');
    const moved = (await git(root, 'rev-parse', 'feat/fix')).trim();

    const { result } = await publish({ branch: 'feat/fix', baseSha: reviewed }, patch);
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain(`\`${reviewed}\``);
    expect(result.error?.message ?? '').toContain(`\`feat/fix\` is at \`${moved}\``);
    expect((await git(root, 'rev-parse', 'feat/fix')).trim()).toBe(moved);
  }, 30_000);

  /** A repository the folder has as `origin`, one commit ahead of the folder's main. */
  async function upstreamAhead(): Promise<string> {
    const upstream = join(base, 'upstream');
    await run('git', ['clone', '-q', root, upstream]);
    await writeFile(join(upstream, 'c.txt'), 'merged upstream\n');
    await git(upstream, 'add', '-A');
    await git(upstream, '-c', 'user.email=u@e.com', '-c', 'user.name=U', 'commit', '-m', 'ahead');
    await git(root, 'remote', 'add', 'origin', upstream);
    return (await git(upstream, 'rev-parse', 'HEAD')).trim();
  }

  it("starts a new branch at a base behind the folder's HEAD", async () => {
    const behind = (await git(root, 'rev-parse', 'HEAD')).trim();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFIXED\nthree\n');
    });
    await writeFile(join(root, 'd.txt'), 'the operator moved on\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-m', 'moved on');
    const head = (await git(root, 'rev-parse', 'HEAD')).trim();

    const { result, captured } = await publish({ branch: 'aflow/fresh', baseSha: behind }, patch);
    expect(result.status).toBe('SUCCEEDED');
    const commit = captured.output?.['commit'] as Record<string, unknown>;
    expect(commit['appended']).toBe(false);
    expect(commit['baseSha']).toBe(behind);
    expect((await git(root, 'rev-parse', 'aflow/fresh^')).trim()).toBe(behind);
    expect((await git(root, 'rev-parse', 'HEAD')).trim()).toBe(head);
  }, 30_000);

  it("starts a new branch at a fetched remote commit ahead of the folder's HEAD", async () => {
    const ahead = await upstreamAhead();
    await git(root, 'fetch', '-q', 'origin');
    const head = (await git(root, 'rev-parse', 'HEAD')).trim();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'c.txt'), 'merged upstream, then fixed\n');
    }, 'origin/main');

    const { result, captured } = await publish({ branch: 'aflow/fresh', baseSha: ahead }, patch);
    expect(result.status).toBe('SUCCEEDED');
    const commit = captured.output?.['commit'] as Record<string, unknown>;
    expect(commit['baseSha']).toBe(ahead);
    expect((await git(root, 'rev-parse', 'aflow/fresh^')).trim()).toBe(ahead);
    expect(await git(root, 'show', 'aflow/fresh:c.txt')).toBe('merged upstream, then fixed\n');
    expect((await git(root, 'rev-parse', 'HEAD')).trim()).toBe(head);
    expect((await git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).trim()).toBe('main');
  }, 30_000);

  it('refuses a new branch at a base the folder does not have, naming it', async () => {
    const ahead = await upstreamAhead();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFIXED\nthree\n');
    });

    const { result } = await publish({ branch: 'aflow/fresh', baseSha: ahead }, patch);
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain(`\`${ahead}\` names no commit`);
    await expect(git(root, 'rev-parse', '--verify', 'aflow/fresh')).rejects.toThrow();
  }, 30_000);

  it('refuses an unknown base before any checkout is made', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    const { result } = await publish({ branch: 'aflow/x', baseSha: '0123456789abc' }, patch);
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('`0123456789abc` names no commit');
    await expect(git(root, 'rev-parse', '--verify', 'aflow/x')).rejects.toThrow();
    expect(await git(root, 'worktree', 'list', '--porcelain')).not.toContain('prunable');
    expect((await git(root, 'worktree', 'list')).split('\n').filter((l) => l !== '')).toHaveLength(
      1,
    );
  }, 30_000);

  it('refuses to advance a branch some checkout has open', async () => {
    await reviewedBranch();
    await git(root, 'checkout', '-q', 'feat/fix');
    const reviewed = (await git(root, 'rev-parse', 'HEAD')).trim();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'b.txt'), 'fixed\n');
    });

    const { result } = await publish({ branch: 'feat/fix', baseSha: reviewed }, patch);
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('is checked out in');
    expect((await git(root, 'rev-parse', 'feat/fix')).trim()).toBe(reviewed);
  }, 30_000);
});

describe('a conflict reports the remedy the refusal rules leave', () => {
  /** With no patch, the call publishes the branch as it stands. */
  async function patchCall(commit: Record<string, string>, patch?: string) {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', ...(patch === undefined ? {} : { patch }), commit }, captured),
    );
    return { result, output: captured.output };
  }

  /** A branch off main whose one commit sets `a.txt`'s middle line. */
  async function branchSetting(line: string): Promise<string> {
    await git(root, 'checkout', '-q', '-b', 'feat/fix');
    await writeFile(join(root, 'a.txt'), `one\n${line}\nthree\n`);
    await git(root, 'commit', '-qam', 'on the branch');
    await git(root, 'checkout', '-q', 'main');
    return (await git(root, 'rev-parse', 'feat/fix')).trim();
  }

  it('reports `publish_as_it_stands` where the existing head holds the change, and that publication is taken', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFIXED\nthree\n');
    });
    const head = await branchSetting('FIXED');

    const { result, output } = await patchCall(
      { branch: 'feat/fix', baseSha: head, message: 'the fix' },
      patch,
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(output?.['state']).toBe('conflict');
    expect(output?.['remedy']).toEqual({
      kind: 'publish_as_it_stands',
      at: head,
      branchExisted: true,
    });
    expect((await git(root, 'rev-parse', 'feat/fix')).trim()).toBe(head);

    const again = await patchCall({ branch: 'feat/fix', baseSha: head });
    expect(again.result.status).toBe('SUCCEEDED');
    const commit = again.output?.['commit'] as Record<string, unknown>;
    expect(commit['asItStands']).toBe(true);
    expect(commit['sha']).toBe(head);
  }, 30_000);

  it('reports `fit_branch_head` where the existing head lacks the change, and another `baseSha` is refused as a stale base', async () => {
    const madeAt = (await git(root, 'rev-parse', 'main')).trim();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFROM PATCH\nthree\n');
    });
    const head = await branchSetting('ON THE BRANCH');

    const { output } = await patchCall(
      { branch: 'feat/fix', baseSha: head, message: 'the fix' },
      patch,
    );
    expect(output?.['state']).toBe('conflict');
    expect(output?.['remedy']).toEqual({ kind: 'fit_branch_head', at: head, branchExisted: true });

    // The commission's own base, not the branch's head: refused before any apply.
    const elsewhere = await patchCall(
      { branch: 'feat/fix', baseSha: madeAt, message: 'the fix' },
      patch,
    );
    expect(elsewhere.result.status).toBe('FAILED');
    expect(elsewhere.result.error?.message ?? '').toContain(`\`feat/fix\` is at \`${head}\``);
    expect(elsewhere.result.error?.message ?? '').toContain('never merged onto a branch');
    expect((await git(root, 'rev-parse', 'feat/fix')).trim()).toBe(head);
  }, 30_000);

  it('reports `nothing_to_commit` where a new branch would start at a commit holding the change, and no branch is there to publish as it stands', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nEDITED\nthree\n');
    });
    await writeFile(join(root, 'a.txt'), 'one\nEDITED\nthree\n');
    await git(root, 'commit', '-qam', 'the same edit');
    const head = (await git(root, 'rev-parse', 'HEAD')).trim();

    const { output } = await patchCall({ branch: 'aflow/new', message: 'the change' }, patch);
    expect(output?.['state']).toBe('conflict');
    expect(output?.['remedy']).toEqual({
      kind: 'nothing_to_commit',
      at: head,
      branchExisted: false,
    });
    await expect(git(root, 'rev-parse', 'aflow/new')).rejects.toThrow();

    const asItStands = await patchCall({ branch: 'aflow/new', baseSha: head });
    expect(asItStands.result.status).toBe('FAILED');
    expect(asItStands.result.error?.message ?? '').toContain('has no branch `aflow/new`');
  }, 30_000);

  it('reports `fit_another_base` where a new branch lacks the change, and a new branch at another `baseSha` is taken', async () => {
    const madeAt = (await git(root, 'rev-parse', 'HEAD')).trim();
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFROM PATCH\nthree\n');
    });
    await writeFile(join(root, 'a.txt'), 'one\nMOVED ON\nthree\n');
    await git(root, 'commit', '-qam', 'operator edit');
    const head = (await git(root, 'rev-parse', 'HEAD')).trim();

    const { output } = await patchCall({ branch: 'aflow/new', message: 'the change' }, patch);
    expect(output?.['state']).toBe('conflict');
    expect(output?.['remedy']).toEqual({
      kind: 'fit_another_base',
      at: head,
      branchExisted: false,
    });

    const asItStands = await patchCall({ branch: 'aflow/new', baseSha: head });
    expect(asItStands.result.status).toBe('FAILED');
    expect(asItStands.result.error?.message ?? '').toContain('has no branch `aflow/new`');

    const atBase = await patchCall(
      { branch: 'aflow/new', baseSha: madeAt, message: 'the change' },
      patch,
    );
    expect(atBase.result.status).toBe('SUCCEEDED');
    expect(atBase.output?.['state']).toBe('applied');
    expect(atBase.output?.['remedy']).toBeUndefined();
    expect((await git(root, 'rev-parse', 'aflow/new^')).trim()).toBe(madeAt);
  }, 30_000);
});

describe('measuring what a push of the commit would add', () => {
  let origin: string;

  /** A remote the folder has fetched from once, holding its `main` as it was then. */
  beforeEach(async () => {
    origin = join(base, 'origin.git');
    await run('git', ['clone', '-q', '--bare', root, origin]);
    await git(root, 'remote', 'add', 'origin', origin);
    await git(root, 'fetch', '-q', 'origin');
  });

  async function commitLocally(file: string): Promise<string> {
    await writeFile(join(root, file), `${file}\n`);
    await git(root, 'add', '-A');
    await git(root, 'commit', '-q', '-m', `add ${file}`);
    return (await git(root, 'rev-parse', 'HEAD')).trim();
  }

  async function publish(commit: Record<string, unknown>) {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nFIXED\nthree\n');
    });
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor(
        { bindingId: 'hb', patch, commit: { branch: 'aflow/x', message: 'the fix', ...commit } },
        captured,
      ),
    );
    return { result, commit: captured.output?.['commit'] as Record<string, unknown> | undefined };
  }

  it("reports every commit the push would add, the folder's own unpushed ones included", async () => {
    const pushed = (await git(root, 'rev-parse', 'origin/main')).trim();
    const unpushed = await commitLocally('local.txt');

    const { result, commit } = await publish({ pushBase: 'main' });
    expect(result.status).toBe('SUCCEEDED');
    const sha = String(commit?.['sha']);
    expect(commit?.['range']).toBe(`${unpushed}..${sha}`);
    expect(commit?.['pushRange']).toBe(`${pushed}..${sha}`);
    expect(commit?.['pushBaseSha']).toBe(pushed);
    // `origin` holds nothing the commit does not: the base has not moved past it.
    expect(commit?.['baseMoved']).toBe(false);
    const carried = (await git(root, 'rev-list', String(commit?.['pushRange'])))
      .split('\n')
      .filter((line) => line !== '');
    expect(carried).toEqual([sha, unpushed]);
  }, 30_000);

  it('counts what the push changes, in all and within each area the caller names', async () => {
    await commitLocally('notes.md');
    const { result, commit } = await publish({
      pushBase: 'main',
      pushAreas: { docs: ['**/*.md'], code: ['**/*.txt'], none: ['nothing/**'] },
    });
    expect(result.status).toBe('SUCCEEDED');
    // `notes.md` gains one line; the fix replaces one line of `a.txt`.
    expect(commit?.['pushChanges']).toEqual({
      files: 2,
      lines: 3,
      areas: {
        docs: { files: 1, lines: 1 },
        code: { files: 1, lines: 2 },
        none: { files: 0, lines: 0 },
      },
    });
  }, 30_000);

  /** Move `origin`'s `main` on from another clone, as a colleague's push does; its new sha. */
  async function pushedElsewhere(
    file = 'c.txt',
    contents = 'pushed by someone else\n',
  ): Promise<string> {
    const elsewhere = join(base, 'elsewhere');
    await run('git', ['clone', '-q', origin, elsewhere]);
    await writeFile(join(elsewhere, file), contents);
    await git(elsewhere, 'add', '-A');
    await git(
      elsewhere,
      '-c',
      'user.email=u@e.com',
      '-c',
      'user.name=U',
      'commit',
      '-q',
      '-m',
      'c',
    );
    await git(elsewhere, 'push', '-q', 'origin', 'HEAD:main');
    return (await git(elsewhere, 'rev-parse', 'HEAD')).trim();
  }

  it('measures against the base as the remote holds it now, not as the folder last fetched it', async () => {
    const now = await pushedElsewhere();
    expect((await git(root, 'rev-parse', 'origin/main')).trim()).not.toBe(now);

    const { result, commit } = await publish({ pushBase: 'main' });
    expect(result.status).toBe('SUCCEEDED');
    expect(commit?.['pushRange']).toBe(`${now}..${String(commit?.['sha'])}`);
    // The commit was cut before `origin` gained `now`: the base moved past it.
    expect(commit?.['baseMoved']).toBe(true);
  }, 30_000);

  it("reads the fetch's own result where the remote's refspec does not map the base", async () => {
    await git(root, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/other');
    const stale = (await git(root, 'rev-parse', 'origin/main')).trim();
    const now = await pushedElsewhere();

    const { result, commit } = await publish({ pushBase: 'main' });
    expect(result.status).toBe('SUCCEEDED');
    expect(commit?.['pushRange']).toBe(`${now}..${String(commit?.['sha'])}`);
    // The tracking ref never moved: the range came from the fetch's own ref, not from it.
    expect((await git(root, 'rev-parse', 'origin/main')).trim()).toBe(stale);
  }, 30_000);

  it('resolves each of two concurrent fetches in one folder to its own branch', async () => {
    const mainNow = await pushedElsewhere();
    const release = join(base, 'release-work');
    await run('git', ['clone', '-q', origin, release]);
    await writeFile(join(release, 'r.txt'), 'only on release\n');
    await git(release, 'add', '-A');
    await git(release, '-c', 'user.email=u@e.com', '-c', 'user.name=U', 'commit', '-q', '-m', 'r');
    await git(release, 'push', '-q', 'origin', 'HEAD:release');
    const releaseNow = (await git(release, 'rev-parse', 'HEAD')).trim();
    expect(releaseNow).not.toBe(mainNow);

    for (let round = 0; round < 5; round += 1) {
      const [main, rel] = await Promise.all([
        resolvePushBase(root, 'main'),
        resolvePushBase(root, 'release'),
      ]);
      expect(main, `round ${String(round)}`).toBe(mainNow);
      expect(rel, `round ${String(round)}`).toBe(releaseNow);
    }
    // Each fetch's own ref is gone once read.
    expect(await git(root, 'for-each-ref', 'refs/aflow/')).toBe('');
  }, 60_000);

  it('resolves two concurrent fetches of one branch from one remote, moving no shared ref', async () => {
    // The default refspec maps `main` to `origin/main`, so a fetch that updated
    // it opportunistically would race the other fetch on that ref's lock.
    expect(await git(root, 'config', '--get-all', 'remote.origin.fetch')).toBe(
      '+refs/heads/*:refs/remotes/origin/*\n',
    );
    const stale = (await git(root, 'rev-parse', 'origin/main')).trim();
    const mainNow = await pushedElsewhere();
    await run('git', ['--git-dir', origin, 'tag', 'only-on-origin', 'main']);
    const refsBefore = await git(root, 'for-each-ref', '--format=%(refname) %(objectname)');
    // The folder's own fetch in `beforeEach` wrote one.
    await rm(join(root, '.git', 'FETCH_HEAD'));

    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.all([
        fetchBranchCommit(root, 'origin', 'main'),
        fetchBranchCommit(root, 'origin', 'main'),
      ]);
      expect(results, `round ${String(round)}`).toEqual([mainNow, mainNow]);
    }
    expect((await git(root, 'rev-parse', 'origin/main')).trim()).toBe(stale);
    expect(await git(root, 'for-each-ref', '--format=%(refname) %(objectname)')).toBe(refsBefore);
    await expect(readFile(join(root, '.git', 'FETCH_HEAD'), 'utf8')).rejects.toThrow();
  }, 60_000);

  it('sweeps scratch refs older than a day at the next fetch, and leaves recent ones', async () => {
    const head = (await git(root, 'rev-parse', 'HEAD')).trim();
    const now = Date.now();
    const old = fetchScratchRef(now - FETCH_SCRATCH_STALE_MS - 60_000);
    const recent = fetchScratchRef(now - 60_000);
    const unnamed = `${FETCH_SCRATCH_PREFIX}no-time`;
    for (const ref of [old, recent, unnamed]) await git(root, 'update-ref', ref, head);

    await fetchBranchCommit(root, 'origin', 'main');

    expect(
      (await git(root, 'for-each-ref', '--format=%(refname)', FETCH_SCRATCH_PREFIX)).trim(),
    ).toBe(recent);
  }, 30_000);

  it('refuses a base the remote does not have, with nothing made', async () => {
    const { result, commit } = await publish({ pushBase: 'no-such-branch' });
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('could not be fetched');
    expect(commit).toBeUndefined();
    await expect(git(root, 'rev-parse', '--verify', 'aflow/x')).rejects.toThrow();
  }, 30_000);

  it('refuses a local-only base at the commit by name, with nothing made or pushed', async () => {
    await git(root, 'checkout', '-q', '-b', 'aflow/stacked');
    await commitLocally('stacked.txt');
    await git(root, 'checkout', '-q', 'main');

    const { result, commit } = await publish({ pushBase: 'aflow/stacked' });
    expect(result.status).toBe('FAILED');
    const message = result.error?.message ?? '';
    expect(message).toContain('The base branch `aflow/stacked` is local-only');
    expect(message).toContain('No pull request can be opened against a base `origin` lacks.');
    expect(message).not.toContain("couldn't find remote ref");
    expect(commit).toBeUndefined();
    await expect(git(root, 'rev-parse', '--verify', 'aflow/x')).rejects.toThrow();
    expect((await git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/')).trim()).toBe(
      'refs/heads/main',
    );
  }, 30_000);

  it('refuses a base `origin` cannot be reached for as unreachable, not local-only', async () => {
    await git(root, 'remote', 'set-url', 'origin', join(base, 'gone.git'));
    const { result } = await publish({ pushBase: 'main' });
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('could not be fetched');
    expect(result.error?.message ?? '').not.toContain('local-only');
    await expect(git(root, 'rev-parse', '--verify', 'aflow/x')).rejects.toThrow();
  }, 30_000);

  it('refuses a folder with no `origin`, naming what it measured against', async () => {
    await git(root, 'remote', 'remove', 'origin');
    const { result } = await publish({ pushBase: 'main' });
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain(
      '`origin/main` is not a branch this folder can read',
    );
    await expect(git(root, 'rev-parse', '--verify', 'aflow/x')).rejects.toThrow();
  }, 30_000);

  it('reports no push range for a commit that names no push base', async () => {
    const { result, commit } = await publish({});
    expect(result.status).toBe('SUCCEEDED');
    expect(commit?.['pushRange']).toBeUndefined();
    expect(commit?.['pushBaseSha']).toBeUndefined();
    expect(commit).not.toHaveProperty('baseMoved');
  }, 30_000);

  describe('a branch of the same name on another remote', () => {
    let other: string;
    let othersMain: string;

    beforeEach(async () => {
      other = join(base, 'other.git');
      await run('git', ['clone', '-q', '--bare', origin, other]);
      const scratch = join(base, 'other-work');
      await run('git', ['clone', '-q', other, scratch]);
      await writeFile(join(scratch, 'd.txt'), 'only on the other remote\n');
      await git(scratch, 'add', '-A');
      await git(
        scratch,
        '-c',
        'user.email=u@e.com',
        '-c',
        'user.name=U',
        'commit',
        '-q',
        '-m',
        'd',
      );
      await git(scratch, 'push', '-q', 'origin', 'HEAD:main');
      othersMain = (await git(scratch, 'rev-parse', 'HEAD')).trim();
      await git(root, 'remote', 'add', 'other', other);
    });

    it("is not read as origin's base when its fetch runs beside origin's", async () => {
      const origins = (await git(root, 'ls-remote', 'origin', 'refs/heads/main')).split('\t')[0];
      expect(origins).not.toBe(othersMain);
      for (let round = 0; round < 5; round += 1) {
        const [pushBase, merged] = await Promise.all([
          resolvePushBase(root, 'main'),
          fetchMergeSource(root, 'other/main'),
        ]);
        expect(pushBase, `round ${String(round)}`).toBe(origins);
        expect(merged, `round ${String(round)}`).toBe(othersMain);
      }
      expect(await git(root, 'for-each-ref', 'refs/aflow/')).toBe('');
    }, 60_000);

    it("measures against origin's base, never the other remote's", async () => {
      const origins = (await git(root, 'ls-remote', 'origin', 'refs/heads/main')).split('\t')[0];
      const { result, commit } = await publish({ pushBase: 'main' });
      expect(result.status).toBe('SUCCEEDED');
      expect(commit?.['pushRange']).toBe(`${origins ?? ''}..${String(commit?.['sha'])}`);
      expect(origins).not.toBe(othersMain);
    }, 30_000);
  });

  describe("the push checks origin's base and URL in its own step", () => {
    /** The same folder, granted commands and pushes under `aflow/`. */
    beforeEach(async () => {
      const policy = JSON.parse(await readFile(policyPath, 'utf8')) as {
        bindings: Record<string, unknown>[];
      };
      policy.bindings.push({
        id: 'hb_push',
        root,
        mode: 'readwrite',
        allowsExecution: true,
        branchPolicy: { branchPrefix: 'aflow/' },
        singleFile: false,
        spaceId: 'space-test',
      });
      policy.bindings.push({
        id: 'hb_push_always',
        root,
        mode: 'readwrite',
        allowsExecution: true,
        branchPolicy: { branchPrefix: 'aflow/', pushApproval: 'always' },
        singleFile: false,
        spaceId: 'space-test',
      });
      await writeFile(policyPath, JSON.stringify(policy));
    });

    /** A push of the range's last commit, carrying `receipt` or a clean one for the range. */
    async function push(
      range: string,
      remote = 'origin',
      receipt?: string,
      options: { bindingId?: string; approvals?: PushApprovalReader } = {},
    ) {
      const [from = '', sha = ''] = range.split('..');
      const bindingId = options.bindingId ?? 'hb_push';
      const captured: Captured = {};
      const handler = createHostProcessHandler(policyPath, options.approvals ?? noPushApprovals);
      const result = await handler.execute({
        ...(contextFor(
          {
            bindingId,
            command: ['git', 'push', ...PUSH_REQUIRED_OPTIONS, remote, `${sha}:refs/heads/aflow/x`],
            pushBase: 'main',
            scan: {
              receipt:
                receipt ?? issueScanReceipt({ bindingId, base: from, sha, outcome: 'clean' }),
            },
          },
          captured,
        ) as object),
        operationId: 'host.process.exec',
      } as never);
      return { result, message: result.error?.message ?? '', output: captured.output };
    }

    /**
     * A clean receipt for `range` from an executor that has restarted since:
     * signed with a key drawn by another load of the module, as the process
     * before the restart drew its own.
     */
    async function receiptFromBeforeARestart(range: string): Promise<string> {
      const [from = '', sha = ''] = range.split('..');
      vi.resetModules();
      const before = await import('../scanReceipt.js');
      return before.issueScanReceipt({ bindingId: 'hb_push', base: from, sha, outcome: 'clean' });
    }

    /** What `host.commit.scan` returns of `range` in the pushing folder. */
    async function scanned(range: string): Promise<string> {
      const captured: Captured = {};
      const result = await createHostCommitHandler(policyPath).execute({
        ...(contextFor({ bindingId: 'hb_push', range }, captured) as object),
        operationId: 'host.commit.scan',
      } as never);
      expect(result.status, range).toBe('SUCCEEDED');
      return String(captured.output?.['receipt']);
    }

    async function pushedBranch(remote = origin): Promise<string | undefined> {
      const listed = await git(remote, 'ls-remote', remote, 'refs/heads/aflow/x');
      return listed.split('\t')[0] || undefined;
    }

    async function measured(): Promise<{ range: string; from: string; sha: string }> {
      const { commit } = await publish({ pushBase: 'main' });
      const range = String(commit?.['pushRange']);
      return { range, from: range.split('..')[0] ?? '', sha: range.split('..')[1] ?? '' };
    }

    it('pushes while origin holds the base the range was measured from', async () => {
      const { range, sha } = await measured();
      const { result } = await push(range);
      expect(result.status).toBe('SUCCEEDED');
      expect(await pushedBranch()).toBe(sha);
    }, 30_000);

    it('refuses the push by name where origin has lost the base the folder still has', async () => {
      const { range } = await measured();
      await git(origin, 'update-ref', '-d', 'refs/heads/main');
      const { result, message } = await push(range);
      expect(result.status).toBe('FAILED');
      expect(message).toContain('The base branch `main` is local-only');
      expect(await pushedBranch()).toBeUndefined();
    }, 30_000);

    it('refuses a receipt that starts above where origin is, which leaves unread what the push carries', async () => {
      const unpushed = await commitLocally('unpushed.txt');
      const { range, from, sha } = await measured();
      expect((await git(root, 'rev-parse', `${sha}^`)).trim()).toBe(unpushed);

      // The scans a caller could choose: the commit alone, and the commit over
      // its parent — each reads less than the push would send.
      for (const narrow of [`${sha}..${sha}`, `${unpushed}..${sha}`]) {
        const { result, message } = await push(range, 'origin', await scanned(narrow));
        expect(result.status, narrow).toBe('FAILED');
        expect(message, narrow).toContain(
          `\`origin/main\` is at \`${from}\`, so this push sends \`${from}..${sha}\`, and its ` +
            `receipt is for a scan of \`${narrow}\``,
        );
        expect(await pushedBranch()).toBeUndefined();
      }

      const { result } = await push(range, 'origin', await scanned(range));
      expect(result.status).toBe('SUCCEEDED');
      expect(await pushedBranch()).toBe(sha);
    }, 30_000);

    describe('a base that moved between the scan and the push (Plan 339 D3)', () => {
      /** The parents of `commit`, in order. */
      async function parentsOf(commit: string): Promise<string[]> {
        return (await git(root, 'rev-list', '--parents', '--no-walk', commit))
          .trim()
          .split(' ')
          .slice(1);
      }

      it('merges a base that merges cleanly and pushes the merge, recording it', async () => {
        const { range, from, sha } = await measured();
        const receipt = await scanned(range);
        const now = await pushedElsewhere();
        const { result, output } = await push(range, 'origin', receipt);
        expect(result.status).toBe('SUCCEEDED');

        const head = await pushedBranch();
        expect(head).toBeDefined();
        expect(head).not.toBe(sha);
        expect(await parentsOf(head ?? '')).toEqual([sha, now]);
        expect(output?.['baseMerge']).toEqual({
          baseMoved: true,
          scannedBase: from,
          base: now,
          branchCommit: sha,
          commit: head,
          localBranch: 'moved',
        });
        expect(output?.['rescanned']).toBe(`${now}..${head ?? ''}`);
        expect(output?.['command']).toContain(`${head ?? ''}:refs/heads/aflow/x`);
        // Under the operator's commit identity, holding both parents' changes.
        expect(
          (await git(root, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', head ?? '')).trim(),
        ).toBe('T <t@e.com>|T <t@e.com>');
        expect(await git(root, 'show', `${head ?? ''}:c.txt`)).toBe('pushed by someone else\n');
        expect(await git(root, 'show', `${head ?? ''}:a.txt`)).toBe('one\nFIXED\nthree\n');
      }, 30_000);

      it('refuses a base that conflicts with base_conflicts, naming the files, with nothing pushed', async () => {
        const { range, from, sha } = await measured();
        const receipt = await scanned(range);
        const now = await pushedElsewhere('a.txt', 'one\nCHANGED ELSEWHERE\nthree\n');
        const { result, message, output } = await push(range, 'origin', receipt);
        expect(result.status).toBe('FAILED');
        expect(message).toContain(`\`origin/main\` moved from \`${from}\` to \`${now}\``);
        expect(message).toContain(
          `\`${sha}\` no longer merges into it cleanly: \`a.txt\` conflict`,
        );
        expect(message).toContain('The remedy is the merge round');
        expect(message).toContain('`mergeFrom: origin/main`');
        expect(message).toContain('Nothing was pushed');
        expect(output?.['baseMerge']).toBeUndefined();
        expect(await pushedBranch()).toBeUndefined();
      }, 30_000);

      it('pushes the commit unchanged, recording no merge, where the base has not moved', async () => {
        const { range, sha } = await measured();
        const { result, output } = await push(range, 'origin', await scanned(range));
        expect(result.status).toBe('SUCCEEDED');
        expect(await pushedBranch()).toBe(sha);
        expect(output).not.toHaveProperty('baseMerge');
        expect(output).not.toHaveProperty('checkedMerge');
        expect(output).not.toHaveProperty('rescanned');
      }, 30_000);

      it("makes the merge whose tree merge-tree writes for its parents, as a commission's merge does", async () => {
        const { range, sha } = await measured();
        const receipt = await scanned(range);
        const now = await pushedElsewhere();
        const { result } = await push(range, 'origin', receipt);
        expect(result.status).toBe('SUCCEEDED');
        const head = (await pushedBranch()) ?? '';
        const tree = (await git(root, 'rev-parse', `${head}^{tree}`)).trim();

        const written = (await git(root, 'merge-tree', '--write-tree', sha, now)).trim();
        expect(tree).toBe(written);

        // The merge Plan 315 D15 makes in a commission's checkout, of the same parents.
        const scratch = await mkdtemp(join(tmpdir(), 'aflow-push-merge-'));
        const checkout = await prepareWorktree(root, scratch, 'merge', {
          dependencies: 'none',
          at: sha,
        });
        try {
          const commissioned = await mergeIntoCheckout(
            checkout,
            now,
            await commitIdentityArgs(root),
          );
          expect(commissioned?.conflicts).toEqual([]);
          // The checkout's merge lives in the checkout's own git directory.
          expect(
            (await git(checkout.path, 'rev-parse', `${commissioned?.commit ?? ''}^{tree}`)).trim(),
          ).toBe(tree);
        } finally {
          await removeWorktree(checkout.path);
          await rm(scratch, { recursive: true, force: true });
        }
      }, 30_000);

      it("moves the folder's branch to the merge, so the next publication appends to it and pushes", async () => {
        const { range, sha } = await measured();
        const receipt = await scanned(range);
        await pushedElsewhere();
        const first = await push(range, 'origin', receipt);
        expect(first.result.status).toBe('SUCCEEDED');
        const head = (await pushedBranch()) ?? '';
        expect(head).not.toBe(sha);
        expect((await git(root, 'rev-parse', 'aflow/x')).trim()).toBe(head);
        expect(first.output?.['baseMerge']).toMatchObject({ localBranch: 'moved' });

        // The next round's patch, made against what `origin` holds.
        const patch = await diffFor(async (d) => {
          await writeFile(join(d, 'b.txt'), 'the next round\n');
        }, head);
        const captured: Captured = {};
        const next = await createHostPatchHandler(policyPath).execute(
          contextFor(
            {
              bindingId: 'hb',
              patch,
              commit: {
                branch: 'aflow/x',
                message: 'the next round',
                baseSha: head,
                pushBase: 'main',
              },
            },
            captured,
          ),
        );
        expect(next.status).toBe('SUCCEEDED');
        const commit = captured.output?.['commit'] as Record<string, unknown>;
        expect(commit['appended']).toBe(true);
        const nextRange = String(commit['pushRange']);
        const second = await push(nextRange, 'origin', await scanned(nextRange));
        expect(second.result.status, second.message).toBe('SUCCEEDED');
        expect(await pushedBranch()).toBe(String(commit['sha']));
        expect((await git(root, 'rev-parse', `${String(commit['sha'])}^`)).trim()).toBe(head);
      }, 30_000);

      it('reads what the branch adds and not the lines the base gained, which origin already holds', async () => {
        const { range, sha } = await measured();
        const receipt = await scanned(range);
        // A line that looks like a secret, already on `origin` and not this branch's.
        const now = await pushedElsewhere(
          'deploy.ts',
          `const t = '${'ghp_' + 'A1b2C3d4E5'.repeat(4).slice(0, 36)}';\n`,
        );
        const { result, message, output } = await push(range, 'origin', receipt);
        expect(result.status, message).toBe('SUCCEEDED');
        const head = (await pushedBranch()) ?? '';
        expect(await parentsOf(head)).toEqual([sha, now]);
        expect(output?.['rescanned']).toBe(`${now}..${head}`);
      }, 30_000);

      it('pushes the merge on the grant for the refspec it was made from, and names the merge when it has none', async () => {
        const { range, sha } = await measured();
        const [from = ''] = range.split('..');
        const now = await pushedElsewhere();
        const receipt = issueScanReceipt({
          bindingId: 'hb_push_always',
          base: from,
          sha,
          outcome: 'clean',
        });
        const named = `${sha}:refs/heads/aflow/x`;

        const refused = await push(range, 'origin', receipt, { bindingId: 'hb_push_always' });
        expect(refused.result.status).toBe('FAILED');
        const pushedRefspec = /approved this push — `([0-9a-f]{40,64}):refs\/heads\/aflow\/x`/.exec(
          refused.message,
        );
        expect(pushedRefspec?.[1]).toBeDefined();
        expect(pushedRefspec?.[1]).not.toBe(sha);
        expect(refused.message).toContain(
          `the merge of \`origin/main\` into \`${named}\`, which an approval of \`${named}\` covers`,
        );
        expect(await pushedBranch()).toBeUndefined();

        const hash = hostPushRequestHash({ bindingId: 'hb_push_always', refspec: named, receipt });
        const approved = await push(range, 'origin', receipt, {
          bindingId: 'hb_push_always',
          approvals: pushApprovalsHolding(
            new Map([
              [
                `undefined:undefined:${hash}`,
                { requestHash: hash, decision: 'approved' as const, approvedBy: 'operator-1' },
              ],
            ]),
          ),
        });
        expect(approved.result.status, approved.message).toBe('SUCCEEDED');
        const head = (await pushedBranch()) ?? '';
        expect(await parentsOf(head)).toEqual([sha, now]);
      }, 30_000);

      it('records a SHA-1 or SHA-256 merge as the merge helper makes it, and no other length', () => {
        const sha256 = (digit: string) => digit.repeat(64);
        const recorded = {
          baseMoved: true,
          scannedBase: sha256('a'),
          base: sha256('b'),
          branchCommit: sha256('c'),
          commit: sha256('d'),
          localBranch: 'moved',
        };
        expect(HostPushBaseMergeSchema.safeParse(recorded).success).toBe(true);
        expect(
          HostPushBaseMergeSchema.safeParse({ ...recorded, commit: 'd'.repeat(40) }).success,
        ).toBe(true);
        for (const length of [39, 41, 63, 65]) {
          expect(
            HostPushBaseMergeSchema.safeParse({ ...recorded, commit: 'd'.repeat(length) }).success,
            String(length),
          ).toBe(false);
          expect(HOST_FULL_SHA_PATTERN.test('d'.repeat(length)), String(length)).toBe(false);
        }
      });
    });

    it('pushes on its own scan where the executor restarted since the receipt was issued', async () => {
      const { range, sha } = await measured();
      const stale = await receiptFromBeforeARestart(range);
      const { result, output } = await push(range, 'origin', stale);
      expect(result.status).toBe('SUCCEEDED');
      expect(output?.['rescanned']).toBe(range);
      expect(await pushedBranch()).toBe(sha);
    }, 30_000);

    it('replaces a receipt from before a restart and a moved base with one scan', async () => {
      const { range, sha } = await measured();
      const stale = await receiptFromBeforeARestart(range);
      const now = await pushedElsewhere();
      const { result, output } = await push(range, 'origin', stale);
      expect(result.status).toBe('SUCCEEDED');
      const head = (await pushedBranch()) ?? '';
      expect((await git(root, 'rev-list', '--parents', '--no-walk', head)).trim()).toBe(
        `${head} ${sha} ${now}`,
      );
      expect(output?.['rescanned']).toBe(`${now}..${head}`);
    }, 30_000);

    it('clears nothing with a receipt it cannot read: its own scan finds what is there', async () => {
      await writeFile(
        join(root, 'deploy.ts'),
        `const t = '${'ghp_' + 'A1b2C3d4E5'.repeat(4).slice(0, 36)}';\n`,
      );
      await git(root, 'add', '-A');
      await git(root, 'commit', '-q', '-m', 'a token');
      const { range } = await measured();
      const { result, message } = await push(
        range,
        'origin',
        await receiptFromBeforeARestart(range),
      );
      expect(result.status).toBe('FAILED');
      expect(message).toContain(`The push scanned \`${range}\``);
      expect(message).toContain('deploy.ts');
      expect(message).toContain('github-token');
      expect(message).toContain('Nothing was pushed');
      expect(await pushedBranch()).toBeUndefined();
    }, 30_000);

    /** `host.file.patch` asked to publish `branch` as it stands, at `head`: no diff, no message. */
    async function asItStands(head: string, branch = 'aflow/x') {
      const captured: Captured = {};
      const result = await createHostPatchHandler(policyPath).execute(
        contextFor(
          { bindingId: 'hb_push', commit: { branch, baseSha: head, pushBase: 'main' } },
          captured,
        ),
      );
      return { result, output: captured.output, message: result.error?.message ?? '' };
    }

    it('publishes a branch as it stands: its head is checked, scanned and pushed, with no patch', async () => {
      const { sha } = await measured();
      const pushedBase = (await git(origin, 'rev-parse', 'main')).trim();

      const { result, output } = await asItStands(sha);
      expect(result.status).toBe('SUCCEEDED');
      expect(output).toMatchObject({ state: 'applied', filesChanged: 0, files: [] });
      const commit = output?.['commit'] as Record<string, unknown>;
      expect(commit).toMatchObject({
        branch: 'aflow/x',
        sha,
        message: 'the fix',
        asItStands: true,
        appended: false,
        pushBaseSha: pushedBase,
        pushRange: `${pushedBase}..${sha}`,
        baseMoved: false,
        pushRefspec: `${sha}:refs/heads/aflow/x`,
      });
      // Nothing was made: the branch is where it was.
      expect((await git(root, 'rev-parse', 'aflow/x')).trim()).toBe(sha);

      const checkedOutput: Captured = {};
      const checked = await createHostCommitCheckHandler(policyPath).execute({
        ...(contextFor({ bindingId: 'hb_push', sha, base: pushedBase }, checkedOutput) as object),
        operationId: 'host.commit.check',
      } as never);
      expect(checked.status).toBe('SUCCEEDED');
      expect(checkedOutput.output?.['clearedSha']).toBe(sha);

      const range = String(commit['pushRange']);
      const pushed = await push(range, 'origin', await scanned(range));
      expect(pushed.result.status).toBe('SUCCEEDED');
      expect(await pushedBranch()).toBe(sha);
    }, 30_000);

    it('publishes at its head a branch that moved on from `baseSha` — the commit a refused push left — making nothing', async () => {
      // A first publication committed the patch on the branch, and its push
      // never landed: the branch is one commit past the base the patch was made against.
      const { sha } = await measured();
      const madeAgainst = (await git(root, 'rev-parse', `${sha}^`)).trim();
      const pushedBase = (await git(origin, 'rev-parse', 'main')).trim();

      // The patch cannot go again: the branch already holds it, past its base.
      const again = await publish({ pushBase: 'main', baseSha: madeAgainst });
      expect(again.result.status).toBe('FAILED');
      expect(again.result.error?.message).toContain(
        `\`aflow/x\` is at \`${sha}\`, which already holds this patch on top of \`${madeAgainst}\``,
      );
      expect(again.result.error?.message).toContain('so the branch is published as it stands');

      // With no change, the same base publishes the branch at its head.
      const { result, output } = await asItStands(madeAgainst);
      expect(result.status).toBe('SUCCEEDED');
      expect(output).toMatchObject({ state: 'applied', filesChanged: 0, files: [] });
      const commit = output?.['commit'] as Record<string, unknown>;
      expect(commit).toMatchObject({
        branch: 'aflow/x',
        sha,
        baseSha: madeAgainst,
        asItStands: true,
        pushRange: `${pushedBase}..${sha}`,
        pushRefspec: `${sha}:refs/heads/aflow/x`,
      });
      expect((await git(root, 'rev-parse', 'aflow/x')).trim()).toBe(sha);
      expect((await git(root, 'rev-list', '--count', `${madeAgainst}..aflow/x`)).trim()).toBe('1');

      const checked: Captured = {};
      const check = await createHostCommitCheckHandler(policyPath).execute({
        ...(contextFor({ bindingId: 'hb_push', sha, base: pushedBase }, checked) as object),
        operationId: 'host.commit.check',
      } as never);
      expect(check.status).toBe('SUCCEEDED');
      expect(checked.output?.['clearedSha']).toBe(sha);

      const range = String(commit['pushRange']);
      const pushed = await push(range, 'origin', await scanned(range));
      expect(pushed.result.status).toBe('SUCCEEDED');
      expect(await pushedBranch()).toBe(sha);
    }, 30_000);

    it('refuses to publish as it stands a branch that is missing, or whose head does not hold `baseSha`, making nothing', async () => {
      const { sha } = await measured();
      const missing = await asItStands(sha, 'aflow/none');
      expect(missing.result.status).toBe('FAILED');
      expect(missing.message).toContain('no branch `aflow/none` to publish as it stands');

      // A commit beside the branch rather than under it: the branch named is not this one.
      const beside = await commitLocally('beside.txt');
      const replaced = await asItStands(beside);
      expect(replaced.result.status).toBe('FAILED');
      expect(replaced.message).toContain(
        `\`aflow/x\` is at \`${sha}\`, which does not hold \`${beside}\``,
      );
      expect((await git(root, 'rev-parse', 'aflow/x')).trim()).toBe(sha);
    }, 30_000);

    it('fails when origin rewound the base, which would send what the scan left out', async () => {
      const unpushed = await commitLocally('leaked.txt');
      await git(root, 'push', '-q', 'origin', 'HEAD:main');
      const { range, from } = await measured();
      expect(from).toBe(unpushed);

      const before = (await git(root, 'rev-parse', `${unpushed}^`)).trim();
      await git(root, 'push', '-q', '--force', 'origin', `${before}:refs/heads/main`);
      const { result, message } = await push(range);
      expect(result.status).toBe('FAILED');
      expect(message).toContain(`\`origin/main\` is at \`${before}\``);
      expect(message).toContain(`its receipt is for a scan of \`${range}\``);
      expect(message).toContain('Nothing was pushed');
      expect(await pushedBranch()).toBeUndefined();
    }, 30_000);

    it('reads the base as origin stores it, whatever a replace ref stands in for it', async () => {
      const unpushed = await commitLocally('leaked.txt');
      await git(root, 'push', '-q', 'origin', 'HEAD:main');
      const { range, from } = await measured();
      expect(from).toBe(unpushed);
      const before = (await git(root, 'rev-parse', `${unpushed}^`)).trim();
      await git(root, 'push', '-q', '--force', 'origin', `${before}:refs/heads/main`);
      // A stand-in for the rewound base that descends from the measured one.
      const tree = (await git(root, 'rev-parse', `${before}^{tree}`)).trim();
      const standIn = (await git(root, 'commit-tree', tree, '-p', unpushed, '-m', 'x')).trim();
      await git(root, 'replace', before, standIn);
      // The planted ref bites git as the operator runs it — without the
      // variable a publication's check, like this lane, runs under.
      const { GIT_NO_REPLACE_OBJECTS: _withheld, ...operatorEnv } = process.env;
      await run('git', ['-C', root, 'merge-base', '--is-ancestor', unpushed, before], {
        env: operatorEnv,
      });

      const { result, message } = await push(range);
      expect(result.status).toBe('FAILED');
      expect(message).toContain(`\`origin/main\` is at \`${before}\``);
      expect(await pushedBranch()).toBeUndefined();
    }, 30_000);

    it('fails when origin rewrote the base onto another line, saying from where to where', async () => {
      const { range, from } = await measured();
      const tree = (await git(root, 'rev-parse', `${from}^{tree}`)).trim();
      const parent = (await git(root, 'rev-parse', `${from}^`).catch(() => '')).trim();
      const sibling = (
        await git(root, 'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'rewritten')
      ).trim();
      await git(root, 'push', '-q', '--force', 'origin', `${sibling}:refs/heads/main`);
      const { result, message } = await push(range);
      expect(result.status).toBe('FAILED');
      expect(message).toContain(`\`origin/main\` is at \`${sibling}\``);
      expect(message).toContain(`its receipt is for a scan of \`${from}..`);
      expect(await pushedBranch()).toBeUndefined();
    }, 30_000);

    it('fails a push origin sends elsewhere than it fetches, naming both, with nothing pushed', async () => {
      const { range } = await measured();
      const elsewhere = join(base, 'push-only.git');
      await run('git', ['init', '-q', '--bare', elsewhere]);
      await git(root, 'config', 'remote.origin.pushurl', elsewhere);
      const { result, message } = await push(range);
      expect(result.status).toBe('FAILED');
      expect(message).toContain(`A push to \`origin\` goes to \`${elsewhere}\``);
      expect(message).toContain(`its base was fetched from \`${origin}\``);
      expect(message).toContain('Nothing was pushed');
      expect(await pushedBranch()).toBeUndefined();
      expect(await pushedBranch(elsewhere)).toBeUndefined();
    }, 30_000);

    it('fails a push a `pushInsteadOf` rewrite sends elsewhere', async () => {
      const { range } = await measured();
      const elsewhere = join(base, 'rewritten.git');
      await run('git', ['init', '-q', '--bare', elsewhere]);
      await git(root, 'config', `url.${elsewhere}.pushInsteadOf`, origin);
      const { result, message } = await push(range);
      expect(result.status).toBe('FAILED');
      expect(message).toContain(`goes to \`${elsewhere}\``);
      expect(await pushedBranch(elsewhere)).toBeUndefined();
    }, 30_000);

    it('refuses the check on a push to another remote, and on anything but a push', async () => {
      const { range } = await measured();
      await git(root, 'remote', 'add', 'mirror', origin);
      const other = await push(range, 'mirror');
      expect(other.result.status).toBe('FAILED');
      expect(other.message).toContain('This push names `mirror`');
      expect(await pushedBranch()).toBeUndefined();

      const captured: Captured = {};
      const notPush = await createHostProcessHandler(policyPath, noPushApprovals).execute({
        ...(contextFor(
          {
            bindingId: 'hb_push',
            command: ['git', 'status'],
            pushBase: 'main',
          },
          captured,
        ) as object),
        operationId: 'host.process.exec',
      } as never);
      expect(notPush.status).toBe('FAILED');
      expect(notPush.error?.message ?? '').toContain('`pushBase` is checked before a push');
    }, 30_000);
  });
});

describe("a commission's diff taken by reference", () => {
  const REF = 'gs://file-store/tenants/t_1/runs/r_1/steps/s_1/attempt/1/patch.json';

  /**
   * The job's input at its own ref, and every other ref read from `stored`.
   * Each stored ref fetched whole is recorded in `fetched`.
   */
  function contextWithStore(
    input: unknown,
    stored: ReadonlyMap<string, unknown>,
    captured: Captured,
    fetched: string[] = [],
  ): never {
    return {
      ...(contextFor(input, captured) as object),
      readPayload: (ref: string) => {
        if (ref === 'inline:x') return Promise.resolve(input);
        fetched.push(ref);
        if (!stored.has(ref)) return Promise.reject(new Error(`Payload not found: ${ref}`));
        return Promise.resolve(stored.get(ref));
      },
      payloadExists: (ref: string) => Promise.resolve(stored.has(ref)),
    } as never;
  }

  it('applies the diff the ref names to the working tree', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nBY REFERENCE\nthree\n');
    });
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore({ bindingId: 'hb', patchRef: REF }, new Map([[REF, patch]]), captured),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('applied');
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('BY REFERENCE');
  });

  it('commits a diff past the inline cap whole', async () => {
    const lines = Array.from(
      { length: 60_000 },
      (_, i) => `line ${String(i)} of a change larger than any inline copy of it`,
    );
    const body = `${lines.join('\n')}\n`;
    const work = await mkdtemp(join(tmpdir(), 'aflow-diffsrc-'));
    await git(root, 'worktree', 'add', '--detach', work, 'HEAD');
    await writeFile(join(work, 'large.txt'), body);
    await git(work, 'add', '-A');
    const { stdout: patch } = await run('git', ['-C', work, 'diff', '--cached'], {
      maxBuffer: 64 * 1024 * 1024,
    });
    await git(root, 'worktree', 'remove', '--force', work);
    expect(Buffer.byteLength(patch, 'utf8')).toBeGreaterThan(INLINE_DIFF_CAP_BYTES);

    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore(
        { bindingId: 'hb', patchRef: REF, commit: { branch: 'aflow/large', message: 'large' } },
        new Map([[REF, patch]]),
        captured,
      ),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('applied');
    const { stdout: committed } = await run('git', ['-C', root, 'show', 'aflow/large:large.txt'], {
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(committed).toBe(body);
  }, 60_000);

  describe('a fix round publishes its patchRef onto the branch head it was made on', () => {
    /** A branch one commit ahead of main, its head the fix round's `baseSha`. */
    async function roundOneBranch(): Promise<string> {
      await git(root, 'checkout', '-q', '-b', 'aflow/fix');
      await writeFile(join(root, 'b.txt'), 'round one\n');
      await git(root, 'add', '-A');
      await git(root, 'commit', '-qm', 'round one');
      await git(root, 'checkout', '-q', 'main');
      return (await git(root, 'rev-parse', 'aflow/fix')).trim();
    }

    async function publishByRef(commit: Record<string, string>, patch?: string) {
      const captured: Captured = {};
      const input = { bindingId: 'hb', ...(patch === undefined ? {} : { patchRef: REF }), commit };
      const result = await createHostPatchHandler(policyPath).execute(
        contextWithStore(input, new Map(patch === undefined ? [] : [[REF, patch]]), captured),
      );
      return { result, output: captured.output };
    }

    it('applies the patch on top of the head and reports appended true with a new head', async () => {
      const head = await roundOneBranch();
      const patch = await diffFor(async (d) => {
        await writeFile(join(d, 'b.txt'), 'round two\n');
      }, 'aflow/fix');

      const { result, output } = await publishByRef(
        { branch: 'aflow/fix', baseSha: head, message: 'Round two' },
        patch,
      );
      expect(result.status).toBe('SUCCEEDED');
      expect(output).toMatchObject({ state: 'applied', filesChanged: 1, files: ['b.txt'] });
      const commit = output?.['commit'] as Record<string, unknown>;
      expect(commit['appended']).toBe(true);
      expect(commit['asItStands']).toBeUndefined();
      expect(commit['baseSha']).toBe(head);
      const newHead = (await git(root, 'rev-parse', 'aflow/fix')).trim();
      expect(newHead).not.toBe(head);
      expect(commit['sha']).toBe(newHead);
      expect(await git(root, 'show', 'aflow/fix:b.txt')).toBe('round two\n');
    }, 30_000);

    it('still publishes the branch as it stands for `baseSha` alone, with no patchRef', async () => {
      const head = await roundOneBranch();
      const { result, output } = await publishByRef({ branch: 'aflow/fix', baseSha: head });
      expect(result.status).toBe('SUCCEEDED');
      expect(output).toMatchObject({ state: 'applied', filesChanged: 0 });
      expect(output?.['commit']).toMatchObject({ sha: head, appended: false, asItStands: true });
      expect((await git(root, 'rev-parse', 'aflow/fix')).trim()).toBe(head);
    }, 30_000);

    it('has the input schema refuse a patchRef with no message, so the branch is never published as it stands', async () => {
      const head = await roundOneBranch();
      const patch = await diffFor(async (d) => {
        await writeFile(join(d, 'b.txt'), 'round two\n');
      }, 'aflow/fix');

      const { result, output } = await publishByRef({ branch: 'aflow/fix', baseSha: head }, patch);
      expect(result.status).toBe('FAILED');
      // The refusal is HostFilePatchInputSchema's `commit.message` issue. The
      // handler has no refusal of its own for this call.
      const message = result.error?.message ?? '';
      expect(message).toContain('every commit this makes needs one');
      expect(message).toContain('never dropped for a branch as it stands');
      expect(output?.['commit']).toBeUndefined();
      expect((await git(root, 'rev-parse', 'aflow/fix')).trim()).toBe(head);
    }, 30_000);

    it('refuses a patchRef whose commit is already the branch head, naming it as on the branch', async () => {
      const madeAt = await roundOneBranch();
      const patch = await diffFor(async (d) => {
        await writeFile(join(d, 'b.txt'), 'round two\n');
      }, 'aflow/fix');
      const first = await publishByRef(
        { branch: 'aflow/fix', baseSha: madeAt, message: 'Round two' },
        patch,
      );
      expect(first.result.status).toBe('SUCCEEDED');
      const committed = (await git(root, 'rev-parse', 'aflow/fix')).trim();

      const again = await publishByRef(
        { branch: 'aflow/fix', baseSha: madeAt, message: 'Round two' },
        patch,
      );
      expect(again.result.status).toBe('FAILED');
      const message = again.result.error?.message ?? '';
      expect(message).toContain(`\`aflow/fix\` is at \`${committed}\`, which already holds`);
      expect(message).toContain('The change is already on the branch');
      expect(message).not.toContain('pushed');
      expect(message).toContain(
        `Publish again with no \`patchRef\` or \`patch\`, \`branch\` \`aflow/fix\` and \`baseSha\` \`${committed}\``,
      );
      expect(message).not.toContain('commission the fix again');
      expect(message).not.toContain('Commission the fix again');
      expect((await git(root, 'rev-parse', 'aflow/fix')).trim()).toBe(committed);
      expect(
        (await git(root, 'worktree', 'list')).split('\n').filter((l) => l !== ''),
      ).toHaveLength(1);
    }, 30_000);

    it('probes a folder connected inside the repository from the top level, where the patch reads whole', async () => {
      // The commit applies the patch at the clone's top level, `a.txt` included.
      // Probed from the folder, `git apply` skips `a.txt`, which sits outside
      // it, and the probe fits on the folder's part of the change alone.
      const folder = join(root, 'packages', 'app');
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'index.ts'), 'export const app = 1;\n');
      await git(root, 'add', '-A');
      await git(root, 'commit', '-qm', 'a package');
      const madeAt = await roundOneBranch();
      const patch = await diffFor(async (d) => {
        await writeFile(join(d, 'packages', 'app', 'index.ts'), 'export const app = 2;\n');
        await writeFile(join(d, 'a.txt'), 'one\nOUTSIDE THE FOLDER\nthree\n');
      }, 'aflow/fix');
      expect(patch).toContain('a/packages/app/index.ts');
      expect(patch).toContain('a/a.txt');

      // The branch moved on with the folder's part of the change and not the rest.
      await git(root, 'checkout', '-q', 'aflow/fix');
      await writeFile(join(folder, 'index.ts'), 'export const app = 2;\n');
      await git(root, 'commit', '-qam', 'the folder part only');
      await git(root, 'checkout', '-q', 'main');
      const moved = (await git(root, 'rev-parse', 'aflow/fix')).trim();

      const folderPolicy = join(base, 'folder-policy.json');
      await writeFile(
        folderPolicy,
        JSON.stringify({
          version: 1,
          bindings: [
            {
              id: 'hb_folder',
              root: folder,
              mode: 'readwrite',
              allowsExecution: false,
              singleFile: false,
              spaceId: 'space-test',
            },
          ],
        }),
      );
      const captured: Captured = {};
      const input = {
        bindingId: 'hb_folder',
        patchRef: REF,
        commit: { branch: 'aflow/fix', baseSha: madeAt, message: 'Round two' },
      };
      const result = await createHostPatchHandler(folderPolicy).execute(
        contextWithStore(input, new Map([[REF, patch]]), captured),
      );

      // The branch lacks `a.txt`'s part, so publishing it as it stands would drop it.
      expect(result.status).toBe('FAILED');
      const message = result.error?.message ?? '';
      expect(message).not.toContain('already holds this patch');
      expect(message).toContain(`\`aflow/fix\` is at \`${moved}\``);
      expect(message).toContain('Commission the fix again');
      expect((await git(root, 'rev-parse', 'aflow/fix')).trim()).toBe(moved);
    }, 30_000);
  });

  it('refuses a call naming neither, saying which to pass', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb' }, captured),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('`patchRef` for the change a commission');
  });

  it('refuses a call naming both, since they would be two diffs', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patch: 'diff --git a/x b/x\n', patchRef: REF }, captured),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('not both');
  });

  it('refuses a ref that names nothing, and says how to get a fresh one', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore({ bindingId: 'hb', patchRef: REF }, new Map(), captured),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('validation');
    expect(result.error?.retryable).toBe(false);
    expect(result.error?.message ?? '').toContain('Commission the change again');
  });

  it('retries a failed store read of a `patchRef`, and the retry applies it', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nPATCHREF RETRY\nthree\n');
    });
    const stored = new Map([[REF, patch]]);
    let reads = 0;
    const attempt = (): never => {
      const captured: Captured = {};
      const base = contextWithStore({ bindingId: 'hb', patchRef: REF }, stored, captured) as {
        readPayload: (ref: string) => Promise<unknown>;
      };
      return {
        ...base,
        readPayload: (ref: string) => {
          if (ref === REF && reads++ === 0) {
            return Promise.reject(new Error('connection reset by store'));
          }
          return base.readPayload(ref);
        },
      } as never;
    };

    const first = await createHostPatchHandler(policyPath).execute(attempt());
    expect(first.status).toBe('FAILED');
    expect(first.error?.classification).toBe('provider');
    expect(first.error?.retryable).toBe(true);
    const message = first.error?.message ?? '';
    expect(message).toContain('The store failed to answer a read of the diff `patchRef` names');
    expect(message).not.toContain('connection reset by store');
    expect(message).toContain('Retry the call');
    expect(message).not.toContain('Commission the change again');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');

    const second = await createHostPatchHandler(policyPath).execute(attempt());
    expect(second.status).toBe('SUCCEEDED');
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('PATCHREF RETRY');
  });

  it('names a store that fails both the `patchRef` read and the existence query as retryable', async () => {
    const captured: Captured = {};
    const context = {
      ...(contextWithStore({ bindingId: 'hb', patchRef: REF }, new Map(), captured) as object),
      payloadExists: () => Promise.reject(new Error('store unavailable')),
    } as never;
    const result = await createHostPatchHandler(policyPath).execute(context);
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('provider');
    expect(result.error?.retryable).toBe(true);
    const message = result.error?.message ?? '';
    expect(message).toContain('Retry the call');
    expect(message).not.toContain('store unavailable');
    expect(message).not.toContain('Commission the change again');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('applies a literal stored diff reference written into `patch`', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nLITERAL REF\nthree\n');
    });
    const captured: Captured = {};
    const fetched: string[] = [];
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore({ bindingId: 'hb', patch: REF }, new Map([[REF, patch]]), captured, fetched),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('applied');
    expect(fetched).toEqual([REF]);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('LITERAL REF');
  });

  it('applies a content-addressed diff reference in `patch`', async () => {
    const content = `gs://file-store/tenants/t_1/content/${'a'.repeat(64)}/patch.json`;
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nBY CONTENT\nthree\n');
    });
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore(
        { bindingId: 'hb', patch: content, commit: { branch: 'aflow/content', message: 'c' } },
        new Map([[content, patch]]),
        captured,
      ),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(captured.output?.['state']).toBe('applied');
    expect(await git(root, 'show', 'aflow/content:a.txt')).toContain('BY CONTENT');
  });

  it('retries a failed store read of a stored ref in `patch`, and the retry applies it', async () => {
    const patch = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nAFTER RETRY\nthree\n');
    });
    const stored = new Map([[REF, patch]]);
    let reads = 0;
    const attempt = (): never => {
      const captured: Captured = {};
      const base = contextWithStore({ bindingId: 'hb', patch: REF }, stored, captured) as {
        readPayload: (ref: string) => Promise<unknown>;
      };
      return {
        ...base,
        readPayload: (ref: string) => {
          if (ref === REF && reads++ === 0) {
            return Promise.reject(new Error('connection reset by store'));
          }
          return base.readPayload(ref);
        },
      } as never;
    };

    const first = await createHostPatchHandler(policyPath).execute(attempt());
    expect(first.status).toBe('FAILED');
    expect(first.error?.classification).toBe('provider');
    expect(first.error?.retryable).toBe(true);
    const message = first.error?.message ?? '';
    expect(message).toContain('The store failed to answer a read of the diff `patch` names');
    expect(message).not.toContain('connection reset by store');
    expect(message).toContain('Retry the call');
    expect(message).not.toContain('`patchRef`');
    expect(message).not.toContain('Commission the change again');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');

    const second = await createHostPatchHandler(policyPath).execute(attempt());
    expect(second.status).toBe('SUCCEEDED');
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('AFTER RETRY');
  });

  it('names a store that fails both the read and the existence query as retryable', async () => {
    const captured: Captured = {};
    const context = {
      ...(contextWithStore({ bindingId: 'hb', patch: REF }, new Map(), captured) as object),
      payloadExists: () => Promise.reject(new Error('store unavailable')),
    } as never;
    const result = await createHostPatchHandler(policyPath).execute(context);
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('provider');
    expect(result.error?.retryable).toBe(true);
    expect(result.error?.message ?? '').toContain('Retry the call');
    expect(result.error?.message ?? '').not.toContain('store unavailable');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it("refuses a stored ref in `patch` to another tenant's diff as a permission", async () => {
    const captured: Captured = {};
    const context = {
      ...(contextWithStore({ bindingId: 'hb', patch: REF }, new Map(), captured) as object),
      readPayload: (ref: string) =>
        ref === 'inline:x'
          ? Promise.resolve({ bindingId: 'hb', patch: REF })
          : Promise.reject(
              new PayloadAccessError('Payload reference belongs to another tenant.', {}),
            ),
    } as never;
    const result = await createHostPatchHandler(policyPath).execute(context);
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('permission');
    const message = result.error?.message ?? '';
    expect(message).toContain('another tenant');
    expect(message).not.toContain('stored diffs expire');
    expect(message).not.toContain('`patchRef`');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('refuses a stored diff ref in `patch` whose content is not a diff', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore(
        { bindingId: 'hb', patch: REF },
        new Map([[REF, { state: 'applied' }]]),
        captured,
      ),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('validation');
    expect(result.error?.retryable).toBe(false);
    expect(result.error?.message ?? '').toContain(
      '`patch` names a stored payload whose content is not a diff',
    );
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('refuses a stored ref to another kind of payload in `patch`, naming its kind', async () => {
    const output = REF.replace(/patch\.json$/, 'output.json');
    const content = `gs://file-store/tenants/t_1/content/${'b'.repeat(64)}/output.json`;
    for (const ref of [output, content]) {
      for (const stored of [new Map([[ref, { patchRef: REF }]]), new Map<string, unknown>()]) {
        const captured: Captured = {};
        const fetched: string[] = [];
        const result = await createHostPatchHandler(policyPath).execute(
          contextWithStore({ bindingId: 'hb', patch: ref }, stored, captured, fetched),
        );
        expect(result.status).toBe('FAILED');
        expect(result.error?.classification).toBe('validation');
        expect(result.error?.retryable).toBe(false);
        const message = result.error?.message ?? '';
        expect(message).toContain('`patch` names a stored `output` payload, which is not a diff');
        expect(message).toContain('`patch` takes only diff text or a stored reference to a diff');
        expect(message).not.toContain('still stored');
        expect(message).not.toContain('Commission the change again');
        expect(fetched).toEqual([]);
      }
    }
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('refuses a missing stored ref written into `patch` as an expired diff', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore({ bindingId: 'hb', patch: REF }, new Map(), captured),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('validation');
    expect(result.error?.retryable).toBe(false);
    const message = result.error?.message ?? '';
    expect(message).toContain('stored diffs expire');
    expect(message).toContain('Commission the change again');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('refuses a ref to something that is not a diff', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore(
        { bindingId: 'hb', patchRef: REF },
        new Map([[REF, { state: 'applied' }]]),
        captured,
      ),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('not a diff');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('refuses a ref to text of another kind before git sees it', async () => {
    const output = REF.replace(/patch\.json$/, 'output.json');
    const diff = await diffFor(async (d) => {
      await writeFile(join(d, 'a.txt'), 'one\nNOT A PATCH KIND\nthree\n');
    });
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore({ bindingId: 'hb', patchRef: output }, new Map([[output, diff]]), captured),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('validation');
    expect(result.error?.message ?? '').toContain('not a diff');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('refuses a stored patch whose text does not open like a diff', async () => {
    const captured: Captured = {};
    const result = await createHostPatchHandler(policyPath).execute(
      contextWithStore(
        { bindingId: 'hb', patchRef: REF },
        new Map([[REF, 'the harness said it fixed the parser\n']]),
        captured,
      ),
    );
    expect(result.status).toBe('FAILED');
    expect(result.error?.message ?? '').toContain('`patchRef` names a payload that is not a diff');
    expect(result.error?.message ?? '').not.toContain('git');
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  it('refuses an inline ref and names the `$ref` a flow gives `patch`', async () => {
    const captured: Captured = {};
    const inline = `inline:${Buffer.from(JSON.stringify('diff --git a/x b/x\n')).toString('base64')}`;
    const result = await createHostPatchHandler(policyPath).execute(
      contextFor({ bindingId: 'hb', patchRef: inline }, captured),
    );
    expect(result.status).toBe('FAILED');
    const message = result.error?.message ?? '';
    expect(message).toContain('A stored reference only');
    expect(message).toContain(
      'A `$ref` given as `patchRef` resolves to the diff text, not to the reference',
    );
    expect(message).toContain(
      "A flow holding the run's result in a state variable gives `patch` a `$ref` to that result's `patchRef`",
    );
    expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
  });

  /**
   * The path the refusal names, run end to end: a flow holds a run's result in
   * a state variable, the orchestrator's ref resolver resolves the call, and
   * the resolved input reaches the handler. The diff is past the inline cap,
   * so only the stored copy commits whole.
   */
  describe("a flow holding the run's result in a state variable", () => {
    const OUTPUT_REF = 'gs://file-store/tenants/t_1/runs/r_1/steps/s_1/attempt/1/output.json';

    async function heldRun(): Promise<{
      body: string;
      state: RuntimeStateVariables;
      store: PayloadRetriever;
      stored: Map<string, unknown>;
    }> {
      const lines = Array.from(
        { length: 45_000 },
        (_, i) => `line ${String(i)} of a change larger than any inline copy of it`,
      );
      const body = `${lines.join('\n')}\n`;
      const work = await mkdtemp(join(tmpdir(), 'aflow-diffsrc-'));
      await git(root, 'worktree', 'add', '--detach', work, 'HEAD');
      await writeFile(join(work, 'large.txt'), body);
      await git(work, 'add', '-A');
      const { stdout: patch } = await run('git', ['-C', work, 'diff', '--cached'], {
        maxBuffer: 64 * 1024 * 1024,
      });
      await git(root, 'worktree', 'remove', '--force', work);
      expect(Buffer.byteLength(patch, 'utf8')).toBeGreaterThan(INLINE_DIFF_CAP_BYTES);
      // Shaped as host.harness.run reports it: the whole diff stored, a cut copy inline.
      const result = {
        baseSha: (await git(root, 'rev-parse', 'HEAD')).trim(),
        patchRef: REF,
        patch: utf8Prefix(patch, INLINE_DIFF_CAP_BYTES),
        patchTruncated: true,
        filesChanged: 1,
      };
      const stored = new Map<string, unknown>([
        [REF, patch],
        [OUTPUT_REF, result],
      ]);
      const store: PayloadRetriever = {
        retrieve: (ref) =>
          stored.has(ref)
            ? Promise.resolve(stored.get(ref))
            : Promise.reject(new Error(`Payload not found: ${ref}`)),
      };
      const state = { variables: { commission: { ref: { kind: 'ref', payloadRef: OUTPUT_REF } } } };
      return { body, state, store, stored };
    }

    it('commits the whole diff when `patch` is a `$ref` to the result’s `patchRef`', async () => {
      const { body, state, store, stored } = await heldRun();
      const call = {
        bindingId: 'hb',
        patch: { $ref: 'state.commission/patchRef' },
        commit: { branch: 'aflow/held', message: 'held' },
      };
      const resolved = (await resolveRefsRecursive(call, state, store)) as Record<string, unknown>;
      expect(resolved['patch']).toBe(stored.get(REF));

      const captured: Captured = {};
      const result = await createHostPatchHandler(policyPath).execute(
        contextWithStore(resolved, stored, captured),
      );
      expect(result.status).toBe('SUCCEEDED');
      expect(captured.output?.['state']).toBe('applied');
      const { stdout: committed } = await run('git', ['-C', root, 'show', 'aflow/held:large.txt'], {
        maxBuffer: 64 * 1024 * 1024,
      });
      expect(committed).toBe(body);
    }, 60_000);

    it('refuses `patch` as expired when its `$ref` leaves the stored reference', async () => {
      const { state, store, stored } = await heldRun();
      stored.delete(REF);
      const call = {
        bindingId: 'hb',
        patch: { $ref: 'state.commission/patchRef' },
        commit: { branch: 'aflow/expired', message: 'expired' },
      };
      const resolved = (await resolveRefsRecursive(call, state, store)) as Record<string, unknown>;
      expect(resolved['patch']).toBe(REF);

      const captured: Captured = {};
      const result = await createHostPatchHandler(policyPath).execute(
        contextWithStore(resolved, stored, captured),
      );
      expect(result.status).toBe('FAILED');
      expect(result.error?.classification).toBe('validation');
      const message = result.error?.message ?? '';
      expect(message).toContain('stored diffs expire');
      expect(message).toContain('Commission the change again');
      expect(message).not.toContain('No valid patches');
      expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
    }, 60_000);

    it('refuses `patchRef` as a `$ref`, which resolves to the diff text', async () => {
      const { state, store, stored } = await heldRun();
      const call = { bindingId: 'hb', patchRef: { $ref: 'state.commission/patchRef' } };
      const resolved = (await resolveRefsRecursive(call, state, store)) as Record<string, unknown>;
      expect(resolved['patchRef']).toBe(stored.get(REF));

      const captured: Captured = {};
      const result = await createHostPatchHandler(policyPath).execute(
        contextWithStore(resolved, stored, captured),
      );
      expect(result.status).toBe('FAILED');
      expect(result.error?.message ?? '').toContain(
        'A `$ref` given as `patchRef` resolves to the diff text',
      );
      expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
    }, 60_000);
  });

  it("refuses a ref to another tenant's payload as a permission, not a missing diff", async () => {
    const captured: Captured = {};
    const context = {
      ...(contextFor({ bindingId: 'hb', patchRef: REF }, captured) as object),
      readPayload: (ref: string) =>
        ref === 'inline:x'
          ? Promise.resolve({ bindingId: 'hb', patchRef: REF })
          : Promise.reject(
              new PayloadAccessError('Payload reference belongs to another tenant.', {}),
            ),
    } as never;
    const result = await createHostPatchHandler(policyPath).execute(context);
    expect(result.status).toBe('FAILED');
    expect(result.error?.classification).toBe('permission');
  });

  describe('a reference the store cannot address is a caller error, not a store fault', () => {
    /** The job's input at its own ref, and every other ref read through a real file store. */
    function contextOnStore(input: unknown, store: PayloadStore, captured: Captured): never {
      return {
        ...(contextFor(input, captured) as object),
        readPayload: (ref: string) =>
          ref === 'inline:x' ? Promise.resolve(input) : store.retrieve(ref as PayloadRef),
        payloadExists: (ref: string) => store.exists(ref as PayloadRef),
      } as never;
    }

    const foreign = REF.replace('gs://file-store/', 'gs://other-bucket/');
    const cases: readonly { field: 'patch' | 'patchRef'; ref: string }[] = [
      { field: 'patchRef', ref: foreign },
      { field: 'patch', ref: foreign },
      { field: 'patch', ref: 'gs://my-bucket/fix.patch' },
    ];

    for (const { field, ref } of cases) {
      it(`refuses ${ref} in \`${field}\` as non-retryable, without telling the caller to retry`, async () => {
        const store = createFilePayloadStore({ rootDir: join(base, 'payloads') });
        const captured: Captured = {};
        const result = await createHostPatchHandler(policyPath).execute(
          contextOnStore({ bindingId: 'hb', [field]: ref }, store, captured),
        );
        expect(result.status).toBe('FAILED');
        expect(result.error?.classification).toBe('validation');
        expect(result.error?.retryable).toBe(false);
        const message = result.error?.message ?? '';
        expect(message).toContain(`The store cannot address the reference \`${field}\` carries`);
        expect(message).not.toContain('names bucket');
        expect(message).not.toContain('Invalid GCS');
        expect(message).not.toContain('Retry');
        expect(message).not.toContain('stored diffs expire');
        expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
      });
    }

    it('keeps a failed read of a reference in its own bucket retryable', async () => {
      const store = createFilePayloadStore({ rootDir: join(base, 'payloads') });
      const patch = await diffFor(async (d) => {
        await writeFile(join(d, 'a.txt'), 'one\nIN BUCKET\nthree\n');
      });
      const ref = await store.store({
        tenantId: 't_1' as TenantId,
        runId: 'r_1' as SessionId,
        stepExecutionId: 's_1' as StepExecutionId,
        attempt: 1,
        kind: 'patch',
        data: patch,
      });
      const failing: PayloadStore = {
        ...store,
        retrieve: () => Promise.reject(new Error('connection reset by store')),
      };
      const captured: Captured = {};
      const result = await createHostPatchHandler(policyPath).execute(
        contextOnStore({ bindingId: 'hb', patchRef: ref }, failing, captured),
      );
      expect(result.status).toBe('FAILED');
      expect(result.error?.classification).toBe('provider');
      expect(result.error?.retryable).toBe(true);
      const message = result.error?.message ?? '';
      expect(message).toContain('Retry the call');
      expect(message).not.toContain('connection reset by store');
      expect(message).not.toContain('cannot address');
      expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
    });
  });

  describe('a read the store names as permanent is refused without a retry', () => {
    function contextOnStore(input: unknown, store: PayloadStore, captured: Captured): never {
      return {
        ...(contextFor(input, captured) as object),
        readPayload: (ref: string) =>
          ref === 'inline:x' ? Promise.resolve(input) : store.retrieve(ref as PayloadRef),
        payloadExists: (ref: string) => store.exists(ref as PayloadRef),
      } as never;
    }

    async function storedDiff(store: PayloadStore): Promise<PayloadRef> {
      const patch = await diffFor(async (d) => {
        await writeFile(join(d, 'a.txt'), 'one\nSTORED\nthree\n');
      });
      return await store.store({
        tenantId: 't_1' as TenantId,
        runId: 'r_1' as SessionId,
        stepExecutionId: 's_1' as StepExecutionId,
        attempt: 1,
        kind: 'patch',
        data: patch,
      });
    }

    for (const field of ['patch', 'patchRef'] as const) {
      it(`refuses a stored diff in \`${field}\` whose bytes do not decode as non-retryable`, async () => {
        const payloads = join(base, 'payloads');
        const store = createFilePayloadStore({ rootDir: payloads });
        const ref = await storedDiff(store);
        await writeFile(join(payloads, ref.slice('gs://file-store/'.length)), '"diff --git a');
        const captured: Captured = {};
        const result = await createHostPatchHandler(policyPath).execute(
          contextOnStore({ bindingId: 'hb', [field]: ref }, store, captured),
        );
        expect(result.status).toBe('FAILED');
        expect(result.error?.classification).toBe('validation');
        expect(result.error?.retryable).toBe(false);
        const message = result.error?.message ?? '';
        expect(message).toContain(`The store holds the diff \`${field}\` names but cannot read it`);
        expect(message).toContain('Its stored bytes do not decode as JSON.');
        expect(message).toContain('Commission the change again for a fresh `patchRef`.');
        expect(message).not.toContain('operator');
        expect(message).not.toContain('is not valid JSON');
        expect(message).not.toContain(payloads);
        expect(message).not.toContain('Retry');
        expect(message).not.toContain('stored diffs expire');
        expect((await git(root, 'status', '--porcelain')).trim()).toBe('');
      });
    }

    it('refuses a read the store was denied as non-retryable', async () => {
      const store = createFilePayloadStore({ rootDir: join(base, 'payloads') });
      const ref = await storedDiff(store);
      const denied: PayloadStore = {
        ...store,
        retrieve: (r) => Promise.reject(new PayloadPermissionError(r, new Error('EACCES'))),
      };
      const captured: Captured = {};
      const warnings: Record<string, unknown>[] = [];
      const context = {
        ...(contextOnStore({ bindingId: 'hb', patchRef: ref }, denied, captured) as object),
        log: {
          error: () => undefined,
          warn: (_message: string, data?: Record<string, unknown>) => warnings.push(data ?? {}),
          info: () => undefined,
        },
      } as never;
      const result = await createHostPatchHandler(policyPath).execute(context);
      expect(result.status).toBe('FAILED');
      expect(result.error?.classification).toBe('validation');
      expect(result.error?.retryable).toBe(false);
      const message = result.error?.message ?? '';
      expect(message).toContain('The store was refused read access to it.');
      expect(message).toContain(
        "until the executor's credential or file mode is granted read access to it.",
      );
      expect(message).toContain('Report it to the operator instead of retrying or commissioning');
      expect(message).not.toContain('Commission the change again');
      expect(message).not.toContain('EACCES');
      expect(message).not.toContain('Retry');
      expect(warnings).toContainEqual(
        expect.objectContaining({
          field: 'patchRef',
          errorName: 'PayloadPermissionError',
          error: expect.stringContaining('EACCES') as unknown,
        }),
      );
    });

    // Classification reads the error's type, so an untyped error is a store
    // fault whatever its words say.
    it('keeps an untyped failure retryable even when its message reads as permanent', async () => {
      const store = createFilePayloadStore({ rootDir: join(base, 'payloads') });
      const ref = await storedDiff(store);
      const failing: PayloadStore = {
        ...store,
        retrieve: () => Promise.reject(new Error('permission denied: invalid JSON')),
      };
      const captured: Captured = {};
      const result = await createHostPatchHandler(policyPath).execute(
        contextOnStore({ bindingId: 'hb', patch: ref }, failing, captured),
      );
      expect(result.status).toBe('FAILED');
      expect(result.error?.classification).toBe('provider');
      expect(result.error?.retryable).toBe(true);
      expect(result.error?.message ?? '').toContain('Retry the call');
    });
  });
});
