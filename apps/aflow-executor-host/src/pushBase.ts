/**
 * Where a push's base is on `origin`, read from a fetch made for the purpose.
 *
 * A publication pushes a commit by its sha, and the push carries every ancestor
 * `origin` lacks; what that is depends on where `origin`'s base branch is,
 * which is measured when the commit is made and measured again in the push's
 * own step, just before git is spawned.
 */
import { readFile } from 'node:fs/promises';

import {
  fetchFromRemote,
  git,
  gitPath,
  isPlainRefName,
  remoteFetchUrl,
  remoteNames,
  remoteLacksBranch,
  remotePushUrls,
  readRemoteDefaultBranch,
  resolveCommit,
  WorktreeError,
} from './worktree.js';

/** The remote a publication pushes to, and so the one its push base is read from. */
const PUSH_REMOTE = 'origin';

/** git's own test: a path, not `host:path`, when no colon comes before the first slash. */
function isLocalPath(url: string): boolean {
  const colon = url.indexOf(':');
  const slash = url.indexOf('/');
  return colon === -1 || (slash !== -1 && slash < colon);
}

/** A URL with the credentials before its host taken out, as git does before it records one. */
function withoutCredentials(url: string): string {
  const at = url.indexOf('@');
  if (at === -1 || isLocalPath(url)) return url;
  const host = url.slice(at + 1);
  const scheme = url.indexOf('://');
  if (scheme === -1) return host.includes(':') ? host : url;
  if (!/^[A-Za-z0-9+.-]*$/.test(url.slice(0, scheme))) return url;
  const pathStart = url.indexOf('/', scheme + 3);
  if (pathStart !== -1 && pathStart < at + 1) return url;
  return `${url.slice(0, scheme + 3)}${host}`;
}

/**
 * How FETCH_HEAD names the remote a branch was fetched from: the URL without
 * its credentials, then without trailing slashes, then without one `.git`.
 */
export function fetchHeadSource(url: string): string {
  const trimmed = withoutCredentials(url).replace(/\/+$/, '');
  return trimmed.length > 5 && trimmed.endsWith('.git') ? trimmed.slice(0, -4) : trimmed;
}

/** Where a push's range starts, given the commit the push sends. */
export type PushBaseOf = (head: string) => Promise<string>;

/**
 * Where a push's range starts, measured from `origin/<pushBase>` as it is now,
 * read from the fetch's own `FETCH_HEAD`. The remote-tracking ref moves only
 * where the remote's fetch refspec maps the branch to it, so under a narrowed
 * refspec it stays where it was and would leave out of the push range commits
 * the remote has since lost.
 *
 * Where `origin` has no `pushBase` branch at all and the folder has one, the
 * range starts where the pushed head meets what `origin` holds: its merge-base
 * with the base branch's upstream on `origin`, or with `origin`'s default
 * branch where it has none. The push sends the base branch's own commits that
 * `origin` lacks, so they fall inside the range.
 */
export async function resolvePushBase(root: string, pushBase: string): Promise<PushBaseOf> {
  const named = `${PUSH_REMOTE}/${pushBase}`;
  if (!(await remoteNames(root)).includes(PUSH_REMOTE) || !(await isPlainRefName(root, pushBase))) {
    throw new WorktreeError(
      `\`${named}\` is not a branch this folder can read, so what a push would ` +
        `add cannot be measured. A publication pushes to \`${PUSH_REMOTE}\` and measures against ` +
        `its \`${pushBase}\`; the folder needs that remote, and \`${pushBase}\` on it.`,
      'unknown_ref',
    );
  }
  try {
    await fetchFromRemote(root, PUSH_REMOTE, pushBase);
  } catch (error) {
    if (!(await localBranchWhereRemoteLacksIt(root, pushBase))) throw error;
    const held = await publishedBranchOf(root, pushBase);
    return async (head) => await mergeBase(root, head, held);
  }
  const sha = await fetchedBranch(root, PUSH_REMOTE, pushBase);
  return () => Promise.resolve(sha);
}

/**
 * Whether the folder has its own `pushBase` branch, asked only where `origin`
 * answered and has no such branch. A stacked branch stays local until its
 * first publication, and that publication cannot wait for a push only it
 * would make.
 */
async function localBranchWhereRemoteLacksIt(root: string, pushBase: string): Promise<boolean> {
  if (!(await remoteLacksBranch(root, PUSH_REMOTE, pushBase))) return false;
  return await resolveCommit(root, localRef(pushBase)).then(
    () => true,
    () => false,
  );
}

function localRef(branch: string): string {
  return branch.startsWith('refs/heads/') ? branch : `refs/heads/${branch}`;
}

/**
 * Where `origin` holds the history a local-only `pushBase` branch grew from,
 * fetched for the purpose: the branch's upstream on `origin`, or `origin`'s
 * default branch where it has none or `origin` has lost it.
 */
