/**
 * What survives this executor, and how it is found again.
 *
 * Every workload is spawned into its own process group so a stop reaches its
 * descendants. That is also what lets one outlive the executor: a group is not
 * killed because its parent died. A clean exit can kill them, but SIGKILL, an
 * out-of-memory kill or a power cut cannot be handled — and what is left behind
 * is a harness holding a provider credential in its environment, writing into a
 * checkout of the operator's code, addressable by nothing, because the handles
 * that named it lived only in memory.
 *
 * So the group ids are written down as they are created and the file is read at
 * startup. A process that predates this executor is not adopted — it could not
 * be, since its handle is gone — it is ended.
 */
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { rmSync } from 'node:fs';
import { readFile, readdir, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { promisify } from 'node:util';

import { isMarkedScratch } from './executorScratch.js';
import { HARNESS_SCRATCH_PREFIX } from './harnessSessions.js';

/**
 * One line per group: the pid, the scratch directory it was using, and enough
 * to tell whether the pid still names the process that was written down.
 */
interface OrphanRecord {
  readonly pid: number;
  /**
   * Removed with the process. Absent for one that keeps nothing disposable —
   * a browser's profile directory holds the operator's sign-ins and outlives
   * every process that uses it.
   */
  readonly scratchDir?: string;
  /** When this executor recorded it, in epoch milliseconds. */
  readonly recordedAt?: number;
}

let journalPath: string | undefined;

export function openOrphanJournal(hostDir: string): string {
  journalPath = join(hostDir, 'running.jsonl');
  mkdirSync(dirname(journalPath), { recursive: true, mode: 0o700 });
  return journalPath;
}

/** Recorded synchronously: a crash between spawning and writing loses the pid. */
export function recordSpawn(pid: number, scratchDir?: string): void {
  if (journalPath === undefined) return;
  try {
    appendFileSync(
      journalPath,
      `${JSON.stringify({ pid, ...(scratchDir !== undefined ? { scratchDir } : {}), recordedAt: Date.now() })}\n`,
      {
        mode: 0o600,
      },
    );
  } catch {
    // A journal that cannot be written is worth less than the run it would
    // describe; failing the run over it would be the wrong trade.
  }
}

export function readJournal(path: string): OrphanRecord[] {
  if (!existsSync(path)) return [];
  const records: OrphanRecord[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as OrphanRecord).pid === 'number' &&
        Number.isInteger((parsed as OrphanRecord).pid) &&
        (parsed as OrphanRecord).pid > 1 &&
        ['string', 'undefined'].includes(typeof (parsed as OrphanRecord).scratchDir)
      ) {
        records.push(parsed as OrphanRecord);
      }
    } catch {
      // A truncated last line is what a crash mid-write looks like. The records
      // before it are still good.
    }
  }
  return records;
}

/**
 * Whether this pid is still the process that was written down.
 *
 * A pid is a name the operating system reuses. The journal outlives the
 * processes in it — that is its whole purpose — so by the time it is read, a
 * recorded number may belong to something the operator started since, and
 * signalling the *group* means their editor and everything it launched. That
 * turns a housekeeping step into the worst thing this lane could do to the
 * machine it runs on.
 *
 * Two questions, both cheap. Is it a group leader? Every workload here is
 * spawned detached, so its pid and group id are equal; a reused pid almost
 * never is one. Did it start before we recorded it? Then it cannot be the
 * process we spawned afterwards. Neither is conclusive alone and together they
 * are enough — and when the answer cannot be obtained at all, nothing is
 * killed, because a leaked process costs less than an operator's session.
 */
/**
 * How far a process's start time may sit from when it was recorded.
 *
 * Generous on purpose. The signal being looked for is pid reuse, which needs the
 * operating system's pid counter to wrap — a separation of hours or days, not
 * seconds. What a tight window catches instead is `lstart`'s one-second
 * resolution and the delay between a spawn and the journal write on a loaded
 * machine, and the cost of getting that wrong is refusing to reap a genuine
 * orphan that is holding a credential.
 */
