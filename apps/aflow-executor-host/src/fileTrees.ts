/**
 * Whole directory trees, cloned and discarded with one filesystem call each
 * where the platform allows it. An installation is tens of thousands of
 * files, and a call per file is what made a checkout slow to make and to
 * take away.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type TreeClone =
  { readonly cloned: true } | { readonly cloned: false; readonly reason: string };

/**
 * clonefile(2) through JavaScript for Automation, which every macOS ships:
 * Node has no binding for it, and `cp -c` clones file by file. One call
 * clones the whole tree copy-on-write. Prints 0, or the call's errno.
 * `CLONE_NOFOLLOW` (1) clones a link standing at the source as a link.
 */
const CLONEFILE_SCRIPT = [
  'function run(argv) {',
  "  ObjC.bindFunction('clonefile', ['int', ['char *', 'char *', 'unsigned int']]);",
  "  ObjC.bindFunction('__error', ['int *', []]);",
  "  return $.clonefile(argv[0], argv[1], 1) === 0 ? '0' : String($.__error()[0]);",
  '}',
].join('\n');

/** A tree clones in about a second. Past this the call is treated as failed. */
const CLONE_TIMEOUT_MS = 60_000;

function errnoName(errno: number): string {
  const entry = Object.entries(constants.errno).find(([, value]) => value === errno);
  return entry?.[0] ?? `errno ${errno}`;
}

/**
 * Clone the directory `source` to `destination`, which must not exist, as one
 * copy-on-write operation. The clone shares blocks with the source until
 * either is written, and shares nothing else: a change on one side never
 * reaches the other.
 *
 * Never throws. Every failure returns `cloned: false` with its reason, and the
 * caller copies another way. The failures are a platform other than macOS,
 * `osascript` missing, failing or timing out, and any error clonefile(2)
 * returns: `EXDEV` across volumes, `EEXIST` for a destination already
 * there, `ENOTSUP` on a filesystem without clones, and `EACCES` for an
 * entry the user cannot read. A call killed at its timeout may leave part of
 * a tree at `destination`, so the caller removes whatever a failure left.
 */
export async function cloneTree(source: string, destination: string): Promise<TreeClone> {
  if (process.platform !== 'darwin') {
    return { cloned: false, reason: `clonefile(2) is macOS only, and this is ${process.platform}` };
  }
  try {
    const { stdout } = await run(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', CLONEFILE_SCRIPT, source, destination],
      { timeout: CLONE_TIMEOUT_MS },
    );
    const printed = stdout.trim();
    if (printed === '0') return { cloned: true };
    if (/^\d+$/.test(printed)) {
      return { cloned: false, reason: `clonefile(2) failed: ${errnoName(Number(printed))}` };
    }
    return { cloned: false, reason: `osascript printed no result: ${printed}` };
  } catch (error) {
    return {
      cloned: false,
      reason: `osascript failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * The name a discarded tree takes beside where it stood. Its own prefix, so no
 * sweep reads it as a checkout or a git directory by its name.
 */
const DISCARDED_PREFIX = 'discarded-';

/**
 * Take the tree at `path` away. One rename to a name beside it frees the
 * path at once, and the tree under the new name is deleted in the background,
 * so the caller waits on one call rather than on every unlink.
 *
 * Renamed within its own directory, so the rename never crosses a volume, and
 * what a process exit interrupts stays in the scratch that held the tree, for
 * that scratch's own removal to take. Where the rename fails for any reason
 * but an absent path, the tree is deleted in place and waited on.
 */
export async function discardTree(path: string): Promise<void> {
  const discarded = join(dirname(path), `${DISCARDED_PREFIX}${randomUUID()}`);
  try {
    await rename(path, discarded);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return;
    await rm(path, { recursive: true, force: true }).catch(() => {});
    return;
  }
  void rm(discarded, { recursive: true, force: true }).catch(() => {});
}
