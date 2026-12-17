/**
 * A checkout's installed dependencies.
 *
 * A run's checkout carries only what the repository tracks, so the folder's
 * installations are copied into it (`copyDependencies`), and the copy goes
 * with the checkout. Everything here is filesystem work: no git runs, so
 * nothing the repository configures can execute through it.
 */
import { constants, type Dirent } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  unlink,
} from 'node:fs/promises';
import { dirname, join, relative as relativePath, resolve as resolvePath, sep } from 'node:path';

import { cloneTree } from './fileTrees.js';
import type { Checkout } from './worktree.js';

/**
 * The directory a checkout inherits rather than fetches again.
 *
 * A checkout is created at a commit, so it carries what the repository tracks
 * and nothing else — and installed dependencies are, correctly, not tracked. A
 * harness asked to run the tests or the typecheck therefore reaches for the
 * package registry, which the boundary denies, and reports a network failure
 * for work the operator's own machine could already do. Copying the folder's
 * installation in is what makes the checkout runnable.
 *
 * By directory name, with no ecosystem named anywhere: which manifest put it
 * there, and whether it is one package or a workspace, is none of this lane's
 * business.
 */
const DEPENDENCY_DIR = 'node_modules';

/**
 * How far down the folder is searched. A workspace keeps one installation at
 * the root and one per package, which is this depth; going further would walk
 * trees whose size belongs to the operator rather than to this run, on every
 * run and every collection.
 */
const DEPENDENCY_SCAN_DEPTH = 3;

/**
 * Every `node_modules` within reach, as paths relative to `base`.
 *
 * A link counts. A folder whose installation lives elsewhere on disk still has
 * one, and asking only for a real directory left such a folder with nothing
 * carried into the checkout at all.
 *
 * Never descends into one: the inside of an installation is the largest tree on
 * the machine, and what this lane wants from it is its entries, not its depth.
 */
