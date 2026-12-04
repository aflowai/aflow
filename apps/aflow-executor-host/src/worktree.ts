/**
 * Worktree-per-run.
 *
 * A harness runs against a checkout of its own rather than the folder the
 * operator has open. That is what makes a run safe to start at any time: the
 * operator's uncommitted work is never staged, stashed, reverted or competed
 * for, and two runs over the same repository cannot collide. It also gives the
 * result a shape worth reviewing — a diff against the commit the run started
 * from, rather than a mutation already applied to the working copy.
 *
 * The checkout is a private clone of the folder, detached at the binding's
 * current HEAD or at the commit a caller named (Plan 315 F56). It borrows the
 * folder's objects and copies its refs, and shares neither its refs nor its
 * config. Its git directory sits beside the checkout where the sandbox cannot
 * write, so whatever git a run starts in it — `update-ref`, `branch -D`, a
 * hooks-path override, a push to `.` or to the folder — moves no ref at all,
 * the clone's or the folder's. Nothing is pushed; deciding what becomes of the
 * diff is a separate act, and the most a decision reaches from here is a branch
 * of its own or one commit appended to the branch the diff was made on, which
 * the executor's own git fetches from its clone into the folder
 * (`branchCommit.ts`).
 *
 * It carries only what the repository tracks, so the operator's installed
 * dependencies are linked into it: without them a harness asked to run the
 * tests reaches for a package registry the boundary denies
 * (`checkoutDependencies.ts`).
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  basename,
  dirname,
  join,
  relative as relativePath,
  resolve as resolvePath,
  sep,
} from 'node:path';
import { promisify } from 'node:util';

import {
  dependencyDirs,
  isRealDirectory,
  linkDependencies,
  repositoryInstallations,
  unlinkDependencies,
} from './checkoutDependencies.js';
import { appendAlternateStores } from './objectAlternates.js';

const run = promisify(execFile);

const GIT_TIMEOUT_MS = 30_000;
/**
 * The largest diff a run keeps and a patch applies. Past it the diff is a build
 * directory, which is a mistake rather than a change set. It stays well under
 * `APPLY_OUTPUT_CAP_BYTES`, which is sized against it.
 */
export const DIFF_CEILING_BYTES = 8 * 1024 * 1024;
/** How much of a diff a run's result carries inline, for reading. */
export const INLINE_DIFF_CAP_BYTES = 2 * 1024 * 1024;

/**
 * The longest start of `text` that fits in `maxBytes` of UTF-8. The cut lands
 * on a character boundary: a cut inside a multi-byte character decodes to
 * U+FFFD, which is neither a prefix of the text nor within the cap.
 */
export function utf8Prefix(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  // A continuation byte (10xxxxxx) at the cut means the character straddles it.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}
/**
 * Room for what an apply says about itself, which is a line per file and so
 * grows with the diff rather than being bounded by it. Node kills a child that
 * overruns its buffer, and killing `git apply` partway through leaves a tree
 * half-written — the one outcome this operation promises cannot happen. Sized
 * well past any diff the input cap admits, because the cost of slack here is
 * memory and the cost of shortfall is a corrupted working copy.
 */
export const APPLY_OUTPUT_CAP_BYTES = 16 * 1024 * 1024;

export class WorktreeError extends Error {
  constructor(
    message: string,
    readonly kind:
      | 'not_a_repository'
      | 'unborn_head'
      | 'git_failed'
      | 'branch_exists'
      | 'branch_checked_out'
      | 'no_identity'
      | 'unknown_ref'
      | 'stale_base'
      | 'push_target_differs'
      | 'fetch_failed'
      | 'unresolved_conflict'
      | 'binary_conflict'
      | 'checkout_replaced'
      | 'alternates_too_deep',
  ) {
    super(message);
    this.name = 'WorktreeError';
  }
}

/**
 * What git is allowed to be, when this lane runs it.
 *
 * These commands run OUTSIDE the sandbox — they have to, since they create the
 * checkout the sandbox is then compiled around. That makes them the one place
 * repository-controlled behaviour could execute with the executor's own
 * authority: making the checkout performs one, which runs `post-checkout` and
 * `filter.*.smudge`, and `git add` runs clean filters. Inheriting this
 * process's environment handed those the pairing credential and the Redis URL.
 *
 * So hooks are off, the global config is not read, and the environment is the
 * few variables git needs rather than everything this executor holds. The
 * repository is still the operator's own — this is about what it can reach if
 * it turns out not to be.
 *
 * The global config is the part that took a second look. `core.hooksPath` stops
 * hooks and `protocol.ext.allow` stops transport helpers, but neither touches
 * `filter.<name>.smudge`, `.clean` or `.process` — and those are programs git
 * runs too. A filter is *selected* by `.gitattributes`, which lives in the
 * working tree and which a harness may write, and *defined* in config. Making
 * a checkout and staging with `git add -A` both apply them, here, outside
 * the sandbox, with the operator's PATH.
 *
 * Naming filters to disable does not work: the set is whatever the operator has
 * configured. Removing where they are defined does. System config is already
 * off; global is pointed at nothing; what remains is the repository's own
 * config. A run's clone starts with one that defines none, in a git directory
 * kept beside the checkout rather than in it (`checkoutGitDir`), which the
 * sandbox reads and never writes. The checkout holds only a gitfile naming
 * that directory, and the coding agent can rewrite the gitfile, or put a
 * `.git` directory of its own with a `commondir` in its place — which moves
 * nothing but the agent's own git. So the executor's git never resolves a
 * checkout through what it holds: it names the directory itself (`Checkout`).
 */
const GIT_SAFETY_ARGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=',
  '-c',
  'protocol.ext.allow=never',
];

/**
 * Objects read as they are stored, never as `refs/replace/*` substitutes them.
 * A push sends the stored objects, so a replacement would have the scan, the
 * measure of the push range and the review read one commit while `origin`
 * receives another. In the environment rather than as `--no-replace-objects`
 * so it reaches the git a coding agent runs in its checkout too.
 */
export const NO_REPLACE_OBJECTS_ENV = { GIT_NO_REPLACE_OBJECTS: '1' } as const;

/**
 * Minimal, and deliberately without `REDIS_URL` or `PHOENIX_INSTANCE_SECRET`.
 * `PATH` and `HOME` are what git needs to find itself and its config; the rest
 * of this executor's environment is none of its business.
 */
function gitEnv(globalConfig: 'withheld' | 'read' = 'withheld'): Record<string, string> {
  const env: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0',
    ...NO_REPLACE_OBJECTS_ENV,
  };
  // Withheld for everything that checks out, stages or commits — which is
  // everything but the two identity strings read below.
  if (globalConfig === 'withheld') env['GIT_CONFIG_GLOBAL'] = '/dev/null';
  for (const name of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ'] as const) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (globalConfig === 'read') {
    const configured = process.env['GIT_CONFIG_GLOBAL'];
    if (configured !== undefined) env['GIT_CONFIG_GLOBAL'] = configured;
  }
  return env;
}

