/**
 * Reading the commits a publication is about to push, for secrets.
 *
 * Every commit in the range is read, not the range's net diff: a push carries
 * each commit, so a secret added in one and removed in the next still leaves
 * the machine. Only added lines and the commits' headers and messages are
 * read, and only from the repository's objects as they are stored — a push
 * sends those, never what a `refs/replace/` ref substitutes for them. The
 * working tree, the index and every ref are left alone. Text that leaves with
 * the push but is not in a commit, such as a pull request's title and body, is
 * handed in and read the same way.
 *
 * A line that matches says so by where it is, line and rule name. What matched
 * is never held past the test that found it.
 */
import {
  HOST_COMMIT_RANGE_PATTERN,
  type HostCommitScanOutputSchema,
  type HostCommitScanUnscannedReasonSchema,
} from '@aflow/schemas';
import type { z } from 'zod';

import { cleanMergeTree, commitParents } from './baseMerge.js';
import { LineCutter } from './lineCutter.js';
import { scanLine } from './secretRules.js';
import {
  countCommits,
  forEachGitChunk,
  forEachGitLine,
  git,
  resolveCommit,
  WorktreeError,
} from './worktree.js';

type HostCommitScanOutput = z.infer<typeof HostCommitScanOutputSchema>;
type Finding = HostCommitScanOutput['findings'][number];
type Unscanned = HostCommitScanOutput['unscanned'][number];
type UnscannedReason = z.infer<typeof HostCommitScanUnscannedReasonSchema>;

/**
 * The most a file may add in one commit and still be read whole. Past it the
 * file is generated or vendored; the rest of it is not read, and the file is
 * reported as unscanned so the range is not cleared.
 */
export const SCAN_MAX_FILE_BYTES = 1024 * 1024;
/**
 * The longest added line the rules read. A longer one is minified or data; it
 * is not matched, and its file is reported as unscanned. The reader holds no
 * more than this of any line, however long the line is.
 */
export const SCAN_MAX_LINE_BYTES = 64 * 1024;
/** How many findings, allowed lines and unscanned files are each listed; the summary counts the rest. */
export const SCAN_MAX_LISTED = 50;
/**
 * The most diff a scan reads in all. A range past it is refused rather than
 * scanned in part, because a partial scan cannot clear what it did not read.
 */
export const SCAN_MAX_DIFF_BYTES = 64 * 1024 * 1024;
export const SCAN_TIMEOUT_MS = 120_000;

/** The commit a sha names, refused unless the commit's own sha begins with it. */
export async function resolveRangeEnd(root: string, sha: string): Promise<string> {
  const commit = await resolveCommit(root, sha).catch(() => undefined);
  // git reads a short hex string as a ref name before a sha, and peels a tag
  // to the commit it tags; only a prefix of the commit's own sha names it.
  if (!commit?.startsWith(sha.toLowerCase())) {
    throw new WorktreeError(
      `\`${sha}\` names no commit in ${root}. A range is the two shas of commits the folder has.`,
      'unknown_ref',
    );
  }
  return commit;
}