export async function dependencyDirs(base: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (relative: string, depth: number): Promise<void> => {
    if (depth > DEPENDENCY_SCAN_DEPTH) return;
    let entries: Dirent[];
    try {
      entries = await readdir(join(base, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = relative === '' ? entry.name : join(relative, entry.name);
      if (entry.name === DEPENDENCY_DIR) {
        if (entry.isDirectory() || entry.isSymbolicLink()) found.push(child);
        continue;
      }
      if (entry.name === '.git' || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      await walk(child, depth + 1);
    }
  };
  await walk('', 1);
  return found;
}

/**
 * The installations of the repository at `top` that a checkout of its folder at
 * `prefix` carries, as paths from the top level: the union of every one the
 * scan from the top level reaches and every one on the walk from the folder up
 * to the top level, the folder's own included. The scan stops at
 * `DEPENDENCY_SCAN_DEPTH`; the walk does not, so a folder three directories
 * down or more still has its own installation and each above it.
 */
export async function repositoryInstallations(top: string, prefix: string): Promise<string[]> {
  const installations = new Set(await dependencyDirs(top));
  const steps = prefix === '' ? [] : prefix.split(sep);
  for (let depth = steps.length; depth >= 0; depth -= 1) {
    const relative = join(...steps.slice(0, depth), DEPENDENCY_DIR);
    if (installations.has(relative)) continue;
    const info = await lstat(join(top, relative)).catch(() => undefined);
    if (info?.isDirectory() === true || info?.isSymbolicLink() === true) {
      installations.add(relative);
    }
  }
  return [...installations];
}

/**
 * How many filesystem calls one copy keeps in flight. An installation is tens
 * of thousands of small files, and one at a time leaves the disk idle between
 * them.
 */
const COPY_CONCURRENCY = 64;

interface CopyContext {
  /** The installation being copied, resolved: a link inside it lands in the copy. */
  readonly sourceReal: string;
  /** Where the installation's copy is made. */
  readonly destination: string;
  /**
   * The repository's top level, as named and resolved, so containment holds
   * on either spelling: a workspace link from a connected package may lead to
   * a sibling package, which the clone carries as much as the folder itself.
   */
  readonly roots: readonly string[];
  /** The clone's top level, where a path inside the repository lands. */
  readonly worktreePath: string;
  readonly limit: <T>(task: () => Promise<T>) => Promise<T>;
  /** Each entry that was not copied, with why, so a partial copy cannot pass. */
  readonly failures: CopyFailure[];
}

interface CopyFailure {
  readonly path: string;
  readonly cause: unknown;
}

/** How many failed entries the error names; the rest it counts. */
const NAMED_FAILURES = 10;

function copyFailureMessage(failures: readonly CopyFailure[]): string {
  const named = failures.slice(0, NAMED_FAILURES).map(({ path, cause }) => {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return `  ${path}: ${reason}`;
  });
  const rest = failures.length - named.length;
  const entries = failures.length === 1 ? 'entry' : 'entries';
  return [
    `Could not copy the folder's installed dependencies into the checkout: ${failures.length} ${entries} failed, so the copy is partial.`,
    ...named,
    ...(rest > 0 ? [`  and ${rest} more`] : []),
  ].join('\n');
}

function limiter(slots: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= slots) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

/** `path` relative to `base` when it lies inside it, `base` itself included. */
function inside(path: string, base: string): string | undefined {
  if (path === base) return '';
  return path.startsWith(base + sep) ? path.slice(base.length + 1) : undefined;
}

/**
 * Where a link copied from `from` to `to` should point.
 *
 * A link leading inside the installation or the repository is pointed at the
 * same place in the checkout, relative, so it resolves to the copy or to the
 * committed source — a workspace package manager's
 * `@scope/pkg -> ../../packages/pkg` among them. Kept as written, an absolute
 * one led into the folder the operator is editing, and a bundler refuses a link
 * that leaves the project. A link leading anywhere else is pointed there,
 * absolute, since a relative spelling would resolve from the checkout instead.
 *
 * Decided on the target as written first, then on its real path: a link may
 * name the repository through another spelling of it, such as `/var` for
 * `/private/var`.
 */
async function copiedLinkTarget(
  from: string,
  to: string,
  target: string,
  context: CopyContext,
): Promise<string> {
  const resolved = resolvePath(dirname(from), target);
  const inCheckout = (path: string): string | undefined => {
    const inInstallation = inside(path, context.sourceReal);
    if (inInstallation !== undefined) {
      return relativePath(dirname(to), join(context.destination, inInstallation));
    }
    for (const root of context.roots) {
      const inRepository = inside(path, root);
      if (inRepository !== undefined) {
        return relativePath(dirname(to), join(context.worktreePath, inRepository));
      }
    }
    return undefined;
  };
  const written = inCheckout(resolved);
  if (written !== undefined) return written;
  const real = await realpath(resolved).catch(() => undefined);
  return (real === undefined ? undefined : inCheckout(real)) ?? resolved;
}

/**
 * Copy one directory of an installation: each file cloned where the
 * filesystem can clone it (`COPYFILE_FICLONE` copies the bytes where it
 * cannot), and each link made again rather than followed.
 *
 * An entry that fails is recorded in `context.failures` and the rest go on, so
 * one error names every path a partial copy lacks.
 */
async function copyDirectory(
  source: string,
  destination: string,
  context: CopyContext,
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await context.limit(() => readdir(source, { withFileTypes: true }));
    await mkdir(destination, { recursive: true });
  } catch (cause) {
    context.failures.push({ path: source, cause });
    return;
  }
  await Promise.all(
    entries.map(async (entry) => {
      const from = join(source, entry.name);
      const to = join(destination, entry.name);
      if (entry.isDirectory()) {
        await copyDirectory(from, to, context);
      } else if (entry.isFile()) {
        await context
          .limit(() => copyFile(from, to, constants.COPYFILE_FICLONE))
          .catch((cause: unknown) => context.failures.push({ path: from, cause }));
      } else if (entry.isSymbolicLink()) {
        await context
          .limit(async () => {
            const target = await readlink(from);
            await symlink(await copiedLinkTarget(from, to, target, context), to);
          })
          .catch((cause: unknown) => context.failures.push({ path: from, cause }));
      }
    }),
  );
}

/**
 * Point each link in a cloned installation where `copyDirectory` would have
 * made it point. A clone keeps every link as written, and one written absolute
 * still leads into the folder, which the checkout must never reach.
 */
async function relinkDirectory(
  source: string,
  destination: string,
  context: CopyContext,
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await context.limit(() => readdir(destination, { withFileTypes: true }));
  } catch (cause) {
    context.failures.push({ path: destination, cause });
    return;
  }
  await Promise.all(
    entries.map(async (entry) => {
      const from = join(source, entry.name);
      const to = join(destination, entry.name);
      if (entry.isDirectory()) {
        await relinkDirectory(from, to, context);
      } else if (entry.isSymbolicLink()) {
        await context
          .limit(async () => {
            const target = await readlink(to);
            const copied = await copiedLinkTarget(from, to, target, context);
            if (copied === target) return;
            await unlink(to);
            await symlink(copied, to);
          })
          .catch((cause: unknown) => context.failures.push({ path: from, cause }));
      }
    }),
  );
}

/**
 * Give the checkout a copy of the folder's installed dependencies.
 *
 * A copy, never a link. Through a link, an install or a removal run in the
 * checkout reached the operator's own installation, and a bundler refused the
 * links that left the project. A copy shares nothing with the folder, so what a
 * run does to it — `npm ci` included — stays in the checkout.
 *
 * Each installation is first cloned whole with one copy-on-write call
 * (`cloneTree`), and its links are then pointed into the checkout. Where that
 * call fails for any reason, which `cloneTree` lists, whatever it left is
 * removed and the installation is copied entry by entry. There each file is
 * a copy-on-write clone where the filesystem supports one (APFS, Btrfs, XFS),
 * which costs its metadata rather than its bytes. Elsewhere it is a full copy:
 * every byte of each installation is written again into every checkout, in
 * time and in disk space.
 *
 * Every installation `repositoryInstallations` names is copied, at the same
 * place in the clone, whichever folder of the repository is connected and
 * however deep it lies: the folder's own and each on its way up to the top
 * level, since resolution walks up from the folder into the top level's
 * installation, where a workspace hoists most of what a package needs; and
 * every other the scan from the top level reaches, since a workspace link leads
 * into a sibling package, whose own installation holds what was not hoisted.
 *
 * Throws when any entry failed to copy, naming the paths and the cause: a
 * partial installation would otherwise surface later as module-resolution
 * failures that read as the run's own fault.
 */
export async function copyDependencies(top: string, checkout: Checkout): Promise<void> {
  const rootReal = await realpath(top).catch(() => top);
  const roots = rootReal === top ? [top] : [rootReal, top];
  const limit = limiter(COPY_CONCURRENCY);
  const failures: CopyFailure[] = [];
  const prefix = relativePath(checkout.path, checkout.workDir);
  for (const relative of await repositoryInstallations(top, prefix)) {
    const destination = join(checkout.path, relative);
    try {
      // Only where the checkout has the same place to put it, and has nothing
      // there already — a tracked directory of that name is the repository's.
      if (!(await lstat(dirname(destination))).isDirectory()) continue;
    } catch {
      continue;
    }
    try {
      await lstat(destination);
      continue;
    } catch {
      // Absent, which is the case this fills.
    }
    let sourceReal: string;
    try {
      // An installation kept elsewhere and linked in is copied from where it is.
      sourceReal = await realpath(join(top, relative));
    } catch {
      continue;
    }
    const context = {
      sourceReal,
      destination,
      roots,
      worktreePath: checkout.path,
      limit,
      failures,
    };
    if ((await cloneTree(sourceReal, destination)).cloned) {
      await relinkDirectory(sourceReal, destination, context);
      continue;
    }
    // Waited on rather than discarded: a tree renamed beside it would sit in
    // the checkout, where the run sees it, until its deletion ends.
    await rm(destination, { recursive: true, force: true });
    await copyDirectory(sourceReal, destination, context);
  }
  if (failures.length > 0) throw new Error(copyFailureMessage(failures));
}

/** Whether `path` is itself a directory, never one a link leads to. */
export async function isRealDirectory(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => undefined))?.isDirectory() === true;
}