/** What `git --version` on the executor's own PATH says, or nothing when git is absent. */
export async function gitVersionText(timeoutMs: number): Promise<string | undefined> {
  try {
    const { stdout } = await run('git', ['--version'], { timeout: timeoutMs, env: gitEnv() });
    return stdout;
  } catch {
    return undefined;
  }
}

/**
 * A run's checkout as the executor's git reaches it: the working tree, and the
 * git directory this lane made for it, named outright. The `.git` in the
 * working tree is the coding agent's to rewrite, so it is never what resolves
 * the repository for a git run outside the sandbox.
 */
export interface Checkout {
  /** The clone's working tree, where every git this lane runs in it starts. */
  readonly path: string;
  readonly gitDir: string;
  /**
   * Where the connected folder is in the clone, and so where a run works: `path`
   * for a folder that is a repository's top level, the same subdirectory of it
   * for a folder inside one.
   */
  readonly workDir: string;
}

const CHECKOUT_GIT_DIR_PREFIX = 'git-';

/**
 * Where a checkout's git directory lives: beside it in the run's scratch, so
 * outside the root the sandbox grants writes to, in a directory the sandbox is
 * not granted (`makeAgentScratch`), and denied to it by name besides
 * (`SandboxWidening.gitDir`).
 */
export function checkoutGitDir(worktreePath: string): string {
  return join(dirname(worktreePath), `${CHECKOUT_GIT_DIR_PREFIX}${basename(worktreePath)}`);
}

/** The checkout whose git directory `path` would be, if it is named as one. */
export function checkoutOfGitDir(path: string): string | undefined {
  const name = basename(path);
  if (!name.startsWith(CHECKOUT_GIT_DIR_PREFIX)) return undefined;
  return join(dirname(path), name.slice(CHECKOUT_GIT_DIR_PREFIX.length));
}

/**
 * The checkout at `worktreePath`, with the git directory this lane made for it,
 * of a folder at `prefix` (`folderPrefix`) in its repository.
 */
export function checkoutAt(worktreePath: string, prefix = ''): Checkout {
  return {
    path: worktreePath,
    gitDir: checkoutGitDir(worktreePath),
    workDir: prefix === '' ? worktreePath : join(worktreePath, prefix),
  };
}

/**
 * Refuse a checkout that is no longer the directory `prepareWorktree` made.
 *
 * The executor's git names `--work-tree` outright, and git takes a link there
 * as readily as a directory: a checkout or folder replaced by a link to
 * `~/.ssh` would have staging read that directory into the diff and a merge
 * write into it, as the operator. So both must be real directories whose
 * resolved path is the one recorded, which `prepareWorktree` makes resolved —
 * a link in the place of either, or of any directory above them, fails it.
 */
async function assertCheckoutInPlace(checkout: Checkout): Promise<void> {
  for (const path of new Set([checkout.path, checkout.workDir])) {
    const resolved = (await isRealDirectory(path))
      ? await realpath(path).catch(() => undefined)
      : undefined;
    if (resolved !== path) {
      throw new WorktreeError(
        `The run's checkout at ${path} is no longer the directory made for it, so git was not run in it.`,
        'checkout_replaced',
      );
    }
  }
}

/** Where git runs: a folder by its path, a checkout by its own git directory. */
async function gitLocation(at: string | Checkout): Promise<string[]> {
  if (typeof at === 'string') return ['-C', at];
  await assertCheckoutInPlace(at);
  return ['-C', at.path, `--git-dir=${at.gitDir}`, `--work-tree=${at.path}`];
}

export async function git(
  cwd: string | Checkout,
  args: string[],
  maxBuffer = 1024 * 1024,
  env: Record<string, string> = {},
): Promise<string> {
  const { stdout } = await run('git', [...(await gitLocation(cwd)), ...GIT_SAFETY_ARGS, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer,
    env: { ...gitEnv(), ...env },
  });
  return stdout;
}

/**
 * Bytes cut into lines, each held to at most `maxLineBytes` while it is read:
 * the rest of a longer line is counted and dropped, never buffered. Each line
 * is handed over with its whole length in bytes, so a line longer than what
 * was handed over says so.
 */
export class LineCutter {
  private parts: Buffer[] = [];
  private held = 0;
  private bytes = 0;
  private pending = false;

  constructor(
    private readonly maxLineBytes: number,
    private readonly onLine: (line: string, bytes: number) => void,
  ) {}

  push(chunk: Buffer): void {
    let start = 0;
    while (start <= chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline === -1 ? chunk.length : newline;
      this.hold(chunk.subarray(start, end));
      if (newline === -1) return;
      this.emit();
      start = newline + 1;
    }
  }

  /** Hand over a last line that no newline ended. */
  end(): void {
    if (this.pending) this.emit();
  }

  private hold(segment: Buffer): void {
    if (segment.length === 0) return;
    this.pending = true;
    this.bytes += segment.length;
    const room = this.maxLineBytes - this.held;
    if (segment.length > room) {
      if (room > 0) this.parts.push(segment.subarray(0, room));
      this.held = this.maxLineBytes;
      return;
    }
    this.parts.push(segment);
    this.held += segment.length;
  }

  private emit(): void {
    let line = Buffer.concat(this.parts).toString('utf8');
    let bytes = this.bytes;
    if (bytes <= this.maxLineBytes && line.endsWith('\r')) {
      line = line.slice(0, -1);
      bytes -= 1;
    }
    this.parts = [];
    this.held = 0;
    this.bytes = 0;
    this.pending = false;
    this.onLine(line, bytes);
  }
}

/**
 * What git prints for `args`, handed over a line at a time and never held
 * whole: for output whose size belongs to the repository rather than to this
 * lane, such as every commit of a range. A line past `maxLineBytes` is handed
 * over cut to that length, with its whole length beside it. Past `maxBytes` or `timeoutMs` git is
 * killed and the read refused, so a caller never mistakes part of the output
 * for all of it.
 */
export async function forEachGitLine(
  cwd: string,
  args: readonly string[],
  limits: {
    readonly maxBytes: number;
    readonly maxLineBytes: number;
    readonly timeoutMs: number;
  },
  onLine: (line: string, bytes: number) => void,
): Promise<void> {
  const lines = new LineCutter(limits.maxLineBytes, onLine);
  await forEachGitChunk(cwd, args, limits, (chunk) => {
    lines.push(chunk);
  });
  lines.end();
}

/**
 * What git prints for `args`, handed over in the chunks it arrives in, with
 * `stdin` written to it first: for output that is not lines, such as
 * `cat-file --batch`. The same limits and refusals as `forEachGitLine`.
 */
