/**
 * Contract: the sweep after a harness run names one directory, the run's own
 * scratch, and matches a process only by that exact path. A directory the
 * executor did not make for a harness run is never swept, whatever lists it.
 *
 * An orphan is a process the subreaper or init adopted, never one merely held
 * by an ancestor of the executor: an operator's shell in the workdir survives.
 *
 * The only processes signalled here are sleeps this suite started. The
 * refusals return before listing, and the rest of the matching is read from
 * the pure functions the sweep is built from.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { makeScratch } from '../executorScratch.js';
import { HARNESS_SCRATCH_PREFIX } from '../harnessSessions.js';
import {
  describeProcess,
  escapeesOf,
  isRunning,
  isWithin,
  namesPath,
  parseLsofCwd,
  parsePsCommands,
  probeAdopters,
  sweepRunWorkdir,
} from '../orphans.js';

const NONE = new Set<number>();
const INIT = new Set([1]);
const ROOT = '/tmp/aflow-harness-abc';

let base: string;

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'host-sweep-'));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('what the sweep refuses to read', () => {
  it.each([
    ['a relative path', 'aflow-harness-abc'],
    ['the temp root', tmpdir()],
    ['the bare prefix', join(tmpdir(), HARNESS_SCRATCH_PREFIX)],
    ['a trailing separator', `${join(tmpdir(), 'aflow-harness-abc')}/`],
    ['a directory of another name', join(tmpdir(), 'aflow-publish-abc')],
  ])('sweeps nothing for %s', async (_label, workdir) => {
    const list = vi.fn(() => Promise.resolve([]));
    expect(await sweepRunWorkdir(workdir, { list })).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it('sweeps nothing in a harness-named directory the executor did not make', async () => {
    const unmarked = join(base, 'aflow-harness-unmarked');
    await mkdir(unmarked);
    const list = vi.fn(() => Promise.resolve([]));
    expect(await sweepRunWorkdir(unmarked, { list })).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it('reads the table for a scratch the executor made', async () => {
    const scratch = await makeScratch(HARNESS_SCRATCH_PREFIX, base);
    const list = vi.fn(() => Promise.resolve([]));
    expect(await sweepRunWorkdir(scratch, { list })).toEqual([]);
    expect(list).toHaveBeenCalledOnce();
  });
});

describe('which processes name the run', () => {
  it('matches the directory and below, never a sibling sharing its prefix', () => {
    expect(isWithin(ROOT, ROOT)).toBe(true);
    expect(isWithin(`${ROOT}/work/apps`, ROOT)).toBe(true);
    expect(isWithin(`${ROOT}d/work`, ROOT)).toBe(false);
    expect(isWithin('/tmp', ROOT)).toBe(false);
  });

  it('reads a command line for the path as a word, never as a prefix', () => {
    expect(namesPath(`node ${ROOT}/work/load.js`, ROOT)).toBe(true);
    expect(namesPath(`sh -c 'cd ${ROOT}'`, ROOT)).toBe(true);
    expect(namesPath(`ls ${ROOT}`, ROOT)).toBe(true);
    expect(namesPath(`ls ${ROOT}d/work`, ROOT)).toBe(false);
    expect(namesPath(`ls ${ROOT}-beside`, ROOT)).toBe(false);
    expect(namesPath(`ls ${ROOT}.old ${ROOT}/x`, ROOT)).toBe(true);
    expect(namesPath('vim /tmp/aflow-harness-other/work/file', ROOT)).toBe(false);
  });

  it('takes only orphans, never a process whose parent is alive, a spared one or init', () => {
    const listed = [
      { pid: 1, ppid: 0, cwd: `${ROOT}/work` },
      { pid: 10, ppid: 1, pgid: 10, cwd: `${ROOT}/work` },
      { pid: 11, ppid: 20, pgid: 20, cwd: `${ROOT}/work/preview-tree` },
      { pid: 20, ppid: 900, pgid: 20, cwd: `${ROOT}/preview` },
      { pid: 30, ppid: 1, pgid: 30, command: `node ${ROOT}/work/burn.js` },
      {
        pid: 40,
        ppid: 1,
        pgid: 40,
        cwd: '/Users/someone',
        command: 'vim /tmp/aflow-harness-abcd/x',
      },
      { pid: 50, ppid: 1, pgid: 50 },
      { pid: 60, ppid: 1, pgid: 60, cwd: `${ROOT}/agent` },
      { pid: 70, pgid: 70, cwd: `${ROOT}/work` },
    ];
    const found = escapeesOf(listed, [ROOT], new Set([60]), INIT);
    expect(found.map((entry) => entry.pid)).toEqual([10, 30]);
  });

  it('matches either spelling of the temp root', () => {
    const listed = [{ pid: 10, ppid: 1, cwd: `/private${ROOT}/work` }];
    expect(escapeesOf(listed, [ROOT], NONE, INIT)).toEqual([]);
    expect(escapeesOf(listed, [ROOT, `/private${ROOT}`], NONE, INIT)).toHaveLength(1);
  });

  it('takes an orphan the subreaper adopted, never a live shell under an ancestor', () => {
    // 1 → 300 (a subreaper, as systemd --user is) → 400 (tmux) → 500 (the executor).
    const listed = [
      { pid: 10, ppid: 300, pgid: 10, cwd: `${ROOT}/work` },
      { pid: 11, ppid: 500, pgid: 11, cwd: `${ROOT}/work` },
      { pid: 12, ppid: 900, pgid: 12, cwd: `${ROOT}/work` },
      // The operator's shells: another pane of the executor's tmux, read with
      // and without its terminal, and one the subreaper started itself.
      { pid: 20, ppid: 400, pgid: 20, cwd: `${ROOT}/work`, terminal: true },
      { pid: 21, ppid: 400, pgid: 21, cwd: `${ROOT}/work` },
      { pid: 22, ppid: 300, pgid: 22, cwd: `${ROOT}/work`, terminal: true },
    ];
    const found = escapeesOf(listed, [ROOT], NONE, new Set([1, 300]));
    expect(found.map((entry) => entry.pid)).toEqual([10]);
  });
});

describe('who adopts an orphan', () => {
  const owned: ChildProcess[] = [];

  afterAll(() => {
    for (const child of owned) child.kill('SIGKILL');
  });

  function sleeper(cwd: string): number {
    const child = spawn('/bin/sleep', ['300'], { cwd, detached: true, stdio: 'ignore' });
    owned.push(child);
    return child.pid ?? 0;
  }

  it('names the process an orphan of this one goes to, never this one or its parent', async () => {
    const adopters = await probeAdopters();
    expect(adopters.has(1)).toBe(true);
    expect(adopters.has(process.pid)).toBe(false);
    const { stdout } = await promisify(execFile)('/bin/sh', [
      '-c',
      'sleep 30 </dev/null >/dev/null 2>&1 & echo $!',
    ]);
    const orphan = Number(stdout.trim());
    const adopted = describeProcess(orphan)?.parentPid;
    process.kill(orphan, 'SIGKILL');
    // `ps` does not run inside a macOS sandbox, and there init adopts anyway.
    if (adopted !== undefined) expect(adopters.has(adopted)).toBe(true);
    expect([...adopters].every((pid) => pid === 1 || pid === adopted)).toBe(true);
  });

  it("spares an operator's shell in the workdir whose parent is an ancestor of the executor", async () => {
    const scratch = await makeScratch(HARNESS_SCRATCH_PREFIX, base);
    const shell = sleeper(scratch);
    const orphan = sleeper(scratch);
    // Read as the table shows them once the run has ended: the shell held by
    // the executor's own parent, the orphan adopted by init.
    const list = () =>
      Promise.resolve([
        { pid: shell, ppid: process.ppid, pgid: shell, cwd: scratch },
        { pid: orphan, ppid: 1, pgid: orphan, cwd: scratch },
      ]);
    expect(await sweepRunWorkdir(scratch, { list })).toEqual([orphan]);
    expect(isRunning(shell), "the operator's shell").toBe(true);
  });
});

describe('reading the process table', () => {
  it('reads lsof field output', () => {
    const text = [
      'p246',
      'g246',
      'R1',
      'fcwd',
      'n/Users/someone',
      'p659',
      'g1',
      'R246',
      'fcwd',
      'n/',
      '',
    ].join('\n');
    expect(parseLsofCwd(text)).toEqual([
      { pid: 246, ppid: 1, pgid: 246, cwd: '/Users/someone' },
      { pid: 659, ppid: 246, pgid: 1, cwd: '/' },
    ]);
  });

  it('reads ps output with spaces in the command', () => {
    const text = '  412     1   412 node -e const a=[]; for(;;){}\n9 0 1 /sbin/launchd\n\n';
    expect(parsePsCommands(text)).toEqual([
      { pid: 412, ppid: 1, pgid: 412, command: 'node -e const a=[]; for(;;){}' },
      { pid: 9, ppid: 0, pgid: 1, command: '/sbin/launchd' },
    ]);
  });
});
