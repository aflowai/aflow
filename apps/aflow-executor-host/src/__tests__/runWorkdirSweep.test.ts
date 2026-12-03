/**
 * Contract: the sweep after a harness run names one directory, the run's own
 * scratch, and matches a process only by that exact path. A directory the
 * executor did not make for a harness run is never swept, whatever lists it.
 *
 * Nothing here signals a real process: the refusals return before listing, and
 * the matching is read from the pure functions the sweep is built from.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { makeScratch } from '../executorScratch.js';
import { HARNESS_SCRATCH_PREFIX } from '../harnessSessions.js';
import {
  escapeesOf,
  isWithin,
  namesPath,
  parseLsofCwd,
  parsePsCommands,
  sweepRunWorkdir,
} from '../orphans.js';

const NONE = { pids: new Set<number>(), groups: new Set<number>() };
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

  it('spares the processes and groups the executor holds, and init', () => {
    const listed = [
      { pid: 1, cwd: `${ROOT}/work` },
      { pid: 10, pgid: 10, cwd: `${ROOT}/work` },
      { pid: 11, pgid: 20, cwd: `${ROOT}/work/preview-tree` },
      { pid: 20, pgid: 20, cwd: `${ROOT}/preview` },
      { pid: 30, pgid: 30, command: `node ${ROOT}/work/burn.js` },
      { pid: 40, pgid: 40, cwd: '/Users/someone', command: 'vim /tmp/aflow-harness-abcd/x' },
      { pid: 50, pgid: 50 },
      { pid: 60, pgid: 60, cwd: `${ROOT}/agent` },
    ];
    const found = escapeesOf(listed, [ROOT], { pids: new Set([60]), groups: new Set([20]) });
    expect(found.map((entry) => entry.pid)).toEqual([10, 30]);
  });

  it('matches either spelling of the temp root', () => {
    const listed = [{ pid: 10, cwd: `/private${ROOT}/work` }];
    expect(escapeesOf(listed, [ROOT], NONE)).toEqual([]);
    expect(escapeesOf(listed, [ROOT, `/private${ROOT}`], NONE)).toHaveLength(1);
  });
});

describe('reading the process table', () => {
  it('reads lsof field output', () => {
    const text = ['p246', 'g246', 'fcwd', 'n/Users/x', 'p659', 'g1', 'fcwd', 'n/', ''].join('\n');
    expect(parseLsofCwd(text)).toEqual([
      { pid: 246, pgid: 246, cwd: '/Users/x' },
      { pid: 659, pgid: 1, cwd: '/' },
    ]);
  });

  it('reads ps output with spaces in the command', () => {
    const text = '  412   412 node -e const a=[]; for(;;){}\n9 1 /sbin/launchd\n\n';
    expect(parsePsCommands(text)).toEqual([
      { pid: 412, pgid: 412, command: 'node -e const a=[]; for(;;){}' },
      { pid: 9, pgid: 1, command: '/sbin/launchd' },
    ]);
  });
});