export async function forEachGitChunk(
  cwd: string,
  args: readonly string[],
  limits: { readonly maxBytes: number; readonly timeoutMs: number },
  onChunk: (chunk: Buffer) => void,
  stdin?: string,
): Promise<void> {
  const child = spawn('git', ['-C', cwd, ...GIT_SAFETY_ARGS, ...args], {
    env: gitEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // git may exit before reading all of it; its exit status says why.
  child.stdin.on('error', () => undefined);
  child.stdin.end(stdin ?? '');
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length < 4096) stderr += chunk;
  });
  const exited = new Promise<number | null>((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('close', resolveExit);
  });
  // Awaited after the read; this only keeps a spawn failure from reading as unhandled meanwhile.
  exited.catch(() => undefined);

  let refusal: string | undefined;
  const timer = setTimeout(() => {
    refusal = `git did not finish within ${String(limits.timeoutMs / 1000)} seconds.`;
    child.kill('SIGKILL');
  }, limits.timeoutMs);
  let readBytes = 0;
  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      readBytes += chunk.length;
      if (readBytes > limits.maxBytes) {
        refusal = `git printed more than ${String(limits.maxBytes / (1024 * 1024))} MB.`;
        child.kill('SIGKILL');
        break;
      }
      onChunk(chunk);
    }
    const code = await exited;
    if (refusal !== undefined) throw new WorktreeError(refusal, 'git_failed');
    if (code !== 0) {
      throw new WorktreeError(stderr.split('\n')[0] || `git exited ${String(code)}`, 'git_failed');
    }
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

/** How many commits `<base>..<head>` holds. */
export async function countCommits(root: string, base: string, head: string): Promise<number> {
  return Number((await git(root, ['rev-list', '--count', `${base}..${head}`])).trim());
}

export interface PreparedWorktree extends Checkout {
  /** Commit the run started from, so the diff has a stated base. */
  readonly baseSha: string;
}

