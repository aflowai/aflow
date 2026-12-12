#!/usr/bin/env node
/**
 * The machine-wide gate for heavy commands: every mode of the test runner,
 * `yarn typecheck`, `yarn build` and `yarn verify`. Each takes one of a fixed
 * number of slots before it starts. A machine running several coding runs,
 * checks and reviews at once then runs that many of them and queues the
 * rest, rather than running all of them at a load where a test's own time
 * limit fails a test that was only waiting for a core.
 *
 * The protocol is shared with other repositories on the machine (the
 * planner's `tools/gate.mjs`). The two count against one limit only while both
 * keep it, so change none of it on one side alone:
 *
 * - The slots are `heavy-job-slot-<n>.lock`, n = 1 … slots, in `os.tmpdir()`.
 *   No checkout path is in any name, so every checkout and repository that
 *   shares the temp directory shares the slots.
 * - A slot is held while its file exists. The file is written aside and
 *   linked to its name, so it never exists half written. It holds JSON with
 *   at least `pid`, the owner.
 * - A slot whose owner is gone (`kill(pid, 0)` fails with ESRCH) is stale. A
 *   file with no readable pid is stale once it is `STALE_UNREAD_MS` old. The
 *   taker renames a stale file aside before it takes the slot.
 * - `HEAVY_JOB_SLOTS` sets the slot count: a whole number of at least 1,
 *   default 2.
 * - The job runs with `HEAVY_JOB_SLOT` naming its slot file. A gate that finds
 *   it set runs its command at once, so a gated command that starts another
 *   holds one slot, never two. Two nested runs on two slots would deadlock.
 *
 * The temp directory is the one this process is given. A sandboxed run whose
 * TMPDIR is a scratch directory of its own takes its slots there, so it is
 * gated only against itself.
 *
 * The wait comes before the command starts, so no time limit the command sets
 * itself (a test's or a hook's) counts it. A clock outside the command does:
 * see `HOST_STREAM_IDLE_MS` and `checkDeadlineMs` in the host executor.
 *
 * Usage: node scripts/heavy-job-gate.mjs <command> [arguments…]
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, constants, tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const HEAVY_JOB_SLOTS_ENV = 'HEAVY_JOB_SLOTS';
export const HEAVY_JOB_SLOT_ENV = 'HEAVY_JOB_SLOT';
export const DEFAULT_HEAVY_JOB_SLOTS = 2;

/**
 * How old a slot file with no readable pid must be before it is stale. A
 * file is linked whole, so one with no pid was written by something that
 * does not keep the protocol. The age keeps a slow reader from taking it.
 */
export const STALE_UNREAD_MS = 30_000;

const POLL_MS = 1_000;

export function slotFileName(n) {
  return `heavy-job-slot-${String(n)}.lock`;
}

/** The slot count `HEAVY_JOB_SLOTS` sets, and what is wrong with a value it cannot use. */
export function heavyJobSlots(env = process.env) {
  const raw = env[HEAVY_JOB_SLOTS_ENV];
  if (raw === undefined || raw.trim() === '') return { slots: DEFAULT_HEAVY_JOB_SLOTS };
  if (/^\d+$/.test(raw.trim()) && Number(raw) >= 1) return { slots: Number(raw) };
  return {
    slots: DEFAULT_HEAVY_JOB_SLOTS,
    problem:
      `${HEAVY_JOB_SLOTS_ENV}=${raw} is not a whole number of at least 1, ` +
      `so the gate uses ${String(DEFAULT_HEAVY_JOB_SLOTS)} slots`,
  };
}

/**
 * The workers one gated run may use: the machine's cores shared evenly
 * between the slots, so the runs holding every slot fit on the machine
 * together and none starves another.
 */
export function workersPerHeavyJob(cores = availableParallelism(), slots = heavyJobSlots().slots) {
  return Math.max(1, Math.floor(cores / slots));
}

function ownerIsGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM is a live process this user may not signal, or one a sandbox hides.
    return error?.code === 'ESRCH';
  }
}