export const START_TIME_TOLERANCE_MS = 120_000;

/** A live process's group and, where it could be read, when it started. */
export interface ProcessStart {
  readonly pgid: number;
  readonly startedAt?: number;
}

/** Nothing when the pid names no process or its start cannot be read. */
export type ProcessStartSource = (pid: number) => ProcessStart | undefined;

/** One line of `ps -o pgid=,lstart=`. */
export function parseProcessStart(line: string): ProcessStart | undefined {
  const [pgidText, ...rest] = line.trim().split(/\s+/);
  const pgid = Number(pgidText);
  if (pgidText === undefined || pgidText === '' || !Number.isInteger(pgid)) return undefined;
  const startedAt = Date.parse(rest.join(' '));
  return Number.isFinite(startedAt) ? { pgid, startedAt } : { pgid };
}

/**
 * `ps` is setuid root on macOS, and the kernel refuses to exec a setuid binary
 * from inside any sandbox — so under one, this answers nothing for every pid
 * and the reap ends nothing. The executor reaps at its own startup, unconfined.
 */
export function readProcessStart(pid: number): ProcessStart | undefined {
  try {
    return parseProcessStart(
      execFileSync('ps', ['-p', String(pid), '-o', 'pgid=,lstart='], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
  } catch {
    // No such process, or `ps` is unavailable. Either way there is nothing
    // this may safely signal.
    return undefined;
  }
}

function stillTheRecordedProcess(record: OrphanRecord, processStart: ProcessStartSource): boolean {
  const live = processStart(record.pid);
  if (live?.pgid !== record.pid) return false;
  if (record.recordedAt === undefined || live.startedAt === undefined) return true;
  return Math.abs(live.startedAt - record.recordedAt) <= START_TIME_TOLERANCE_MS;
}

/** A live process's parent and command line, or nothing when `ps` cannot say. */
export function describeProcess(pid: number): { parentPid: number; command: string } | undefined {
  let line: string;
  try {
    line = execFileSync('ps', ['-o', 'ppid=,command=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
  const match = /^(\d+)\s+(.*)$/.exec(line);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { parentPid: Number(match[1]), command: match[2] };
}

/**
 * End anything a previous executor left running and remove what it was using.
 * Called before this executor consumes its first job, so nothing from before is
 * still holding a credential while new work starts.
 */
export function reapOrphans(
  path: string,
  processStart: ProcessStartSource = readProcessStart,
): number {
  const records = readJournal(path);
  let ended = 0;
  for (const record of records) {
    try {
      if (stillTheRecordedProcess(record, processStart)) {
        // Negative pid: the group, so descendants go with it.
        process.kill(-record.pid, 'SIGKILL');
        ended += 1;
      }
    } catch {
      // Already gone, which is the common case and not a problem.
    }
    if (record.scratchDir === undefined) continue;
    try {
      rmSync(record.scratchDir, { recursive: true, force: true });
    } catch {
      // Best effort — a leftover directory is housekeeping, not authority.
    }
  }
  try {
    writeFileSync(path, '', { mode: 0o600 });
  } catch {
    // Nothing to do; the next reap will retry the same records harmlessly.
  }
  return ended;
}

/**
 * Forget one group that ended on its own, so the journal describes what is live
 * rather than everything this executor has ever run. Left to grow, it becomes a
 * list of pids the operating system has long since handed to somebody else.
 */
export function forgetSpawn(pid: number): void {
  if (journalPath === undefined) return;
  try {
    const kept = readJournal(journalPath).filter((record) => record.pid !== pid);
    writeFileSync(journalPath, kept.map((record) => `${JSON.stringify(record)}\n`).join(''), {
      mode: 0o600,
    });
  } catch {
    // The journal is a best-effort record; an entry that outlives its process
    // is checked for identity before anything is signalled.
  }
}

/**
 * Remove a directory now, on the way out. `rm` from the promises API schedules
 * work the event loop will never run inside an `exit` handler, so a clean
 * shutdown was leaving every session's checkout on disk.
 */
export function discardNow(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Housekeeping.
  }
}

/** One process as a lister read it. A field it could not read is absent. */
export interface ListedProcess {
  readonly pid: number;
  /** Its parent: init or a subreaper once the process that started it has gone. */
  readonly ppid?: number;
  readonly pgid?: number;
  readonly cwd?: string;
  readonly command?: string;
  /** Whether it has a controlling terminal. Read on Linux only. */
  readonly terminal?: boolean;
}

export type ProcessLister = () => Promise<ListedProcess[]>;

const execFileAsync = promisify(execFile);
const LIST_TIMEOUT_MS = 10_000;
const LIST_MAX_BUFFER = 32 * 1024 * 1024;

/** Standard output, kept when the program exits non-zero: `lsof` does on any warning. */
async function outputOf(program: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(program, args, {
      encoding: 'utf8',
      timeout: LIST_TIMEOUT_MS,
      maxBuffer: LIST_MAX_BUFFER,
    });
    return stdout;
  } catch (error) {
    const stdout = (error as { stdout?: unknown }).stdout;
    return typeof stdout === 'string' ? stdout : '';
  }
}

/** `lsof -a -d cwd -R -F pgRn`: a `p` line opens each process, its `g`, `R` and `n` lines follow. */
export function parseLsofCwd(text: string): ListedProcess[] {
  const listed: ListedProcess[] = [];
  let current: { pid: number; ppid?: number; pgid?: number; cwd?: string } | undefined;
  for (const line of text.split('\n')) {
    const field = line.slice(0, 1);
    const value = line.slice(1);
    if (field === 'p') {
      if (current !== undefined) listed.push(current);
      const pid = Number(value);
      current = Number.isInteger(pid) && pid > 0 ? { pid } : undefined;
    } else if (current !== undefined && field === 'g') {
      const pgid = Number(value);
      if (Number.isInteger(pgid) && pgid > 0) current.pgid = pgid;
    } else if (current !== undefined && field === 'R') {
      const ppid = Number(value);
      if (Number.isInteger(ppid) && ppid >= 0) current.ppid = ppid;
    } else if (current !== undefined && field === 'n' && value !== '') {
      current.cwd = value;
    }
  }
  if (current !== undefined) listed.push(current);
  return listed;
}

/** `ps -o pid=,ppid=,pgid=,command=`, one process per line. */
export function parsePsCommands(text: string): ListedProcess[] {
  const listed: ListedProcess[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    const [, pid, ppid, pgid, command] = match ?? [];
    if (pid === undefined || ppid === undefined || pgid === undefined || command === undefined) {
      continue;
    }
    listed.push({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), command });
  }
  return listed;
}

/**
 * Every process of this user, from `lsof`, which reads each one's working
 * directory without `ps` or `sysmond` — neither answers inside a sandbox.
 * Command lines come from `ps` only where it runs, which is the unconfined
 * executor. Where it does not, the working directory is the whole answer.
 */
async function listDarwinProcesses(): Promise<ListedProcess[]> {
  const uid = process.getuid?.();
  if (uid === undefined) return [];
  const byPid = new Map<number, ListedProcess>();
  const cwds = await outputOf('lsof', [
    '-w',
    '-a',
    '-d',
    'cwd',
    '-u',
    String(uid),
    '-R',
    '-F',
    'pgRn',
  ]);
  for (const listed of parseLsofCwd(cwds)) byPid.set(listed.pid, listed);
  const commands = await outputOf('ps', [
    '-ww',
    '-U',
    String(uid),
    '-o',
    'pid=,ppid=,pgid=,command=',
  ]);
  for (const listed of parsePsCommands(commands)) {
    byPid.set(listed.pid, { ...listed, ...byPid.get(listed.pid) });
  }
  return [...byPid.values()];
}

async function listLinuxProcesses(): Promise<ListedProcess[]> {
  const pids = (await readdir('/proc').catch(() => [] as string[]))
    .filter((name) => /^\d+$/.test(name))
    .map(Number);
  return await Promise.all(
    pids.map(async (pid): Promise<ListedProcess> => {
      const at = `/proc/${String(pid)}`;
      const cwd = await readlink(`${at}/cwd`).catch(() => undefined);
      const rawCommand = await readFile(`${at}/cmdline`, 'utf8').catch(() => undefined);
      const stat = await readFile(`${at}/stat`, 'utf8').catch(() => undefined);
      // The name in the second field may hold spaces and parentheses, so the
      // fields are counted from its closing parenthesis: state, parent, group,
      // session, terminal.
      const fields = stat?.slice(stat.lastIndexOf(')') + 2).split(' ') ?? [];
      const ppid = Number(fields[1]);
      const pgid = Number(fields[2]);
      const tty = Number(fields[4]);
      const command = rawCommand?.replaceAll('\0', ' ').trim();
      return {
        pid,
        ...(Number.isInteger(ppid) && ppid >= 0 ? { ppid } : {}),
        ...(Number.isInteger(pgid) && pgid > 0 ? { pgid } : {}),
        ...(cwd !== undefined ? { cwd: cwd.replace(/ \(deleted\)$/, '') } : {}),
        ...(command !== undefined && command !== '' ? { command } : {}),
        ...(fields[4] !== undefined && Number.isInteger(tty) ? { terminal: tty !== 0 } : {}),
      };
    }),
  );
}

export const listProcesses: ProcessLister = async () => {
  if (process.platform === 'darwin') return await listDarwinProcesses();
  if (process.platform === 'linux') return await listLinuxProcesses();
  return [];
};

/** The directory itself or anything under it, never a sibling sharing its prefix. */
export function isWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/**
 * Whether a command line names the directory as a path: its spelling followed
 * by a separator or the end of the word. `/tmp/aflow-harness-ab` does not name
 * `/tmp/aflow-harness-a`.
 */
export function namesPath(command: string, root: string): boolean {
  let from = command.indexOf(root);
  while (from !== -1) {
    const next = command[from + root.length];
    if (next === undefined || !/[\w.~-]/.test(next)) return true;
    from = command.indexOf(root, from + 1);
  }
  return false;
}

/**
 * The processes that adopt an orphan of this executor's descendants: init, and
 * on Linux the nearest ancestor marked as a subreaper — `systemd --user`, a
 * container's init, a CI runner. No file says which ancestor carries the mark,
 * so one orphan is made and watched: a shell starts a sleep and exits, and the
 * sleep's new parent is the adopter. An ancestor that only started children of
 * its own adopts nothing, so the terminal an operator's shell runs in is never
 * one. This executor is never one either.
 */
export async function probeAdopters(): Promise<Set<number>> {
  const adopters = new Set<number>([1]);
  if (process.platform !== 'linux') return adopters;
  let orphan: number | undefined;
  try {
    const { stdout } = await execFileAsync(
      '/bin/sh',
      ['-c', 'sleep 30 </dev/null >/dev/null 2>&1 & echo $!'],
      { encoding: 'utf8', timeout: 2_000 },
    );
    orphan = Number(stdout.trim());
    if (!Number.isInteger(orphan) || orphan <= 1) return adopters;
    // The shell has exited, and an exit reparents its children before its
    // parent hears of it.
    const stat = await readFile(`/proc/${String(orphan)}/stat`, 'utf8');
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    if (Number.isInteger(ppid) && ppid > 1 && ppid !== process.pid) adopters.add(ppid);
  } catch {
    // Init alone, which adopts wherever no subreaper does.
  } finally {
    if (orphan !== undefined && Number.isInteger(orphan) && orphan > 1) {
      try {
        process.kill(orphan, 'SIGKILL');
      } catch {
        // Gone already.
      }
    }
  }
  return adopters;
}

/**
 * The orphans whose working directory or command line names one of `roots`.
 * An orphan is a process whose parent is one of `adopters`. A process whose
 * parent is anything else is skipped: something still holds it, and an
 * operator's shell opened in the directory is one. A process with a
 * controlling terminal is skipped too. A harness run starts in a session of its
 * own with none, so a terminal marks an operator's shell, whatever its parent.
 */
export function escapeesOf(
  listed: readonly ListedProcess[],
  roots: readonly string[],
  spare: ReadonlySet<number>,
  adopters: ReadonlySet<number>,
): ListedProcess[] {
  return listed.filter((entry) => {
    if (entry.pid <= 1 || spare.has(entry.pid) || entry.terminal === true) return false;
    if (entry.ppid === undefined || !adopters.has(entry.ppid)) return false;
    return roots.some(
      (root) =>
        (entry.cwd !== undefined && isWithin(entry.cwd, root)) ||
        (entry.command !== undefined && namesPath(entry.command, root)),
    );
  });
}

/** Each pass takes the orphans the last one made, once their parent has gone. */
const SWEEP_PASSES = 5;
const SWEEP_PAUSE_MS = 50;
const SWEEP_GONE_WAIT_MS = 2_000;

/** Running, not a zombie its adopter has yet to reap: a zombie still takes a signal. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== 'linux') return true;
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return false;
  }
}

/**
 * Kill every orphaned process — reparented to init, or to the subreaper that
 * adopts for this executor — that still works in a harness run's
 * own scratch directory, once the run's group has been killed, and return the
 * pids killed. These are the processes that left the group — a new session, a
 * daemon — and so are out of reach of `kill(-pgid)`. A load generator an agent
 * started and never stopped is one.
 *
 * Nothing broader is ever swept. The directory must be one `makeScratch` made
 * with the harness prefix, and a process matches only by naming that exact
 * directory, in either spelling the temp root has.
 */
export async function sweepRunWorkdir(
  workdir: string,
  options: {
    readonly list?: ProcessLister;
    readonly adopters?: () => Promise<ReadonlySet<number>>;
  } = {},
): Promise<number[]> {
  if (!isAbsolute(workdir) || workdir.endsWith('/')) return [];
  const name = basename(workdir);
  if (!name.startsWith(HARNESS_SCRATCH_PREFIX) || name.length <= HARNESS_SCRATCH_PREFIX.length) {
    return [];
  }
  if (!(await isMarkedScratch(workdir))) return [];
  const resolved = await realpath(workdir).catch(() => workdir);
  const roots = [...new Set([workdir, resolved])];
  const spare = new Set([process.pid, process.ppid]);
  const list = options.list ?? listProcesses;
  const adopters = await (options.adopters ?? probeAdopters)();
  const killed = new Set<number>();
  for (let pass = 0; pass < SWEEP_PASSES; pass += 1) {
    const listed = await list().catch(() => []);
    const found = escapeesOf(listed, roots, spare, adopters);
    if (found.length === 0) break;
    for (const entry of found) {
      try {
        // A leader of its own group takes the group with it: every member was
        // forked from it, whatever directory it has moved to since.
        process.kill(entry.pgid === entry.pid ? -entry.pid : entry.pid, 'SIGKILL');
        killed.add(entry.pid);
      } catch {
        // Gone already, or not this user's to signal.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, SWEEP_PAUSE_MS));
  }
  const deadline = Date.now() + SWEEP_GONE_WAIT_MS;
  while ([...killed].some(isRunning) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, SWEEP_PAUSE_MS));
  }
  return [...killed];
}