async function publishedBranchOf(root: string, pushBase: string): Promise<string> {
  const upstream = await upstreamOnRemote(root, pushBase);
  if (upstream !== undefined) {
    try {
      await fetchFromRemote(root, PUSH_REMOTE, upstream);
      return await fetchedBranch(root, PUSH_REMOTE, upstream);
    } catch (error) {
      if (!(await remoteLacksBranch(root, PUSH_REMOTE, upstream))) throw error;
    }
  }
  const head = await readRemoteDefaultBranch(root, PUSH_REMOTE);
  if (!('branch' in head)) {
    throw new WorktreeError(
      `\`${PUSH_REMOTE}\` has no \`${pushBase}\`, and ` +
        ('unreachable' in head
          ? `it could not be asked for its default branch: ${head.unreachable}.`
          : 'it names no default branch.') +
        ' What a push would add is measured from where the pushed commit meets ' +
        `\`${PUSH_REMOTE}\`'s history, so it cannot be measured. Nothing was made.`,
      'unknown_ref',
    );
  }
  await fetchFromRemote(root, PUSH_REMOTE, head.branch);
  return await fetchedBranch(root, PUSH_REMOTE, head.branch);
}

/** The branch on `origin` that `branch` tracks, where it tracks one other than itself. */
async function upstreamOnRemote(root: string, branch: string): Promise<string | undefined> {
  const listed = await git(root, [
    'for-each-ref',
    '--format=%(upstream:remotename)%00%(upstream:remoteref)',
    localRef(branch),
  ]).catch(() => '');
  const [remote, ref] = (listed.split('\n')[0] ?? '').split('\0');
  if (remote !== PUSH_REMOTE || ref?.startsWith('refs/heads/') !== true) {
    return undefined;
  }
  const name = ref.slice('refs/heads/'.length);
  if (name === branch.replace(/^refs\/heads\//, '') || !(await isPlainRefName(root, name))) {
    return undefined;
  }
  return name;
}

/** Where `head` meets `held`, refused where they share no history. */
async function mergeBase(root: string, head: string, held: string): Promise<string> {
  const found = (await git(root, ['merge-base', head, held]).catch(() => '')).trim();
  if (found === '') {
    throw new WorktreeError(
      `\`${head}\` shares no history with \`${held}\` on \`${PUSH_REMOTE}\`, so what a push ` +
        'of it would add cannot be measured. Nothing was pushed.',
      'unknown_ref',
    );
  }
  return await resolveCommit(root, found);
}

/**
 * The commit FETCH_HEAD records for `branch` fetched from `remote`, refused
 * unless its first line names both. Another fetch in the same folder rewrites
 * FETCH_HEAD, and a branch of the same name fetched from another remote is not
 * where this remote's is.
 */
export async function fetchedBranch(root: string, remote: string, branch: string): Promise<string> {
  const source = fetchHeadSource(await remoteFetchUrl(root, remote));
  const first = (await readFile(await gitPath(root, 'FETCH_HEAD'), 'utf8')).split('\n')[0] ?? '';
  const [sha, , description] = first.split('\t');
  const name = branch.replace(/^refs\/heads\//, '');
  if (sha === undefined || description !== `branch '${name}' of ${source}`) {
    throw new WorktreeError(
      `\`${remote}/${branch}\` was fetched, but FETCH_HEAD no longer names it — another fetch ` +
        'in the folder replaced it before it was read. Run this again.',
      'fetch_failed',
    );
  }
  return await resolveCommit(root, sha);
}

/**
 * Refuse a push to anywhere but where its base was measured. The base is
 * fetched from `origin`'s fetch URL, and the push goes to its push URLs —
 * a `pushurl`, a `pushInsteadOf` rewrite or a second `url` sends it to a
 * repository whose base nobody read.
 */
async function confirmPushUrl(root: string): Promise<void> {
  const urls = await Promise.all([
    remoteFetchUrl(root, PUSH_REMOTE),
    remotePushUrls(root, PUSH_REMOTE),
  ]).catch(() => undefined);
  if (urls === undefined) {
    throw new WorktreeError(
      `\`${PUSH_REMOTE}\` is not a remote this folder can read, so where a push to it goes ` +
        'cannot be checked. Nothing was pushed.',
      'unknown_ref',
    );
  }
  const [fetchUrl, pushUrls] = urls;
  if (pushUrls.length === 1 && pushUrls[0] === fetchUrl) return;
  const listed = pushUrls.map((url) => `\`${withoutCredentials(url)}\``).join(', ');
  throw new WorktreeError(
    `A push to \`${PUSH_REMOTE}\` goes to ${listed}, and its base was fetched from ` +
      `\`${withoutCredentials(fetchUrl)}\`, so what the push would add was measured against a ` +
      'repository it does not go to. Nothing was pushed. Make the folder push where it ' +
      `fetches — remove \`remote.${PUSH_REMOTE}.pushurl\`, a \`pushInsteadOf\` rewrite or a ` +
      `second \`remote.${PUSH_REMOTE}.url\` — and publish again.`,
    'push_target_differs',
  );
}

/**
 * Where a publication's push of `head` starts, read just before it is spawned:
 * refused unless it goes to `origin` and `origin` pushes where it fetches, and
 * then measured as `resolvePushBase` measured it for the commit. Everything
 * the push would add lies between that commit and `head`, and that is the
 * range its receipt has to be for.
 */
export async function measurePushBase(
  root: string,
  remote: string,
  pushBase: string,
  head: string,
): Promise<string> {
  if (remote !== PUSH_REMOTE) {
    throw new WorktreeError(
      `This push names \`${remote}\`, and what it would add is measured against ` +
        `\`${PUSH_REMOTE}/${pushBase}\`. Nothing was pushed. Push to \`${PUSH_REMOTE}\`.`,
      'push_target_differs',
    );
  }
  await confirmPushUrl(root);
  return await (
    await resolvePushBase(root, pushBase)
  )(head);
}
