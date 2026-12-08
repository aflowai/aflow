/**
 * The boot sweep of checkouts no session owns. Sessions live in the host
 * executor's memory, so a restart forgets them while their clones stay on disk.
 */
import { lstat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { EPHEMERAL_PROFILE_SCRATCH_PREFIX } from '../browser/harnessBrowser.js';
import { PUBLICATION_SCRATCH_PREFIX } from '../branchCommit.js';
import { isRealDirectory } from '../checkoutDependencies.js';
import { CHECK_SCRATCH_PREFIX } from '../commitCheck.js';
import { isMarkedScratch } from '../executorScratch.js';
import { allSessions, discardScratch, HARNESS_SCRATCH_PREFIX } from '../harnessSessions.js';
import { checkoutOfGitDir, removeWorktree } from '../worktree.js';

/**
 * The directories under the temp root this executor adds checkouts in — a
 * harness run's scratch, a publication's and a check's. Nothing else named
 * `aflow-` there is known to be its own.
 */
const CHECKOUT_SCRATCH_PREFIXES = [
  HARNESS_SCRATCH_PREFIX,
  PUBLICATION_SCRATCH_PREFIX,
  CHECK_SCRATCH_PREFIX,
  EPHEMERAL_PROFILE_SCRATCH_PREFIX,
] as const;

export interface OrphanedCheckouts {
  /** Clones removed from the scratch directories below. */
  readonly checkouts: number;
  /** Scratch directories removed from the temp root. */
  readonly scratchDirs: number;
}

/**
 * Take away the checkouts no session owns.
 *
 * Sessions live in this executor's memory, so a restart forgets every one of
 * them while their scratch, and the clone in it, stays in the temp root with
 * nothing left that would ever expire it. Run at boot, before any job, when
 * every checkout this lane made is one of those.
 *
 * What is swept is marked scratch and nothing else: each directory under the
 * temp root named the way this executor names its scratch, owned by no session
 * and carrying the marker `makeScratch` leaves, whole. Whatever a run left in
 * it is the executor's, a clone killed before its checkout was detached
 * included, so what decides is the directory and never the shape of a checkout
 * in it. A directory without the marker is left, whatever it holds, and no
 * connected folder is read or written. Inside one, only a real directory is
 * treated as a checkout; a link is removed with the scratch and nothing it
 * leads to is walked.
 */
export async function removeOrphanedCheckouts(
  tempRoot: string = tmpdir(),
): Promise<OrphanedCheckouts> {
  const owned = new Set(allSessions().map((session) => basename(session.scratchDir)));
  const unowned = (name: string): boolean =>
    CHECKOUT_SCRATCH_PREFIXES.some((prefix) => name.startsWith(prefix)) && !owned.has(name);

  let checkouts = 0;
  let scratchDirs = 0;
  for (const name of await readdir(tempRoot).catch(() => [] as string[])) {
    if (!unowned(name)) continue;
    const scratchDir = join(tempRoot, name);
    if (!(await isRealDirectory(scratchDir)) || !(await isMarkedScratch(scratchDir))) continue;
    for (const checkout of await checkoutsIn(scratchDir)) {
      await removeWorktree(checkout);
      checkouts += 1;
    }
    await discardScratch({ scratchDir });
    scratchDirs += 1;
  }
  return { checkouts, scratchDirs };
}

/**
 * The checkouts in a scratch directory, made whole or in part: a directory
 * holding a `.git` of any kind, and one whose git directory alone was made.
 * Only a real directory counts, as the entry and as the checkout it names: the
 * sweep decides nothing by a scratch's shape, and a link standing in a
 * checkout's place would lead the removal into whatever the link points at.
 */
async function checkoutsIn(scratchDir: string): Promise<string[]> {
  const found = new Set<string>();
  for (const entry of await readdir(scratchDir).catch(() => [] as string[])) {
    const path = join(scratchDir, entry);
    if (!(await isRealDirectory(path))) continue;
    if ((await lstat(join(path, '.git')).catch(() => undefined)) !== undefined) {
      found.add(path);
      continue;
    }
    const checkout = checkoutOfGitDir(path);
    if (checkout === undefined) continue;
    const info = await lstat(checkout).catch(() => undefined);
    if (info === undefined || info.isDirectory()) found.add(checkout);
  }
  return [...found];
}