function readOwner(file) {
  try {
    const owner = JSON.parse(readFileSync(file, 'utf8'));
    return Number.isInteger(owner?.pid) && owner.pid > 0 ? owner : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a held slot file is stale, with the owner it names, or whether it has gone. */
function inspectSlot(file) {
  const owner = readOwner(file);
  if (owner !== undefined) return { owner, stale: ownerIsGone(owner.pid) };
  try {
    return { stale: Date.now() - statSync(file).mtimeMs >= STALE_UNREAD_MS };
  } catch (error) {
    if (error?.code === 'ENOENT') return { stale: false, freed: true };
    throw error;
  }
}

/**
 * Move a stale slot file aside and delete it. Another taker may have
 * reclaimed the same slot and taken it between this one's read and its
 * rename, so a file found live once aside is linked back to its name.
 */
function reclaim(file) {
  const aside = `${file}.stale-${String(process.pid)}-${randomUUID()}`;
  try {
    renameSync(file, aside);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  const owner = readOwner(aside);
  if (owner !== undefined && !ownerIsGone(owner.pid)) {
    try {
      linkSync(aside, file);
    } catch {
      // Taken once more meanwhile. That owner keeps it.
    }
  }
  unlinkSync(aside);
}

/** Try every slot once: the slot file taken, or the owners of the held slots. */
function tryTake(directory, slots, record) {
  const owners = [];
  for (let n = 1; n <= slots; n++) {
    const file = path.join(directory, slotFileName(n));
    for (;;) {
      const aside = `${file}.${String(process.pid)}-${randomUUID()}.taking`;
      writeFileSync(aside, `${JSON.stringify(record)}\n`, { flag: 'wx' });
      try {
        linkSync(aside, file);
        return { file };
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
      } finally {
        unlinkSync(aside);
      }
      const slot = inspectSlot(file);
      if (slot.stale) reclaim(file);
      else if (!slot.freed) {
        owners.push(slot.owner);
        break;
      }
    }
  }
  return { owners };
}

function describeOwners(owners) {
  return owners
    .map((owner) => {
      if (owner === undefined) return 'unknown';
      return typeof owner.command === 'string'
        ? `${String(owner.pid)} ${owner.command}`
        : String(owner.pid);
    })
    .join(', ');
}

function releaseSlot(file, token) {
  if (readOwner(file)?.token !== token) return;
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}

/**
 * Hold a heavy-job slot for this process, waiting for one where all are
 * taken, and set `HEAVY_JOB_SLOT` so every command it starts runs in this
 * slot. Nested under a held slot, or where the temp directory cannot be
 * written, it holds nothing and returns at once. The slot is freed by
 * `release()` or when the process exits.
 */
export async function holdHeavyJobSlot(options = {}) {
  const env = options.env ?? process.env;
  const log =
    options.log ??
    ((line) => {
      console.error(line);
    });
  const pollMs = options.pollMs ?? POLL_MS;
  const none = { slotFile: undefined, release: () => {} };

  if (env[HEAVY_JOB_SLOT_ENV]) return none;

  const { slots, problem } = heavyJobSlots(env);
  if (problem !== undefined) log(`gate: ${problem}`);
  const directory = options.directory ?? tmpdir();
  const token = randomUUID();
  const record = {
    pid: process.pid,
    command: options.label ?? path.basename(process.argv[1] ?? 'node'),
    cwd: process.cwd(),
    startedAt: new Date().toISOString(),
    token,
  };

  let waitingSince;
  for (;;) {
    let attempt;
    try {
      attempt = tryTake(directory, slots, record);
    } catch (error) {
      const reason = error?.code ?? (error instanceof Error ? error.message : String(error));
      log(`gate: cannot write the temp directory ${directory} (${reason}); running ungated`);
      return none;
    }
    if (attempt.file !== undefined) {
      const file = attempt.file;
      env[HEAVY_JOB_SLOT_ENV] = file;
      const onExit = () => {
        releaseSlot(file, token);
      };
      process.once('exit', onExit);
      if (waitingSince !== undefined) {
        const seconds = Math.round((Date.now() - waitingSince) / 1_000);
        log(`gate: took ${path.basename(file)} after ${String(seconds)}s waiting`);
      }
      return {
        slotFile: file,
        release: () => {
          process.off('exit', onExit);
          releaseSlot(file, token);
          if (env[HEAVY_JOB_SLOT_ENV] === file) delete env[HEAVY_JOB_SLOT_ENV];
        },
      };
    }
    if (waitingSince === undefined) {
      waitingSince = Date.now();
      log(
        `gate: all ${String(slots)} heavy-job slots are taken ` +
          `(pids ${describeOwners(attempt.owners)}); waiting for one to free`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** Run a command in a heavy-job slot and pass its exit code through. */
export async function runGated(command, args) {
  const slot = await holdHeavyJobSlot({ label: [command, ...args].join(' ').slice(0, 120) });
  try {
    const child = spawn(command, args, { stdio: 'inherit', env: process.env });
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => child.kill(signal));
    }
    return await new Promise((resolve) => {
      child.once('error', (error) => {
        console.error(`gate: could not start ${command}: ${error.message}`);
        resolve(127);
      });
      child.once('close', (code, signal) => {
        resolve(code ?? 128 + (signal === null ? 0 : (constants.signals[signal] ?? 0)));
      });
    });
  } finally {
    slot.release();
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : undefined;
if (invokedPath === import.meta.url) {
  const [command, ...args] = process.argv.slice(2);
  if (command === undefined) {
    console.error('Usage: node scripts/heavy-job-gate.mjs <command> [arguments…]');
    process.exitCode = 2;
  } else {
    process.exitCode = await runGated(command, args);
  }
}