export async function isGitRepository(root: string): Promise<boolean> {
  try {
    return (await git(root, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Where a folder is in its repository, as a relative path with no trailing
 * slash: empty for the top level, `packages/app` for a package of a monorepo.
 */
export async function folderPrefix(root: string): Promise<string> {
  return (await git(root, ['rev-parse', '--show-prefix'])).trim().replace(/\/$/, '');
}

/**
 * How many levels of `info/alternates` below the folder's own store a clone of
 * it reads. Git reads alternates six levels down from the store it starts in
 * and ignores any deeper, and the clone's own alternates, naming the folder's
 * store, are the first of those six.
 */
const FOLDER_ALTERNATES_LEVELS = 5;

/**
 * What a run in a checkout of the folder at `root` reads outside that folder,
 * for the sandbox to grant read of (`SandboxWidening.borrowedReads`).
 *
 * Decided by where each lies, never by where the folder is in its repository.
 * The repository's object store, which the clone owns no object of and borrows
 * every one from (`clonePrivately`), and each store it borrows from in turn
 * (`appendAlternateStores`), resolved, whenever it lies outside the folder: for
 * a folder inside a repository, and for a top level whose store is elsewhere
 * too — a linked worktree, a submodule, a separate git directory, a clone made
 * with `--shared` or `--reference`. And each installation outside the folder
 * of the same set the clone's mirrored links lead into
 * (`repositoryInstallations`, `linkDependencies`), so those on the folder's way
 * up are readable however deep the folder lies. Read from the folder, never
 * from the checkout, which the run writes.
 */
export async function borrowedReads(root: string): Promise<string[]> {
  const rootReal = await realpath(root).catch(() => root);
  const outsideRoot = (path: string): boolean =>
    path !== rootReal && !path.startsWith(rootReal + sep);
  const reads: string[] = [];
  const objects = await gitPath(root, 'objects');
  const objectsReal = await realpath(objects).catch(() => objects);
  const stores = [objectsReal];
  const tooDeep = await appendAlternateStores(objectsReal, FOLDER_ALTERNATES_LEVELS, stores);
  if (tooDeep !== undefined) {
    throw new WorktreeError(
      `The object store of ${root} borrows through more levels of \`objects/info/alternates\` ` +
        "than git follows from a clone of it, so a run's checkout could not read every object " +
        `the folder has; the level a clone stops at is ${tooDeep}. Copy the borrowed objects ` +
        "into the folder's repository with `git repack -a -d`, remove its " +
        '`objects/info/alternates`, and run again.',
      'alternates_too_deep',
    );
  }
  reads.push(...stores.filter(outsideRoot));
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  for (const relative of await repositoryInstallations(top, await folderPrefix(root))) {
    const installation = join(top, relative);
    if (outsideRoot(installation)) reads.push(installation);
  }
  return reads;
}

export interface PrepareWorktreeOptions {
  /**
   * Whether the checkout carries the folder's installed dependencies. A harness
   * needs them to run anything; a checkout that exists only to hold a commit
   * needs none, and linking a workspace's installation costs more than the
   * commit does.
   */
  readonly dependencies?: 'linked' | 'none';
  /** The commit to detach at, already resolved. Absent means the folder's HEAD. */
  readonly at?: string;
}

/**
 * The commit a caller-named ref points at, or a refusal naming the ref.
 *
 * `^{commit}` peels an annotated tag to what it tags, and a ref that names a
 * tree or a blob is refused rather than checked out as something it is not.
 */
export async function resolveCommit(root: string, ref: string): Promise<string> {
  try {
    return (
      await git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])
    ).trim();
  } catch {
    throw new WorktreeError(
      `\`${ref}\` names no commit in ${root}. Name a branch, a tag or a commit the folder has.`,
      'unknown_ref',
    );
  }
}

// How the operator's git reaches a remote, and proves who it is there, outside their
// config: ssh agent and command, proxy (curl reads `http_proxy` only in lower case, so
// both spellings travel), CA bundle, a global config outside `~`, and credentials.
const TRANSPORT_ENV = [
  'SSH_AUTH_SOCK',
  'GIT_SSH_COMMAND',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'GIT_SSL_CAINFO',
  'XDG_CONFIG_HOME',
  'GH_TOKEN', // what the `gh` credential helper their config names answers with
  'GITHUB_TOKEN',
  'GIT_ASKPASS', // how git and ssh ask for a password or passphrase with no terminal
  'SSH_ASKPASS',
  'DISPLAY', // where a graphical askpass opens
] as const;

/**
 * The environment a fetch or a push reaches a remote with: the operator's transport.
 *
 * Their credential helper, `sshCommand` and `insteadOf` rewrites live in the
 * system and global config, and their keys in the ssh agent, so a fetch without
 * them fails on every private remote. Reading that config here does not reopen
 * what `gitEnv` closes: a fetch checks nothing out and stages nothing, so no
 * filter runs, and the hooks stay off through `GIT_SAFETY_ARGS`.
 */
export function transportEnv(): Record<string, string> {
  const env = gitEnv('read');
  delete env['GIT_CONFIG_NOSYSTEM'];
  for (const name of TRANSPORT_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Whether `ref` is a ref name git would store, rather than a refspec. */
export async function isPlainRefName(root: string, ref: string): Promise<boolean> {
  // A leading `+` forces and a `:` names a destination: either would turn the
  // fetch into a write to one of the operator's branches.
  if (ref.startsWith('+')) return false;
  try {
    await git(root, ['check-ref-format', '--allow-onelevel', ref]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bring a base of the form `<remote>/<ref>` up to date before it is read.
 *
 * A remote-tracking ref says where the remote was at the folder's last fetch,
 * which may be long ago; a commission asked to start from `origin/main` means
 * the remote's `main` as it is now. A prefix that names none of the folder's
 * remotes is left alone, so a local branch with a slash in its name is read as
 * it is.
 */
export async function fetchRemoteBase(root: string, base: string): Promise<void> {
  // Longest first: remote names may themselves contain a slash.
  const remote = (await remoteNames(root))
    .filter((name) => base.startsWith(`${name}/`) && base.length > name.length + 1)
    .sort((a, b) => b.length - a.length)[0];
  if (remote === undefined) return;
  const ref = base.slice(remote.length + 1);
  if (!(await isPlainRefName(root, ref))) return;
  await fetchFromRemote(root, remote, ref);
}

/** The folder's remotes by name, or none where git cannot list them. */
export async function remoteNames(root: string): Promise<string[]> {
  try {
    return (await git(root, ['remote']))
      .split('\n')
      .map((name) => name.trim())
      .filter((name) => name !== '');
  } catch {
    return [];
  }
}

/** `git fetch <remote> <ref>`, refused with git's own reason when it fails. */
export async function fetchFromRemote(
  root: string,
  remote: string,
  ref: string,
  otherwise = 'name a local branch, tag or commit',
  refspec = ref,
  options: readonly string[] = [],
): Promise<void> {
  const base = `${remote}/${ref}`;
  const reason = await fetchRef(root, remote, refspec, options);
  if (reason !== undefined) {
    throw new WorktreeError(
      `\`${base}\` names the remote \`${remote}\`, and \`${ref}\` could not be fetched from it: ` +
        `${reason}. The folder must reach \`${remote}\` the way the operator's own git does; ` +
        `otherwise ${otherwise}.`,
      'fetch_failed',
    );
  }
}

/** Where a fetch read by one call alone is stored, under a name no other call uses. */
export const FETCH_SCRATCH_PREFIX = 'refs/aflow/tmp/';

/** How long a scratch ref may stand before a later fetch deletes it as left behind. */
export const FETCH_SCRATCH_STALE_MS = 24 * 60 * 60 * 1000;

/** The most scratch refs one fetch deletes, so a folder with many leftovers slows no fetch much. */
export const FETCH_SCRATCH_SWEEP_LIMIT = 64;

/**
 * Write nothing but the call's own ref. Without `--refmap=` the fetch also moves
 * `refs/remotes/<remote>/<branch>` wherever the remote's refspec maps the branch,
 * and two fetches of one branch then race on that ref's lock. Tags, FETCH_HEAD
 * and pruning would each write a shared ref or file too.
 */
const SCRATCH_FETCH_OPTIONS = [
  '--refmap=',
  '--no-tags',
  '--no-prune',
  '--no-write-fetch-head',
  '--no-recurse-submodules',
] as const;

/**
 * A scratch ref's name carries the time it was made, zero-padded so that refs
 * sort oldest first. Git records no age for a ref that keeps no reflog.
 */
export function fetchScratchRef(now = Date.now()): string {
  return `${FETCH_SCRATCH_PREFIX}${String(now).padStart(15, '0')}-${randomUUID()}`;
}

/**
 * Delete scratch refs made before `now - FETCH_SCRATCH_STALE_MS`, oldest first
 * and at most `FETCH_SCRATCH_SWEEP_LIMIT` of them, best effort. A name without a
 * time was made by no current call, so it is deleted too. A day is far longer
 * than any fetch still reading its ref.
 */
export async function sweepFetchScratchRefs(root: string, now = Date.now()): Promise<void> {
  let names: string[];
  try {
    names = (
      await git(root, [
        'for-each-ref',
        '--sort=refname',
        `--count=${String(FETCH_SCRATCH_SWEEP_LIMIT)}`,
        '--format=%(refname)',
        FETCH_SCRATCH_PREFIX,
      ])
    )
      .split('\n')
      .filter((name) => name !== '');
  } catch {
    return;
  }
  const stale = names.filter((name) => {
    const made = /^(\d+)-/.exec(name.slice(FETCH_SCRATCH_PREFIX.length));
    return made === null || Number(made[1]) < now - FETCH_SCRATCH_STALE_MS;
  });
  // One ref at a time: a batch fails whole where a concurrent sweep has
  // already deleted one of its refs.
  for (const name of stale) {
    await git(root, ['update-ref', '-d', name]).catch(() => undefined);
  }
}

/**
 * The commit `branch` names on `remote` now, fetched into a ref of this call's
 * own and read from it. The fetch writes no ref and no file another fetch in
 * the folder writes, so concurrent calls do not race, even for one branch. The
 * ref is deleted once read, best effort, and a later call sweeps a leftover.
 */
export async function fetchBranchCommit(
  root: string,
  remote: string,
  branch: string,
  otherwise?: string,
): Promise<string> {
  await sweepFetchScratchRefs(root);
  const scratch = fetchScratchRef();
  const source = `refs/heads/${branch.replace(/^refs\/heads\//, '')}`;
  try {
    await fetchFromRemote(
      root,
      remote,
      branch,
      otherwise,
      `${source}:${scratch}`,
      SCRATCH_FETCH_OPTIONS,
    );
    return await resolveCommit(root, scratch);
  } finally {
    await git(root, ['update-ref', '-d', scratch]).catch(() => undefined);
  }
}

/**
 * `git fetch <remote> <refspec>` with the operator's transport: nothing when it
 * fetched, git's first line of complaint when it did not.
 */
async function fetchRef(
  root: string,
  remote: string,
  refspec: string,
  options: readonly string[] = [],
): Promise<string | undefined> {
  try {
    await run(
      'git',
      ['-C', root, ...GIT_SAFETY_ARGS, 'fetch', ...options, '--end-of-options', remote, refspec],
      {
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        env: transportEnv(),
      },
    );
    return undefined;
  } catch (error) {
    return remoteFailure(error, 'git fetch failed');
  }
}

/** Git's first line of complaint about reaching a remote, or why it gave none. */
function remoteFailure(error: unknown, otherwise: string): string {
  const stderr =
    typeof error === 'object' && error !== null && 'stderr' in error ? String(error.stderr) : '';
  return (
    stderr
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ??
    (error instanceof Error && 'killed' in error && error.killed === true
      ? `no answer within ${String(GIT_TIMEOUT_MS / 1000)} seconds`
      : otherwise)
  );
}

/** Where a commission's base is looked for when the folder does not know it. */
const BASE_REMOTE = 'origin';

/** A base shaped like a commit id, full or abbreviated, rather than a ref name. */
const COMMIT_ID = /^[0-9a-f]{4,64}$/i;

/**
 * The commit a commission's `base` names, fetched for where the folder cannot
 * name it yet.
 *
 * A `<remote>/<ref>` base is fetched first, as `fetchRemoteBase` does. Any other
 * base is resolved in the folder, and only a commit id the folder does not have
 * — typically the sha of a pull request merged since it last fetched — reaches
 * the network: it is looked for again after fetching `origin`'s default branch,
 * which is where a merged commit lands. A branch or tag name the folder does not
 * know is refused without asking the remote, since fetching the default branch
 * cannot bring it. The fetch runs here, in the host lane with the operator's
 * transport, because the harness's confined git cannot reach the remote at all.
 * It moves `origin`'s remote-tracking branch as the operator's own fetch would,
 * which keeps the fetched commit referenced while the run starts from it.
 */
export async function resolveBase(root: string, base: string): Promise<string> {
  await fetchRemoteBase(root, base);
  const known = await commitNamed(root, base);
  if (known !== undefined) return known;
  if (!COMMIT_ID.test(base)) return resolveCommit(root, base);

  const unknown = `\`${base}\` names no commit in ${root}`;
  if (!(await remoteNames(root)).includes(BASE_REMOTE)) {
    throw new WorktreeError(
      `${unknown}, and the folder has no \`${BASE_REMOTE}\` remote to fetch its default ` +
        'branch from and look again. Name a branch, a tag or a commit the folder has.',
      'unknown_ref',
    );
  }
  const branch = await remoteDefaultBranch(root, BASE_REMOTE, unknown);
  const reason = await fetchRef(root, BASE_REMOTE, branch);
  if (reason !== undefined) {
    throw new WorktreeError(
      `${unknown}, so \`${branch}\` was fetched from \`${BASE_REMOTE}\` to look for it, ` +
        `and the fetch failed: ${reason}. The folder must reach \`${BASE_REMOTE}\` the way the ` +
        "operator's own git does; otherwise name a branch, a tag or a commit the folder has.",
      'fetch_failed',
    );
  }
  const found = await commitNamed(root, base);
  if (found !== undefined) return found;
  throw new WorktreeError(
    `${unknown}, nor after fetching \`${branch}\` from \`${BASE_REMOTE}\`. ` +
      `Name a branch, a tag or a commit the folder or \`${BASE_REMOTE}/${branch}\` has.`,
    'unknown_ref',
  );
}

/** What `remote` says its default branch is: the branch, why it could not be asked, or nothing. */
export type RemoteDefaultBranch =
  { readonly branch: string } | { readonly unreachable: string } | { readonly unnamed: true };

/** The branch `remote`'s HEAD names, refused under `unknown` where the remote cannot say. */
async function remoteDefaultBranch(root: string, remote: string, unknown: string): Promise<string> {
  const head = await readRemoteDefaultBranch(root, remote);
  if ('branch' in head) return head.branch;
  if ('unreachable' in head) {
    throw new WorktreeError(
      `${unknown}, and \`${remote}\` could not be asked for its default branch to look for it ` +
        `there: ${head.unreachable}. The folder must reach ` +
        `\`${remote}\` the way the operator's own git does; otherwise name a branch, a tag or ` +
        'a commit the folder has.',
      'fetch_failed',
    );
  }
  throw new WorktreeError(
    `${unknown}, and \`${remote}\` names no default branch to look for it on. ` +
      'Name a branch, a tag or a commit the folder has.',
    'unknown_ref',
  );
}

/**
 * The branch `remote`'s HEAD names: from the folder's `refs/remotes/<remote>/HEAD`
 * where a clone recorded it, otherwise asked of the remote with
 * `git ls-remote --symref` through the operator's own transport.
 */
export async function readRemoteDefaultBranch(
  root: string,
  remote: string,
): Promise<RemoteDefaultBranch> {
  const tracked = `refs/remotes/${remote}/`;
  const recorded = (
    await git(root, ['symbolic-ref', '--quiet', `${tracked}HEAD`]).catch(() => '')
  ).trim();
  let branch = recorded.startsWith(tracked) ? recorded.slice(tracked.length) : '';
  if (branch === '') {
    let listed: string;
    try {
      ({ stdout: listed } = await run(
        'git',
        [
          '-C',
          root,
          ...GIT_SAFETY_ARGS,
          'ls-remote',
          '--symref',
          '--end-of-options',
          remote,
          'HEAD',
        ],
        { timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024, env: transportEnv() },
      ));
    } catch (error) {
      return { unreachable: remoteFailure(error, 'git ls-remote failed') };
    }
    branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(listed)?.[1] ?? '';
  }
  if (branch === '' || !(await isPlainRefName(root, branch))) return { unnamed: true };
  return { branch };
}

/** The commit `ref` names in the folder, or nothing where it names none. */
async function commitNamed(root: string, ref: string): Promise<string | undefined> {
  try {
    return await resolveCommit(root, ref);
  } catch (error) {
    if (error instanceof WorktreeError && error.kind === 'unknown_ref') return undefined;
    throw error;
  }
}

/**
 * The URL a fetch from `remote` reaches, as the operator's own git resolves it:
 * their `insteadOf` rewrites live in the config `transportEnv` reads.
 */
export async function remoteFetchUrl(root: string, remote: string): Promise<string> {
  const { stdout } = await run(
    'git',
    ['-C', root, ...GIT_SAFETY_ARGS, 'remote', 'get-url', remote],
    { timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024, env: transportEnv() },
  );
  return stdout.trim();
}

/**
 * Every URL a push to `remote` reaches, as the operator's own git resolves it:
 * `pushurl` where one is set, each `url` otherwise, after their
 * `pushInsteadOf` rewrites. A push goes to all of them.
 */
export async function remotePushUrls(root: string, remote: string): Promise<string[]> {
  const { stdout } = await run(
    'git',
    ['-C', root, ...GIT_SAFETY_ARGS, 'remote', 'get-url', '--push', '--all', remote],
    { timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024, env: transportEnv() },
  );
  return stdout
    .split('\n')
    .map((url) => url.trim())
    .filter((url) => url !== '');
}

/** Whether `ancestor` is `descendant` or a commit under it. */
export async function isAncestor(
  root: string | Checkout,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  try {
    await git(root, ['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch (error) {
    // 1 is git's "no"; any other status is git failing to answer.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
      return false;
    }
    throw error;
  }
}

/** Where git keeps `name` for the repository at `root`, such as FETCH_HEAD. */
export async function gitPath(root: string, name: string): Promise<string> {
  return resolvePath(root, (await git(root, ['rev-parse', '--git-path', name])).trim());
}

export async function prepareWorktree(
  root: string,
  scratchDir: string,
  runKey: string,
  options: PrepareWorktreeOptions = {},
): Promise<PreparedWorktree> {
  if (!(await isGitRepository(root))) {
    throw new WorktreeError(
      `${root} is not a git repository, so a coding run has nothing to branch from.`,
      'not_a_repository',
    );
  }

  let baseSha: string;
  if (options.at !== undefined) {
    baseSha = options.at;
  } else {
    try {
      baseSha = (await git(root, ['rev-parse', 'HEAD'])).trim();
    } catch {
      throw new WorktreeError(
        `${root} has no commits yet. Make an initial commit before running a coding harness.`,
        'unborn_head',
      );
    }
  }

  // Recorded resolved, which is what every git in it checks it against
  // (`assertCheckoutInPlace`).
  await mkdir(scratchDir, { recursive: true });
  let checkout = checkoutAt(join(await realpath(scratchDir), runKey));
  let top: string;
  try {
    top = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
    checkout = checkoutAt(checkout.path, await folderPrefix(root));
    await clonePrivately(top, checkout, baseSha);
  } catch (error) {
    await rm(checkout.path, { recursive: true, force: true }).catch(() => {});
    await rm(checkout.gitDir, { recursive: true, force: true }).catch(() => {});
    throw new WorktreeError(
      `Could not create a checkout for this run: ${error instanceof Error ? error.message : String(error)}`,
      'git_failed',
    );
  }
  if ((options.dependencies ?? 'linked') === 'linked') {
    await linkDependencies(top, checkout);
  }
  return { ...checkout, baseSha };
}

/**
 * A clone at `path` of the repository whose top level is `top`, detached at
 * `baseSha`, whose refs are its own.
 *
 * Cloned from the top level because `git clone` takes nothing else, while a
 * connected folder may be any directory of a working tree; a run then works in
 * the folder's place in the clone (`workDir`).
 *
 * `--mirror` copies every ref as the folder names it, so `main`, `origin/main`
 * and a tag read in the clone as they read in the folder when it was made — a
 * review's range and a check's base resolve to the same commits. `--shared`
 * borrows the folder's objects through `objects/info/alternates` rather than
 * copying them, so the clone costs its refs and its files; borrowing objects is
 * reading, and nothing written in the clone reaches the folder's store. The
 * mirror's remote is removed so no `git push` or `git fetch` in the clone names
 * the folder by default.
 *
 * Mirrored as a bare repository into the checkout's git directory, beside the
 * checkout rather than in it, and then given a working tree whose `.git` is a
 * gitfile naming that directory — what `clone --separate-git-dir` makes, which
 * git refuses alongside `--mirror` since a mirror is bare. `--force` checks out
 * over the index the bare clone never had.
 */
async function clonePrivately(top: string, checkout: Checkout, baseSha: string): Promise<void> {
  await git(top, ['clone', '--quiet', '--mirror', '--shared', '--', top, checkout.gitDir]);
  await git(checkout.gitDir, ['config', 'core.bare', 'false']);
  await git(checkout.gitDir, ['config', '--remove-section', 'remote.origin']);
  await mkdir(checkout.path, { recursive: true });
  await writeFile(join(checkout.path, '.git'), `gitdir: ${checkout.gitDir}\n`, 'utf8');
  // At the top alone: the folder's place in the clone exists only once checked out.
  await git(checkoutAt(checkout.path), ['checkout', '--quiet', '--force', '--detach', baseSha]);
  // A folder that tracks nothing at this commit is not in what was checked out.
  await mkdir(checkout.workDir, { recursive: true });
}

/**
 * A copy of `checkout` at its current commit, at `<scratchDir>/<runKey>`, for
 * a run's preview to execute in (Plan 320 F49).
 *
 * Cloned from the checkout's own git directory, which the sandbox is denied,
 * at the commit that directory's HEAD names — so it holds what the executor
 * checked out and merged, and nothing the working tree holds uncommitted:
 * nothing the agent writes in the checkout, before the copy or after it,
 * reaches it. The folder's installations (`root`'s) are linked in as a run's
 * are. It borrows the checkout's objects, so it is removed before the checkout.
 */
export async function snapshotCheckout(
  root: string,
  checkout: Checkout,
  scratchDir: string,
  runKey: string,
): Promise<PreparedWorktree> {
  const prefix = relativePath(checkout.path, checkout.workDir);
  const snapshot = checkoutAt(join(await realpath(scratchDir), runKey), prefix);
  // A session's scratch outlives a run; one left by a run that died goes first.
  await removeWorktree(snapshot.path);
  let sha: string;
  let top: string;
  try {
    sha = (await git(checkout, ['rev-parse', 'HEAD'])).trim();
    top = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
    await clonePrivately(checkout.gitDir, snapshot, sha);
  } catch (error) {
    await removeWorktree(snapshot.path);
    throw new WorktreeError(
      `Could not copy the run's checkout for its preview: ${error instanceof Error ? error.message : String(error)}`,
      'git_failed',
    );
  }
  await linkDependencies(top, snapshot);
  return { ...snapshot, baseSha: sha };
}

export interface WorktreeChanges {
  /**
   * The whole unified diff against `baseSha`, never a prefix. Empty when the
   * harness changed nothing, or when the diff is over `DIFF_CEILING_BYTES`.
   */
  readonly patch: string;
  readonly filesChanged: number;
  /** True when files changed but the diff is over the ceiling and was not read. */
  readonly overCeiling: boolean;
}

/**
 * The directory in a run's checkout that holds the run's own files — the result
 * a task asks for, and whatever else the agent keeps beside its work. It is
 * never part of the change.
 */
export const RUN_SCRATCH_DIR = '.aflow';

/**
 * Collect what the harness did. Untracked files are staged first — a harness
 * that adds a file has changed the tree, and a diff that silently omitted new
 * files would be the most misleading possible answer.
 */
export async function collectChanges(checkout: Checkout): Promise<WorktreeChanges> {
  // Only the connected folder's part of the clone is the run's work, and git
  // runs at the clone's top, so every path below is anchored there.
  const within = relativePath(checkout.path, checkout.workDir).split(sep).join('/');
  const anchor = within === '' ? '' : `${within}/`;
  const scope = within === '' ? '.' : `:(top,literal)${within}`;
  // The mirrored installations are this lane's own doing, not the harness's
  // work, and git sees a directory of untracked symlinks that `add -A` would
  // stage. They cannot be removed instead: a session keeps its checkout across
  // turns, and the next turn would find nothing installed. They are handed to
  // git as an ignore list for this one command rather than as exclude
  // pathspecs: a repository that already ignores `node_modules` makes a
  // pathspec naming it an error, while an ignore rule for an ignored path is
  // simply redundant.
  const mirrors = await dependencyDirs(checkout.workDir);
  const excludes = join(tmpdir(), `aflow-collect-${String(process.pid)}-${randomUUID()}`);
  await writeFile(
    excludes,
    [...mirrors, `${RUN_SCRATCH_DIR}/`].map((relative) => `/${anchor}${relative}\n`).join(''),
    'utf8',
  );
  try {
    await git(checkout, ['-c', `core.excludesFile=${excludes}`, 'add', '-A', '--', scope]);
  } catch (error) {
    throw new WorktreeError(
      `Could not read what the harness changed: ${error instanceof Error ? error.message.split('\n')[0] : 'git failed'}`,
      'git_failed',
    );
  } finally {
    await rm(excludes, { force: true });
  }
  // The ignore rule keeps an untracked scratch file out of the index, but a
  // repository that tracks something under the directory still has its edits
  // staged, so the diff leaves the directory out by pathspec as well.
  const pathspec = ['--', scope, `:(exclude,top,literal)${anchor}${RUN_SCRATCH_DIR}`];
  const nameOnly = await git(checkout, ['diff', '--cached', '--name-only', ...pathspec]);
  const filesChanged = nameOnly.split('\n').filter((line) => line.length > 0).length;
  if (filesChanged === 0) {
    return { patch: '', filesChanged: 0, overCeiling: false };
  }

  try {
    // `--no-textconv` and `--no-ext-diff`: a harness can write `.gitattributes`,
    // and both a textconv driver and an external diff command are programs the
    // operator's own git config names and git runs here — outside the sandbox
    // the harness was confined to. The diff is wanted verbatim in any case.
    const patch = await git(
      checkout,
      ['diff', '--cached', '--no-textconv', '--no-ext-diff', ...pathspec],
      DIFF_CEILING_BYTES,
    );
    return { patch, filesChanged, overCeiling: false };
  } catch (error) {
    // The file list still stands, so an oversized diff is reported as what
    // changed without the body rather than as a failure to read.
    if ((error as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return { patch: '', filesChanged, overCeiling: true };
    }
    throw new WorktreeError(
      `Could not read what the harness changed: ${error instanceof Error ? error.message.split('\n')[0] : 'git failed'}`,
      'git_failed',
    );
  }
}

/**
 * Remove the run's clone. Nothing of it is registered in the folder, so the
 * checkout and its git directory are the whole of it. Failure here is never
 * allowed to fail the run — the work is already collected, and a leftover
 * directory is a housekeeping problem rather than a reason to discard a result.
 *
 * Each of the two is removed only as a real directory: a link standing in
 * either place is not this lane's checkout, and is left for whoever discards
 * the scratch around it, which takes the link and nothing it leads to.
 */
export async function removeWorktree(worktreePath: string): Promise<void> {
  if (await isRealDirectory(worktreePath)) {
    await unlinkDependencies(worktreePath);
    await rm(worktreePath, { recursive: true, force: true }).catch(() => {});
  }
  const gitDir = checkoutGitDir(worktreePath);
  if (await isRealDirectory(gitDir)) {
    await rm(gitDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Whether the diff still fits the repository it came from.
 *
 * A run's result is a patch against the commit it started from, and by the time
 * anyone looks at it the operator may have committed, pulled or edited the same
 * lines. Saying so is the difference between a diff that can be taken and one
 * that needs a decision, and the answer has to come from git rather than from
 * comparing shas — a moved HEAD that touched other files still applies.
 *
 * With `against`, the diff is judged against that commit's tree rather than the
 * folder's working tree, through an index of its own, so the folder's index and
 * files are never a party to it.
 */
export type ApplyCheck =
  | { readonly state: 'clean' }
  | { readonly state: 'conflict'; readonly detail: string }
  | { readonly state: 'empty' };

export async function checkApplies(
  root: string | Checkout,
  patch: string,
  against?: string,
): Promise<ApplyCheck> {
  if (patch === '') return { state: 'empty' };

  const scratch = await mkdtemp(join(tmpdir(), 'aflow-apply-'));
  const patchPath = join(scratch, 'run.patch');
  try {
    await writeFile(patchPath, patch, 'utf8');
    if (against === undefined) {
      await git(root, ['apply', '--check', patchPath]);
    } else {
      const index = { GIT_INDEX_FILE: join(scratch, 'index') };
      await git(root, ['read-tree', against], undefined, index);
      await git(root, ['apply', '--cached', '--check', patchPath], undefined, index);
    }
    return { state: 'clean' };
  } catch (error) {
    // git names the file and hunk it could not place, which is the whole of
    // what makes a conflict resolvable.
    const message = error instanceof Error ? error.message : String(error);
    const detail =
      message
        .split('\n')
        .filter((line) => line.startsWith('error:'))
        .join('; ') ||
      (against === undefined
        ? 'The patch does not apply to the repository as it stands.'
        : `The patch does not apply to ${against}.`);
    return { state: 'conflict', detail };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The commit the binding is on now, for a caller reporting how far it moved. */
export async function currentHead(root: string): Promise<string | undefined> {
  try {
    return (await git(root, ['rev-parse', 'HEAD'])).trim();
  } catch {
    return undefined;
  }
}

/**
 * Every path a diff will touch, taken from git rather than parsed by hand.
 *
 * Two sources, because neither is complete alone. `--numstat -z` lists what a
 * patch writes, NUL-separated so a filename containing a tab or a newline
 * survives; but for a rename it names only the destination, and the source —
 * which apply deletes — never appears. `--summary` names that source. A gate
 * that saw only the destination would let `rename from .git/config` through and
 * fall back on git refusing it itself, which is the single implementation this
 * gate exists not to depend on.
 */
export async function patchPaths(root: string, patch: string): Promise<string[]> {
  const scratch = await mkdtemp(join(tmpdir(), 'aflow-paths-'));
  const patchPath = join(scratch, 'run.patch');
  try {
    await writeFile(patchPath, patch, 'utf8');
    const paths = new Set<string>();

    const numstat = await git(root, ['apply', '--numstat', '-z', patchPath], DIFF_CEILING_BYTES);
    for (const record of numstat.split('\0')) {
      if (record === '') continue;
      // `added\tdeleted\tpath` — split on the first two tabs only, because the
      // path may contain tabs of its own and everything after them is the name.
      const firstTab = record.indexOf('\t');
      const secondTab = record.indexOf('\t', firstTab + 1);
      if (firstTab === -1 || secondTab === -1) {
        throw new WorktreeError(
          'A record in this diff does not have the shape git documents, so which files it ' +
            'touches cannot be established.',
          'git_failed',
        );
      }
      const path = record.slice(secondTab + 1);
      if (path !== '') paths.add(path);
    }

    // Rename and copy sources, which numstat leaves out.
    const summary = await git(root, ['apply', '--summary', patchPath], DIFF_CEILING_BYTES);
    for (const line of summary.split('\n')) {
      const match = /^\s*(?:rename|copy)\s+(.*?)\s+=>\s+(.*?)(?:\s+\(\d+%\))?\s*$/.exec(line);
      if (match?.[1] !== undefined && match[1] !== '') paths.add(match[1]);
      if (match?.[2] !== undefined && match[2] !== '') paths.add(match[2]);
    }

    return [...paths];
  } catch (error) {
    if (error instanceof WorktreeError) throw error;
    throw new WorktreeError(
      `This is not a diff git can read: ${error instanceof Error ? error.message.split('\n')[0] : 'unreadable'}`,
      'git_failed',
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export interface ApplyOutcome {
  readonly state: 'applied' | 'conflict';
  readonly conflicts: string[];
  /**
   * True when the working tree was changed despite the conflict — a three-way
   * apply writes what it could settle and leaves markers in what it could not.
   * A caller reporting "nothing was applied" over this would be wrong.
   */
  readonly wroteTree?: boolean;
  readonly detail?: string;
}

/**
 * Apply a diff to a working tree, whole or not at all.
 *
 * `clean` refuses anything that does not fit exactly, which is the mode worth
 * defaulting to: a diff applied approximately is a change nobody reviewed.
 * `merge` reconciles against a moved base and can leave markers behind, so the
 * files it could not settle are named rather than left to be discovered.
 */
export async function applyPatch(
  root: string | Checkout,
  patch: string,
  mode: 'clean' | 'merge',
): Promise<ApplyOutcome> {
  const scratch = await mkdtemp(join(tmpdir(), 'aflow-apply-'));
  const patchPath = join(scratch, 'run.patch');
  try {
    await writeFile(patchPath, patch, 'utf8');
    // Hooks are off for the apply as well. Nothing in a patch should be able to
    // choose what runs, and applying one can trigger a filter.
    const args = ['apply'];
    if (mode === 'merge') args.push('--3way');
    args.push(patchPath);

    try {
      await git(root, args, APPLY_OUTPUT_CAP_BYTES);
      return { state: 'applied', conflicts: [] };
    } catch (error) {
      // A three-way apply reports a conflict on STDOUT ("U <path>") and exits
      // non-zero, having already written the tree. Reading only the exception's
      // message — which carries stderr — reported no conflicts over a modified
      // working copy, which is the one answer that must never be given.
      const streams = error as { stdout?: string; stderr?: string };
      const stdout = streams.stdout ?? '';
      const stderr = streams.stderr ?? (error instanceof Error ? error.message : String(error));

      const conflicts = [
        ...new Set(
          [...stdout.split('\n'), ...stderr.split('\n')]
            .map((line) => /^U\s+(.+?)\s*$/.exec(line)?.[1])
            .filter((path): path is string => path !== undefined && path !== ''),
        ),
      ];

      // Whether anything was written decides what this is: a clean apply that
      // failed changed nothing, a three-way that conflicted changed the tree.
      const applied = /^Applied patch to /m.test(stdout) || conflicts.length > 0;

      const detail =
        [...stderr.split('\n'), ...stdout.split('\n')]
          .filter((line) => line.startsWith('error:') || line.startsWith('CONFLICT'))
          .join('; ') ||
        (applied
          ? 'The patch applied with conflicts; the named files carry markers.'
          : 'The patch does not apply to the folder as it stands.');

      return { state: 'conflict', conflicts, wroteTree: applied, detail };
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * The name and address a commit made here will carry.
 *
 * Global config is withheld from everything else this lane runs, because a
 * `filter.*`, `diff.*` or credential-helper definition there names a program git
 * executes outside the sandbox. Reading two strings executes nothing, and the
 * distinction is worth drawing: almost no repository carries a local identity,
 * so refusing to look at the global one meant refusing the commit on nearly
 * every folder an operator would connect.
 *
 * Each field resolves on its own — the repository first, then the global config
 * — so a repository that overrides only the address keeps its own.
 */
const IDENTITY_KEYS = ['user.name', 'user.email'] as const;

function namedKeys(keys: readonly string[]): string {
  return keys.map((key) => `\`${key}\``).join(' and ');
}

/** The refusal of a commit no identity resolves for, given the keys it lacks as named code. */
export function noIdentityMessage(keys = namedKeys(IDENTITY_KEYS)): string {
  return (
    `Neither this repository nor the global git config sets ${keys}, so a commit made here ` +
    `would carry no identity. Set ${keys} in the repository, or globally, then run this again.`
  );
}

async function configuredValue(
  cwd: string,
  args: string[],
  globalConfig: 'withheld' | 'read',
): Promise<string | undefined> {
  try {
    const { stdout } = await run('git', ['-C', cwd, ...GIT_SAFETY_ARGS, 'config', ...args], {
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      env: gitEnv(globalConfig),
    });
    const value = stdout.trim();
    return value === '' ? undefined : value;
  } catch {
    // An unset key exits non-zero, which is an answer rather than a failure.
    return undefined;
  }
}

/**
 * The `-c` arguments a commit made here carries its identity in. The identity
 * is passed in, and `user.useConfigOnly` keeps git's own fallback off: a name
 * and address built from the account and the hostname would land in the
 * operator's history as an author they never chose. Where a key resolves from
 * neither config, `refuse` words the refusal around the keys missing.
 */
export async function commitIdentityArgs(
  cwd: string,
  refuse: (keys: string) => string = noIdentityMessage,
): Promise<string[]> {
  const resolve = async (key: string): Promise<string | undefined> =>
    (await configuredValue(cwd, ['--get', key], 'withheld')) ??
    (await configuredValue(cwd, ['--global', '--get', key], 'read'));
  const name = await resolve('user.name');
  const email = await resolve('user.email');
  if (name === undefined || email === undefined) {
    const missing = IDENTITY_KEYS.filter((key) =>
      key === 'user.name' ? name === undefined : email === undefined,
    );
    throw new WorktreeError(refuse(namedKeys(missing)), 'no_identity');
  }
  return ['-c', 'user.useConfigOnly=true', '-c', `user.name=${name}`, '-c', `user.email=${email}`];
}

/**
 * The commit a sha names, or nothing. git reads a short hex string as a ref
 * name before it reads it as a sha, and peels a tag's sha to the commit it
 * tags: only a commit whose own sha begins with this one is the commit it names.
 */
export async function commitNamedBySha(root: string, sha: string): Promise<string | undefined> {
  const commit = await resolveCommit(root, sha).catch(() => undefined);
  return commit?.startsWith(sha.toLowerCase()) === true ? commit : undefined;
}
