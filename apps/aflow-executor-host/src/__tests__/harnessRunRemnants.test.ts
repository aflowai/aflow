/**
 * Contract: a harness run leaves nothing running once it ends. A process its
 * agent left in the run's group dies with the group, and one that left the
 * group for a session of its own, reparented to init or to a subreaper, is found by the run's
 * scratch directory and ended too. A process that merely sits beside that
 * directory is never touched, nor one inside it whose parent is alive.
 *
 * The sandbox launcher is stood in for, as the handler suites do, by the one
 * spawn path that runs without it. Supervision, the group kill and the sweep
 * are the real ones. Every process here sleeps, so nothing loads the machine.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { SandboxedRunInput, SandboxedRunResult } from '../sandboxedRun.js';

const run = promisify(execFile);
const handed: SandboxedRunInput[] = [];
const bystanders: ChildProcess[] = [];
const besides: string[] = [];

vi.mock('../sandboxedRun.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sandboxedRun.js')>();
  return {
    ...actual,
    sandboxReadiness: () => ({ ready: true, missing: [] }),
    runSandboxed: async (input: SandboxedRunInput): Promise<SandboxedRunResult> => {
      handed.push(input);
      // Beside the run's scratch, sharing its name as a prefix: the sweep must
      // read it as another directory.
      const workdir = input.journalScratchDir;
      if (workdir !== undefined) {
        const beside = `${workdir}-beside`;
        await mkdir(beside, { recursive: true });
        besides.push(beside);
        bystanders.push(
          spawn('/bin/sleep', ['300'], { cwd: beside, detached: true, stdio: 'ignore' }),
        );
        // In the workdir, but held by a parent that is alive: this suite.
        bystanders.push(
          spawn('/bin/sleep', ['300'], { cwd: workdir, detached: true, stdio: 'ignore' }),
        );
      }
      return await actual.runUnconfined(input);
    },
  };
});

const { createHostHarnessHandler } = await import('../handlers/harnessHandlers.js');
// A killed process its adopter has not reaped yet is a zombie, and gone.
const { isRunning: alive } = await import('../orphans.js');

let base: string;
let repo: string;
let pids: string;

/** A killed process is gone once its adopter has reaped it, which takes a moment. */
async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (alive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !alive(pid);
}

async function pidIn(name: string): Promise<number> {
  return Number((await readFile(join(pids, name), 'utf8')).trim());
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'host-harness-remnants-'));
  repo = join(base, 'project');
  pids = join(base, 'pids');
  await mkdir(repo, { recursive: true });
  await mkdir(pids, { recursive: true });
  await run('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  await writeFile(join(repo, 'README.md'), 'readme\n');
  await run('git', ['-C', repo, 'add', '-A']);
  await run('git', [
    '-C',
    repo,
    '-c',
    'user.email=test@example.com',
    '-c',
    'user.name=Test',
    'commit',
    '-q',
    '-m',
    'init',
  ]);
  // The detached child takes a session of its own, so its parent's exit
  // reparents it to init and no group kill reaches it. The background one
  // stays in the run's group, in a directory far from the scratch.
  const detach =
    "const c=require('node:child_process').spawn('/bin/sleep',['300']," +
    "{detached:true,stdio:'ignore'});" +
    "require('node:fs').writeFileSync(process.argv[1],String(c.pid));c.unref()";
  const script = [
    `'${process.execPath}' -e "${detach}" '${join(pids, 'detached')}'`,
    `(cd / && exec /bin/sleep 300) </dev/null >/dev/null 2>&1 &`,
    `echo $! > '${join(pids, 'grouped')}'`,
  ].join('\n');
  await writeFile(
    join(base, 'host-policy.json'),
    JSON.stringify({
      version: 1,
      bindings: [
        {
          id: 'hb',
          root: repo,
          mode: 'readwrite',
          allowsExecution: true,
          singleFile: false,
          spaceId: 'space-test',
        },
      ],
      harnesses: [{ id: 'leaves', executable: '/bin/sh', args: ['-c', script] }],
    }),
  );
});

afterAll(async () => {
  for (const name of ['detached', 'grouped']) {
    const pid = await pidIn(name).catch(() => 0);
    if (pid > 1 && alive(pid)) process.kill(pid, 'SIGKILL');
  }
  for (const bystander of bystanders) bystander.kill('SIGKILL');
  for (const beside of besides) await rm(beside, { recursive: true, force: true });
  await rm(base, { recursive: true, force: true });
});

describe('the end of a harness run', () => {
  it('ends what its agent left running, detached or not, and nothing beside it', async () => {
    const outcome = await createHostHarnessHandler(join(base, 'host-policy.json')).execute({
      operationId: 'host.harness.run',
      spaceId: 'space-test',
      runId: 'run-remnants',
      job: { inputRef: 'inline:x' },
      signal: new AbortController().signal,
      log: { error: () => undefined, warn: () => undefined, info: () => undefined },
      readPayload: () =>
        Promise.resolve({
          bindingId: 'hb',
          harness: 'leaves',
          task: 'Start a process.',
          timeoutMs: 60_000,
        }),
      emitLiveDelta: () => Promise.resolve(),
      writePayload: (kind: string) => Promise.resolve(`inline:${kind}`),
    } as never);

    expect(outcome.status).toBe('SUCCEEDED');
    const workdir = handed[0]?.journalScratchDir;
    expect(workdir).toBeDefined();
    expect(basename(workdir ?? '')).toMatch(/^aflow-harness-/);

    const detached = await pidIn('detached');
    const grouped = await pidIn('grouped');
    expect(detached).toBeGreaterThan(1);
    expect(grouped).toBeGreaterThan(1);
    expect(await goneWithin(detached, 2_000), 'the detached child').toBe(true);
    expect(await goneWithin(grouped, 2_000), 'the grouped child').toBe(true);

    const [beside, held] = bystanders.map((bystander) => bystander.pid ?? 0);
    expect(alive(beside ?? 0), 'the process beside the scratch').toBe(true);
    expect(alive(held ?? 0), 'the process in the scratch whose parent is alive').toBe(true);
  }, 60_000);
});
