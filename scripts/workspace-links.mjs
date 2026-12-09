/**
 * The links a checkout's installation lacks for workspaces the commit adds.
 *
 * A check runs on a checkout with the folder's installed dependencies copied
 * in, and that installation was made from the lockfile the folder last
 * installed. A workspace the commit adds has no `node_modules/<name>` link in
 * it, so every import of the new package fails to resolve — a type-check
 * reports it as a missing module, and everything typed through it as `any`.
 * Yarn links a workspace with one symlink and fetches nothing, so the check
 * makes the same link itself rather than run an install its closed egress
 * would refuse.
 *
 * It writes only inside the checkout. An installation that resolves outside
 * it is the folder's own, and a link written there would change the folder, so
 * those workspaces are refused by name instead.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function exists(link) {
  try {
    lstatSync(link);
    return true;
  } catch {
    return false;
  }
}

/** The nearest directory on the way to `target` that exists. */
function nearestExisting(target) {
  let dir = target;
  while (!existsSync(dir)) dir = path.dirname(dir);
  return dir;
}

/**
 * Link every workspace in `workspaces` (`{ name, dir }`, `dir` relative to
 * `repoRoot`) that the installation has no entry for. Returns the names it
 * linked and the names it refused to link.
 */
export function linkMissingWorkspaces(repoRoot, workspaces) {
  const modules = path.join(repoRoot, 'node_modules');
  const linked = [];
  const refused = [];
  if (!existsSync(modules)) return { linked, refused };
  const root = realpathSync(repoRoot);

  for (const { name, dir } of workspaces) {
    const link = path.join(modules, ...name.split('/'));
    if (exists(link)) continue;
    if (!isInside(root, realpathSync(nearestExisting(path.dirname(link))))) {
      refused.push(name);
      continue;
    }
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(path.relative(path.dirname(link), path.join(repoRoot, dir)), link, 'dir');
    linked.push(name);
  }
  return { linked, refused };
}