/** A path as git prints it: bare, or C-quoted when it holds a quote, a backslash or a control character. */
function unquotePath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const bytes: number[] = [];
  const body = raw.slice(1, -1);
  const escapes: Record<string, number> = { n: 10, t: 9, r: 13, b: 8, f: 12, a: 7, v: 11 };
  for (let i = 0; i < body.length; i += 1) {
    const character = body[i] ?? '';
    if (character !== '\\') {
      bytes.push(...Buffer.from(character, 'utf8'));
      continue;
    }
    const next = body[i + 1] ?? '';
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else {
      bytes.push(escapes[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * The new side's path from a `+++` line, or nothing for a deleted file. git
 * ends the line with a TAB when an unquoted path holds a space.
 */
function newSidePath(header: string): string | undefined {
  const raw = unquotePath(header.slice('+++ '.length).replace(/\t$/, ''));
  if (raw === '/dev/null') return undefined;
  return raw.startsWith('b/') ? raw.slice(2) : raw;
}

const BINARY_PREFIX = 'Binary files ';
const BINARY_SUFFIX = ' differ';
const BINARY_JOIN = ' and ';
const DEV_NULL = '/dev/null';

/**
 * The new side's path from `Binary files a/x and b/y differ`, or nothing for a
 * deleted file. A path may itself hold ` and `, so the line is not split at
 * the first or the last one: with renames off both sides name one path, which
 * puts the join at the middle; a file added or deleted has `/dev/null` on one
 * side.
 */
function binaryPath(line: string): string | undefined {
  if (!line.startsWith(BINARY_PREFIX) || !line.endsWith(BINARY_SUFFIX)) return undefined;
  const body = line.slice(BINARY_PREFIX.length, -BINARY_SUFFIX.length);
  const half = (body.length - BINARY_JOIN.length) / 2;
  if (Number.isInteger(half) && body.slice(half, half + BINARY_JOIN.length) === BINARY_JOIN) {
    const oldSide = unquotePath(body.slice(0, half));
    const newSide = unquotePath(body.slice(half + BINARY_JOIN.length));
    if (
      oldSide.startsWith('a/') &&
      newSide.startsWith('b/') &&
      oldSide.slice(2) === newSide.slice(2)
    ) {
      return newSide.slice(2);
    }
  }
  if (body.startsWith(`${DEV_NULL}${BINARY_JOIN}`)) {
    const newSide = unquotePath(body.slice(DEV_NULL.length + BINARY_JOIN.length));
    return newSide.startsWith('b/') ? newSide.slice(2) : newSide;
  }
  return undefined;
}

/**
 * What a Git LFS pointer adds: its first line, or — where a commit changes the
 * tracked content and the version line stays — the line naming the new object.
 */
const LFS_POINTER_VERSION = 'version https://git-lfs.github.com/spec/';
const LFS_POINTER_OID = /^oid sha256:[0-9a-f]{64}$/;

/** One file's part of one commit's diff, one commit's headers or message, or one text. */
interface FileSection {
  file: string | undefined;
  /** The full blob hash of the file as the commit left it, from the diff's `index` line. */
  blob?: string;
  addedBytes: number;
  /** Set once nothing more of the file is read. */
  stopped: boolean;
  reasons: Set<UnscannedReason>;
  findings: Finding[];
  allowed: Finding[];
}

/** A list capped at `SCAN_MAX_LISTED`, deduplicated by key, counting what it holds in all. */
class Listing<T> {
  readonly items: T[] = [];
  private readonly seen = new Set<string>();

  add(key: string, item: T): void {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.items.length < SCAN_MAX_LISTED) this.items.push(item);
  }

  get total(): number {
    return this.seen.size;
  }

  get beyond(): number {
    return this.seen.size - this.items.length;
  }
}

interface ScanTally {
  readonly findings: Listing<Finding>;
  readonly allowed: Listing<Finding>;
  readonly unscanned: Listing<Unscanned>;
}

function lineKey(finding: Finding): string {
  return `${finding.file}\0${String(finding.line)}\0${finding.pattern}`;
}

function addUnscanned(tally: ScanTally, item: Unscanned): void {
  tally.unscanned.add(`${item.file}\0${item.reason}`, item);
}

/**
 * Close a section into the tally. A section that names its blob hands its
 * unscanned reasons to `held` instead, to be weighed against the base first.
 * An `lfs` reason is never held: the base holding the pointer's blob says
 * nothing of whether its LFS store holds the object the push may upload. A
 * held blob found to be a pointer is never exempt either.
 */
function closeSection(
  section: FileSection | undefined,
  tally: ScanTally,
  held?: HeldUnscanned[],
): void {
  if (section?.file === undefined) return;
  for (const finding of section.findings) tally.findings.add(lineKey(finding), finding);
  for (const allowed of section.allowed) tally.allowed.add(lineKey(allowed), allowed);
  for (const reason of section.reasons) {
    const item = { file: section.file, reason };
    if (held !== undefined && section.blob !== undefined && reason !== 'lfs') {
      held.push({ item, blob: section.blob });
    } else addUnscanned(tally, item);
  }
}

/** A file the scan could not read whole, with the blob the commit left it as. */
interface HeldUnscanned {
  readonly item: Unscanned;
  readonly blob: string;
}

function openSection(file: string | undefined): FileSection {
  return { file, addedBytes: 0, stopped: false, reasons: new Set(), findings: [], allowed: [] };
}

/**
 * Weigh one line of a section against the rules. `bytes` is the line's own
 * length in bytes and the newline that ends it, which may be more than the
 * line as handed over: the reader holds no more than the cap of any line.
 */
function readLine(section: FileSection, line: string, bytes: number, lineNumber: number): void {
  if (section.stopped || section.file === undefined) return;
  section.addedBytes += bytes;
  if (section.addedBytes > SCAN_MAX_FILE_BYTES) {
    section.stopped = true;
    section.reasons.add('too-large');
    return;
  }
  if (line.includes('\0')) {
    section.stopped = true;
    section.reasons.add('nul-byte');
    return;
  }
  if (bytes - 1 > SCAN_MAX_LINE_BYTES) {
    section.reasons.add('line-too-long');
    return;
  }
  const verdict = scanLine(section.file, line);
  if (verdict === undefined) return;
  const place = { file: section.file, line: lineNumber, pattern: verdict.rule };
  if (verdict.allowed) section.allowed.push(place);
  else section.findings.push(place);
}

/** Read part of the range, refusing the range if that part cannot be read whole. */
async function whole(base: string, head: string, read: () => Promise<void>): Promise<void> {
  try {
    await read();
  } catch (error) {
    if (!(error instanceof WorktreeError)) throw error;
    throw new WorktreeError(
      `The commits of \`${base}..${head}\` could not be read whole, and a range read in part ` +
        `is not cleared: ${error.message}`,
      'git_failed',
    );
  }
}

/** Run git over the range a line at a time, refusing the range if any of it cannot be read whole. */
async function readRange(
  root: string,
  base: string,
  head: string,
  args: readonly string[],
  read: (line: string, bytes: number) => void,
): Promise<void> {
  await whole(base, head, async () => {
    await forEachGitLine(
      root,
      args,
      {
        maxBytes: SCAN_MAX_DIFF_BYTES,
        // The `+` that marks an added line, then the line.
        maxLineBytes: SCAN_MAX_LINE_BYTES + 1,
        timeoutMs: SCAN_TIMEOUT_MS,
      },
      read,
    );
  });
}

/**
 * What `git log` shows of the range, every flag that shapes it pinned: the
 * scan still reads the repository's own config, and each of these is a key
 * there that would otherwise hide added lines, show something other than the
 * stored text, or move the line numbers the parser counts.
 */
const ADDED_LINES_ARGS = [
  '--format=',
  '--patch',
  // `log.showRoot=false` shows a root commit with no diff, and an orphan
  // history merged into the range brings one.
  '--root',
  // A merge shows no diff by default, so lines it adds resolving a conflict
  // would never be read; against its first parent it shows everything it
  // brings into the branch.
  '--diff-merges=first-parent',
  // `diff.context` would add context lines and `diff.interHunkContext` join
  // nearby hunks with them; the parser numbers added lines alone.
  '--unified=0',
  '--inter-hunk-context=0',
  '--no-color',
  // `diff.external` and `diff.<driver>.command` would print a program's
  // output in place of the diff; `diff.<driver>.textconv` the stored text
  // converted. No `-c` reaches every driver's keys; these flags do.
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--no-relative',
  '--submodule=short',
  '--no-show-signature',
  // `diff.noprefix` and `diff.mnemonicPrefix` would set the prefixes away;
  // the parser reads `b/`, and explicit prefixes override both.
  '--src-prefix=a/',
  '--dst-prefix=b/',
  // The `index` line names each side's blob by its whole hash, which is what
  // is matched against the base's tree.
  '--full-index',
] as const;

/** The new side's blob on a diff's `index` line; all zeros for a deleted file. */
const INDEX_LINE = /^index [0-9a-f]+\.\.([0-9a-f]{40,64})(?: [0-7]+)?$/;
const NULL_BLOB = /^0+$/;

/** Config pinned for that `git log`, alongside its flags. */
const ADDED_LINES_CONFIG = [
  '-c',
  'core.quotePath=false',
  '-c',
  'diff.noprefix=false',
  '-c',
  'diff.external=',
] as const;

/**
 * Read `git log -p -U0` line by line. With no context lines a hunk holds only
 * `+`, `-` and `\` lines, so a `+` inside one is always an added line, never a
 * header that happens to start the same way.
 */
async function readAddedLines(
  root: string,
  base: string,
  head: string,
  tally: ScanTally,
): Promise<void> {
  let section: FileSection | undefined;
  let inHunk = false;
  let nextLine = 0;
  const held: HeldUnscanned[] = [];

  const read = (line: string, bytes: number): void => {
    if (line.startsWith('diff --git ')) {
      closeSection(section, tally, held);
      section = openSection(undefined);
      inHunk = false;
      return;
    }
    if (section === undefined) return;
    if (line.startsWith('@@ ')) {
      const start = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)?.[1];
      inHunk = start !== undefined;
      nextLine = Number(start ?? 0);
      return;
    }
    if (!inHunk) {
      const blob = INDEX_LINE.exec(line)?.[1];
      if (blob !== undefined && !NULL_BLOB.test(blob)) section.blob = blob;
      if (line.startsWith('+++ ')) section.file = newSidePath(line);
      else if (line.startsWith('Binary files ')) {
        section.file = binaryPath(line);
        section.stopped = true;
        section.reasons.add('binary');
      }
      return;
    }
    if (!line.startsWith('+')) return;
    const lineNumber = nextLine;
    nextLine += 1;
    if (section.file === undefined) return;
    const added = line.slice(1);
    // The pointer is what the commit holds; the bytes it names are what
    // the operator's git uploads on push, and they are not here to read.
    if (
      (lineNumber === 1 && added.startsWith(LFS_POINTER_VERSION)) ||
      LFS_POINTER_OID.test(added)
    ) {
      section.reasons.add('lfs');
    }
    // `bytes` counts the `+`, which stands in for the newline that ends the line.
    readLine(section, added, bytes, lineNumber);
  };

  await readRange(
    root,
    base,
    head,
    [...ADDED_LINES_CONFIG, 'log', ...ADDED_LINES_ARGS, `${base}..${head}`],
    read,
  );
  closeSection(section, tally, held);

  if (held.length === 0) return;
  const onBase = await baseBlobs(root, base, head);
  // A diff that classifies a pointer as binary prints none of its lines, so
  // the pointer is read from its blob before the base exempts anything.
  const candidates = new Set<string>();
  for (const { blob } of held) {
    const size = onBase.get(blob);
    if (size !== undefined && size <= LFS_POINTER_MAX_BYTES) candidates.add(blob);
  }
  const pointers = await lfsPointerBlobs(root, base, head, [...candidates]);
  for (const { item, blob } of held) {
    const pointer = pointers.has(blob);
    if (pointer || !onBase.has(blob)) addUnscanned(tally, item);
    if (pointer) addUnscanned(tally, { file: item.file, reason: 'lfs' });
  }
}

/** The ls-tree line for one blob with `-l`: `<mode> blob <hash> <size>\t<path>`. */
const TREE_BLOB_LINE = /^[0-7]+ blob ([0-9a-f]{40,64}) +(\d+)\t/;

/**
 * Every blob in the base's tree, by its full hash, with its size. A file the
 * range leaves as one of these is a blob `origin`'s base branch already
 * holds, so the push sends nothing of it the base has not already published.
 * It counts as scanned wherever its path is, because the hash names the
 * content, unless the blob is a Git LFS pointer.
 */
async function baseBlobs(root: string, base: string, head: string): Promise<Map<string, number>> {
  const blobs = new Map<string, number>();
  await readRange(
    root,
    base,
    head,
    ['ls-tree', '-r', '-l', '--full-tree', '--end-of-options', `${base}^{tree}`],
    (line) => {
      const parsed = TREE_BLOB_LINE.exec(line);
      if (parsed?.[1] !== undefined && parsed[2] !== undefined) {
        blobs.set(parsed[1], Number(parsed[2]));
      }
    },
  );
  return blobs;
}

/** git-lfs reads no blob larger than this as a pointer, so none larger is read here. */
const LFS_POINTER_MAX_BYTES = 1024;

/** The line `cat-file --batch` puts before each blob it prints. */
const BLOB_BATCH_HEADER = /^([0-9a-f]{40,64}) blob (\d+)$/;

/** Whether a blob's text is a Git LFS pointer, by the lines the diff reads for one. */
function isLfsPointer(text: string): boolean {
  const lines = text.split('\n');
  return (
    (lines[0] ?? '').startsWith(LFS_POINTER_VERSION) ||
    lines.some((line) => LFS_POINTER_OID.test(line))
  );
}

/**
 * Which of `blobs`, each no larger than a pointer can be, are Git LFS
 * pointers, read with one `git cat-file --batch`. Output other than the blobs
 * asked for refuses the range, since an unread pointer cannot be cleared.
 */
async function lfsPointerBlobs(
  root: string,
  base: string,
  head: string,
  blobs: readonly string[],
): Promise<Set<string>> {
  const pointers = new Set<string>();
  if (blobs.length === 0) return pointers;
  const chunks: Buffer[] = [];
  await whole(base, head, async () => {
    await forEachGitChunk(
      root,
      ['cat-file', '--batch'],
      { maxBytes: SCAN_MAX_DIFF_BYTES, timeoutMs: SCAN_TIMEOUT_MS },
      (chunk) => {
        chunks.push(chunk);
      },
      `${blobs.join('\n')}\n`,
    );
    const output = Buffer.concat(chunks);
    let offset = 0;
    for (const blob of blobs) {
      const newline = output.indexOf(0x0a, offset);
      const header = newline === -1 ? '' : output.subarray(offset, newline).toString('utf8');
      const parsed = BLOB_BATCH_HEADER.exec(header);
      const end = newline + 1 + Number(parsed?.[2]);
      if (parsed?.[1] !== blob || output[end] !== 0x0a) {
        throw new WorktreeError(
          'git cat-file printed something other than the blobs asked for.',
          'git_failed',
        );
      }
      if (isLfsPointer(output.subarray(newline + 1, end).toString('utf8'))) pointers.add(blob);
      offset = end + 1;
    }
  });
  return pointers;
}

/** The line `cat-file --batch` puts before each object it prints. */
const BATCH_HEADER = /^([0-9a-f]{40,64}) commit (\d+)$/;
const BATCH_HEADER_MAX_BYTES = 256;

/**
 * One commit object at a time out of `git cat-file --batch`, its headers and
 * its message each read as a text of its own. The objects are cut by the size
 * git states for each rather than by lines, since a message need not end in a
 * newline and may hold anything.
 */
class CommitObjectReader {
  private state: 'header' | 'object' | 'separator' = 'header';
  private header: Buffer[] = [];
  private headerBytes = 0;
  private remaining = 0;
  private lines: LineCutter | undefined;
  private headers: FileSection | undefined;
  private message: FileSection | undefined;

  constructor(private readonly tally: ScanTally) {}

  push(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.state === 'header') {
        const newline = chunk.indexOf(0x0a, offset);
        const end = newline === -1 ? chunk.length : newline;
        this.headerBytes += end - offset;
        if (this.headerBytes > BATCH_HEADER_MAX_BYTES) this.refuse();
        this.header.push(chunk.subarray(offset, end));
        offset = end;
        if (newline === -1) return;
        offset += 1;
        this.open(Buffer.concat(this.header).toString('utf8'));
      } else if (this.state === 'object') {
        const taken = Math.min(this.remaining, chunk.length - offset);
        this.lines?.push(chunk.subarray(offset, offset + taken));
        this.remaining -= taken;
        offset += taken;
        if (this.remaining === 0) this.close();
      } else {
        if (chunk[offset] !== 0x0a) this.refuse();
        offset += 1;
        this.state = 'header';
      }
    }
  }

  /** Refuse output that stopped part-way through an object. */
  end(): void {
    if (this.state !== 'header' || this.headerBytes > 0) this.refuse();
  }

  private open(line: string): void {
    const parsed = BATCH_HEADER.exec(line);
    if (parsed?.[1] === undefined || parsed[2] === undefined) this.refuse();
    const sha = parsed[1];
    this.header = [];
    this.headerBytes = 0;
    this.remaining = Number(parsed[2]);
    const headers = openSection(`${sha} (headers)`);
    const message = openSection(`${sha} (message)`);
    this.headers = headers;
    this.message = message;
    let inMessage = false;
    let headerLine = 0;
    let messageLine = 0;
    this.lines = new LineCutter(SCAN_MAX_LINE_BYTES + 1, (text, bytes) => {
      if (inMessage) {
        messageLine += 1;
        readLine(message, text, bytes + 1, messageLine);
      } else if (text === '') {
        inMessage = true;
      } else {
        headerLine += 1;
        readLine(headers, text, bytes + 1, headerLine);
      }
    });
    this.state = 'object';
    if (this.remaining === 0) this.close();
  }

  private close(): void {
    this.lines?.end();
    closeSection(this.headers, this.tally);
    closeSection(this.message, this.tally);
    this.lines = undefined;
    this.state = 'separator';
  }

  private refuse(): never {
    throw new WorktreeError(
      'git cat-file printed something other than commit objects.',
      'git_failed',
    );
  }
}

