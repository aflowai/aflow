import { spawn } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  heavyJobSlots,
  slotFileName,
  STALE_UNREAD_MS,
  workersPerHeavyJob,
} from './heavy-job-gate.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const gateScript = path.join(scriptsDir, 'heavy-job-gate.mjs');
const runnerScript = path.join(scriptsDir, 'test-runner.mjs');

/**
 * The protocol as another repository keeps it, written apart from the gate
 * and importing nothing from it, as the planner's `tools/gate.mjs` does. It
 * takes a slot and holds it until SIGTERM (`hold`), or takes one and frees it
 * at once (`try`), and exits 3 naming the owners where every slot is taken.
 */
const PLAIN_SCRIPT = `
import { linkSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const STALE_UNREAD_MS = ${String(STALE_UNREAD_MS)};
const slots = Number(process.env.HEAVY_JOB_SLOTS || 2);
const gone = (pid) => {
  try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
};
function take() {
  const held = [];
  for (let n = 1; n <= slots; n++) {
    const file = join(tmpdir(), 'heavy-job-slot-' + n + '.lock');
    const aside = file + '.' + process.pid + '.new';
    writeFileSync(aside, JSON.stringify({ pid: process.pid }));
    try { linkSync(aside, file); unlinkSync(aside); return { file }; }
    catch (error) { unlinkSync(aside); if (error.code !== 'EEXIST') throw error; }
    let pid;
    try { pid = JSON.parse(readFileSync(file, 'utf8')).pid; } catch {}
    const stale = Number.isInteger(pid) ? gone(pid) : Date.now() - statSync(file).mtimeMs > STALE_UNREAD_MS;
    if (stale) {
      renameSync(file, file + '.' + process.pid + '.stale');
      unlinkSync(file + '.' + process.pid + '.stale');
      n--;
      continue;
    }
    held.push(pid);
  }
  return { held };
}
const taken = take();
if (taken.file === undefined) { console.log('TAKEN ' + taken.held.join(',')); process.exit(3); }
console.log('TOOK ' + taken.file);
if (process.argv.includes('try')) { unlinkSync(taken.file); process.exit(0); }
process.on('SIGTERM', () => { unlinkSync(taken.file); process.exit(0); });
setInterval(() => {}, 1000);
`;

const directories = [];
const children = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function slotDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), 'heavy-job-gate-test-'));
  directories.push(directory);
  return directory;
}

/** An environment with the temp directory at `directory` and no slot of the test run's own. */
function gateEnv(directory, extra = {}) {
  const env = { ...process.env, TMPDIR: directory, PHOENIX_ALLOW_UNSUPPORTED_NODE: '1' };
  delete env['HEAVY_JOB_SLOT'];
  delete env['HEAVY_JOB_SLOTS'];
  delete env['PHOENIX_TEST_WORKERS'];
  // The test runner started here runs a Vitest of its own, which must not
  // read itself as a worker of the one running this file.
  for (const name of Object.keys(env)) if (name.startsWith('VITEST')) delete env[name];
  return { ...env, ...extra };
}