/**
 * Read the headers and the message of every commit in the range, each as a
 * text of its own: a push carries both with the commits — author, committer,
 * a `mergetag`'s whole tag, and any header git does not name. Both are read
 * from the commit objects themselves, with one `git cat-file --batch`, because
 * a formatted message ends at a NUL byte and the object does not.
 */
async function readCommitObjects(
  root: string,
  base: string,
  head: string,
  tally: ScanTally,
): Promise<void> {
  const shas: string[] = [];
  await readRange(root, base, head, ['rev-list', `${base}..${head}`], (line) => {
    if (line !== '') shas.push(line);
  });
  if (shas.length === 0) return;
  const reader = new CommitObjectReader(tally);
  await whole(base, head, async () => {
    await forEachGitChunk(
      root,
      ['cat-file', '--batch'],
      { maxBytes: SCAN_MAX_DIFF_BYTES, timeoutMs: SCAN_TIMEOUT_MS },
      (chunk) => {
        reader.push(chunk);
      },
      `${shas.join('\n')}\n`,
    );
    reader.end();
  });
}

/** Read each text passed beside the range, under its name. */
function readTexts(texts: Readonly<Record<string, string>>, tally: ScanTally): void {
  for (const [name, text] of Object.entries(texts)) {
    const section = openSection(name);
    text.split('\n').forEach((raw, index) => {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      readLine(section, line, Buffer.byteLength(line, 'utf8') + 1, index + 1);
    });
    closeSection(section, tally);
  }
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function kilobytes(bytes: number): string {
  return `${String(bytes / 1024)} KB`;
}

const UNSCANNED_WHY: Record<UnscannedReason, string> = {
  binary: 'binary',
  'nul-byte': 'a NUL byte in a line it adds',
  'too-large': `more than ${kilobytes(SCAN_MAX_FILE_BYTES)} added in one commit`,
  'line-too-long': `a line longer than ${kilobytes(SCAN_MAX_LINE_BYTES)}`,
  lfs: 'a Git LFS pointer, whose content the push uploads unread',
};

function beyondNote(listing: Listing<unknown>): string {
  return listing.beyond > 0 ? `, and ${String(listing.beyond)} more` : '';
}

function namesOf(textNames: readonly string[]): string {
  return textNames.map((name) => `\`${name}\``).join(', ');
}

function summarize(
  tally: ScanTally,
  commits: number,
  range: string,
  textNames: readonly string[],
): string {
  const scope = `the ${plural(commits, 'commit', 'commits')} of \`${range}\``;
  const read =
    textNames.length === 0
      ? `the lines ${scope} add and their headers and messages`
      : `the lines ${scope} add, their headers and messages, and ${namesOf(textNames)}`;
  return describeTally(tally, read);
}

/** What a tally found in `read`, which names everything that was read. */
function describeTally(tally: ScanTally, read: string): string {
  const { findings, allowed, unscanned } = tally;
  const sentences: string[] = [];
  if (findings.total > 0) {
    const places = findings.items.map((f) => `${f.file} line ${String(f.line)} (${f.pattern})`);
    sentences.push(
      `What looks like a secret is in ${plural(findings.total, 'place', 'places')} in ${read}: ` +
        `${places.join(', ')}${beyondNote(findings)}.`,
    );
  } else if (unscanned.total > 0) {
    sentences.push(`No secret found in what was read of ${read}, but not all of it was read.`);
  } else if (allowed.total > 0) {
    sentences.push(`No secret found in ${read}, apart from lines marked allowed.`);
  } else {
    sentences.push(`No secret found in ${read}.`);
  }
  if (unscanned.total > 0) {
    const files = unscanned.items.map((u) => `${u.file} (${UNSCANNED_WHY[u.reason]})`);
    sentences.push(`Not read whole: ${files.join(', ')}${beyondNote(unscanned)}.`);
  }
  if (allowed.total > 0) {
    const lines = allowed.items.map((a) => `${a.file} line ${String(a.line)} (${a.pattern})`);
    sentences.push(
      `Marked allowed by an \`aflow-scan: allow\` comment, and so for the operator to read ` +
        `before anything is pushed: ${lines.join(', ')}${beyondNote(allowed)}.`,
    );
  }
  return sentences.join(' ');
}

function emptyTally(): ScanTally {
  return { findings: new Listing(), allowed: new Listing(), unscanned: new Listing() };
}

/**
 * Read texts alone under the same rules — text composed after the range was
 * scanned, which leaves the machine all the same. `clean` as a range's is:
 * nothing found, nothing marked allowed, everything read whole.
 */
export function scanTexts(texts: Readonly<Record<string, string>>): {
  clean: boolean;
  summary: string;
} {
  const tally = emptyTally();
  readTexts(texts, tally);
  const clean = tally.findings.total + tally.allowed.total + tally.unscanned.total === 0;
  return { clean, summary: describeTally(tally, namesOf(Object.keys(texts))) };
}

/**
 * Scan the lines `<baseSha>..<sha>` adds, the headers and messages of its
 * commits, and each text that leaves with them. Refused, not cleared, when
 * either end names no commit or the range is too large to read whole.
 */
export async function scanCommitRange(
  root: string,
  range: string,
  texts: Readonly<Record<string, string>> = {},
): Promise<HostCommitScanOutput> {
  const ends = HOST_COMMIT_RANGE_PATTERN.exec(range);
  if (ends?.[1] === undefined || ends[2] === undefined) {
    throw new WorktreeError(`\`${range}\` is not a range of two shas.`, 'unknown_ref');
  }
  const base = await resolveRangeEnd(root, ends[1]);
  const head = await resolveRangeEnd(root, ends[2]);
  const resolved = `${base}..${head}`;

  const tally = emptyTally();
  await readAddedLines(root, base, head, tally);
  await readCommitObjects(root, base, head, tally);
  readTexts(texts, tally);
  const commits = await countCommits(root, base, head);
  const unflagged = tally.findings.total === 0;
  const clean = unflagged && tally.allowed.total === 0 && tally.unscanned.total === 0;
  return {
    clean,
    findings: tally.findings.items,
    unscanned: tally.unscanned.items,
    allowed: tally.allowed.items,
    summary: summarize(tally, commits, resolved, Object.keys(texts)),
    ...(unflagged ? { unflaggedRange: resolved } : {}),
    ...(clean ? { clearedRange: resolved } : {}),
  };
}

/**
 * Scan what a push of `merge` adds to `origin` where it made `merge` itself, to
 * take a base that moved (Plan 339 D3): `<base>..<merge>` read as
 * {@link scanCommitRange} reads a range, except that the merge's own lines are
 * not read against its first parent. Against that parent it shows every line
 * the base gained, which `origin` already holds and this branch did not write.
 * The lines read are those the branch's commits add over `base`, and the
 * headers and messages of those commits and of the merge. A merge adds no line
 * of its own only where its tree is the clean merge of its two parents, so a
 * commit with other than two parents, whose second parent is not `base`, or
 * whose tree is not the clean merge of its first parent and `base` is refused,
 * not scanned. Its first parent is not held to `base`: `<base>..<first parent>`
 * is every commit the push adds besides the merge, wherever it forked.
 */
export async function scanPushedMerge(root: string, range: string): Promise<HostCommitScanOutput> {
  const ends = HOST_COMMIT_RANGE_PATTERN.exec(range);
  if (ends?.[1] === undefined || ends[2] === undefined) {
    throw new WorktreeError(`\`${range}\` is not a range of two shas.`, 'unknown_ref');
  }
  const base = await resolveRangeEnd(root, ends[1]);
  const merge = await resolveRangeEnd(root, ends[2]);
  const resolved = `${base}..${merge}`;
  const [branch, second, ...more] = await commitParents(root, merge);
  const tree = (
    await git(root, ['rev-parse', '--verify', '--end-of-options', `${merge}^{tree}`])
  ).trim();
  const clean = branch === undefined ? undefined : await cleanMergeTree(root, branch, base);
  if (branch === undefined || second !== base || more.length > 0 || clean !== tree) {
    throw new WorktreeError(
      `\`${merge}\` is not the clean merge of \`${base}\` into a commit of this branch, so ` +
        'what it adds cannot be read apart from what the base gained.',
      'git_failed',
    );
  }

  const tally = emptyTally();
  await readAddedLines(root, base, branch, tally);
  await readCommitObjects(root, base, merge, tally);
  const commits = await countCommits(root, base, merge);
  const unflagged = tally.findings.total === 0;
  const cleared = unflagged && tally.allowed.total === 0 && tally.unscanned.total === 0;
  const read =
    `the lines the commits of \`${base}..${branch}\` add, and the headers and messages of ` +
    `the ${plural(commits, 'commit', 'commits')} of \`${resolved}\`, the merge of the base among them`;
  return {
    clean: cleared,
    findings: tally.findings.items,
    unscanned: tally.unscanned.items,
    allowed: tally.allowed.items,
    summary: describeTally(tally, read),
    ...(unflagged ? { unflaggedRange: resolved } : {}),
    ...(cleared ? { clearedRange: resolved } : {}),
  };
}