function start(args, env) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let output = '';
  child.stdout.on('data', (chunk) => (output += String(chunk)));
  child.stderr.on('data', (chunk) => (output += String(chunk)));
  const exited = new Promise((resolve) =>
    child.once('close', (code) => {
      resolve(code);
    }),
  );
  return {
    child,
    exited,
    output: () => output,
    waitFor: async (text, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!output.includes(text)) {
        if (Date.now() > deadline) throw new Error(`no "${text}" in: ${output}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
  };
}

const gate = (env, ...command) => start([gateScript, ...command], env);
const plain = (env, mode) => start(['--input-type=module', '-e', PLAIN_SCRIPT, mode], env);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function deadPid() {
  const child = start(['-e', ''], process.env);
  await child.exited;
  return child.child.pid;
}

describe('the slot count and the workers per run', () => {
  it('reads HEAVY_JOB_SLOTS as a whole number of at least 1, default 2', () => {
    expect(heavyJobSlots({})).toEqual({ slots: 2 });
    expect(heavyJobSlots({ HEAVY_JOB_SLOTS: '3' })).toEqual({ slots: 3 });
    for (const raw of ['0', '-1', '1.5', 'two']) {
      const read = heavyJobSlots({ HEAVY_JOB_SLOTS: raw });
      expect(read.slots).toBe(2);
      expect(read.problem).toContain(raw);
    }
  });

  it('shares the cores evenly between the slots, one worker at least', () => {
    expect(workersPerHeavyJob(8, 2)).toBe(4);
    expect(workersPerHeavyJob(8, 3)).toBe(2);
    expect(workersPerHeavyJob(1, 2)).toBe(1);
  });
});

describe('the heavy-job gate', () => {
  it('takes slot 1 alone, prints nothing and passes the exit code through', async () => {
    const directory = await slotDirectory();
    const job = gate(
      gateEnv(directory),
      process.execPath,
      '-e',
      'const fs = require("node:fs"); const slot = process.env.HEAVY_JOB_SLOT;' +
        'process.stdout.write(slot + " " + JSON.parse(fs.readFileSync(slot, "utf8")).pid);' +
        'process.exit(7)',
    );
    expect(await job.exited).toBe(7);
    const slot = path.join(directory, slotFileName(1));
    expect(job.output()).toBe(`${slot} ${String(job.child.pid)}`);
    expect(existsSync(slot)).toBe(false);
  });

  it('makes a third job wait, says once behind what, and runs it when a slot frees', async () => {
    const directory = await slotDirectory();
    const env = gateEnv(directory);
    const first = plain(env, 'hold');
    await first.waitFor('TOOK');
    const second = plain(env, 'hold');
    await second.waitFor('TOOK');

    const third = gate(env, process.execPath, '-e', 'console.log("RAN")');
    await third.waitFor(
      `gate: all 2 heavy-job slots are taken (pids ${String(first.child.pid)}, ` +
        `${String(second.child.pid)}); waiting for one to free`,
    );
    await sleep(1_500);
    expect(third.output()).not.toContain('RAN');

    first.child.kill('SIGTERM');
    expect(await third.exited).toBe(0);
    expect(third.output()).toContain('RAN');
    expect(third.output().match(/waiting for one to free/g)).toHaveLength(1);
  }, 20_000);

  it('reclaims a slot whose owner is gone', async () => {
    const directory = await slotDirectory();
    writeFileSync(path.join(directory, slotFileName(1)), JSON.stringify({ pid: await deadPid() }));
    const job = gate(gateEnv(directory, { HEAVY_JOB_SLOTS: '1' }), process.execPath, '-e', '');
    expect(await job.exited).toBe(0);
    expect(job.output()).toBe('');
  });

  it('reclaims a file with no readable pid only once it is old', async () => {
    const directory = await slotDirectory();
    const slot = path.join(directory, slotFileName(1));
    const env = gateEnv(directory, { HEAVY_JOB_SLOTS: '1' });

    writeFileSync(slot, 'not json');
    const fresh = gate(env, process.execPath, '-e', '');
    await fresh.waitFor('(pids unknown); waiting for one to free');
    fresh.child.kill('SIGKILL');

    const old = (Date.now() - STALE_UNREAD_MS - 1_000) / 1_000;
    utimesSync(slot, old, old);
    const job = gate(env, process.execPath, '-e', '');
    expect(await job.exited).toBe(0);
    expect(job.output()).toBe('');
  });

  it('runs a gated command nested in a held slot at once, in that slot', async () => {
    const directory = await slotDirectory();
    const env = gateEnv(directory, { HEAVY_JOB_SLOTS: '1' });
    const job = gate(
      env,
      process.execPath,
      gateScript,
      process.execPath,
      '-e',
      'console.log("INNER " + process.env.HEAVY_JOB_SLOT)',
    );
    expect(await job.exited).toBe(0);
    expect(job.output()).toBe(`INNER ${path.join(directory, slotFileName(1))}\n`);
  });

  it('says in one line that it cannot write the temp directory and runs ungated', async () => {
    const directory = path.join(await slotDirectory(), 'missing');
    const job = gate(gateEnv(directory), process.execPath, '-e', 'console.log("RAN")');
    expect(await job.exited).toBe(0);
    expect(job.output()).toBe(
      `gate: cannot write the temp directory ${directory} (ENOENT); running ungated\nRAN\n`,
    );
  });
});

describe('the slots shared with another implementation of the protocol', () => {
  it('holds the test runner behind a slot a plain script took', async () => {
    const directory = await slotDirectory();
    const env = gateEnv(directory, { HEAVY_JOB_SLOTS: '1' });
    const holder = plain(env, 'hold');
    await holder.waitFor('TOOK');

    const runner = start([runnerScript, 'file', 'scripts/no-such-file.test.mjs'], env);
    await runner.waitFor(
      `gate: all 1 heavy-job slots are taken (pids ${String(holder.child.pid)}); waiting for one to free`,
    );
    await sleep(1_500);
    expect(runner.output()).not.toContain('[phoenix:test] Finished');
    runner.child.kill('SIGKILL');
  }, 20_000);

  it('holds a plain script behind a slot the test runner took', async () => {
    const directory = await slotDirectory();
    const env = gateEnv(directory, { HEAVY_JOB_SLOTS: '1' });
    const slot = path.join(directory, slotFileName(1));
    const runner = start([runnerScript, 'file', 'scripts/no-such-file.test.mjs'], env);

    const deadline = Date.now() + 10_000;
    while (!existsSync(slot)) {
      if (Date.now() > deadline) throw new Error(`the runner took no slot: ${runner.output()}`);
      await sleep(10);
    }
    expect(JSON.parse(readFileSync(slot, 'utf8')).pid).toBe(runner.child.pid);
    const blocked = plain(env, 'try');
    expect(await blocked.exited).toBe(3);
    expect(blocked.output()).toBe(`TAKEN ${String(runner.child.pid)}\n`);

    await runner.exited;
    const after = plain(env, 'try');
    expect(await after.exited).toBe(0);
  }, 30_000);
});
