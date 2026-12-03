/**
 * Contract: a harness that ends without a usable result is reported in its own
 * words. A usage or rate limit fails as `rate_limit` and carries the time the
 * harness named, so the agent waits or reports instead of rewriting its call.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { toAgentToolError, type AflowError } from '@aflow/schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createHarnessEventReader, type HarnessStreamError } from '../harnessEvents.js';
import {
  harnessExitError,
  harnessRateLimited,
  lastErrorLine,
  readHarnessExit,
  readSessionLogError,
  type HarnessExitReport,
} from '../harnessExit.js';

const NO_RESULT = 'no result file was written at `.aflow/result.json`';
// 20:09 on the machine's own clock, which is the clock a harness words its reset in.
const NOW = new Date(2026, 11, 2, 20, 9, 0, 0).getTime();

function errorFor(report: HarnessExitReport, problem = NO_RESULT): AflowError {
  return harnessExitError({
    problem,
    exitCode: 1,
    timedOut: false,
    report,
    details: { filesChanged: 0, stderr: 'the run’s own output' },
    scrub: (text) => text.replaceAll('sk-secret', '[redacted]'),
  });
}

function streamOf(
  format: 'claude-stream-json' | 'codex-jsonl',
  events: unknown[],
): HarnessStreamError | undefined {
  const reader = createHarnessEventReader(format, () => undefined, 0);
  reader.push(events.map((event) => JSON.stringify(event)).join('\n'));
  reader.flush();
  return reader.error();
}

describe('a harness that hit a 429', () => {
  const CLAUDE_429 =
    "API Error: Request rejected (429) · This request would exceed your account's rate limit";

  it('fails as rate_limit with its last error line, and asks for no argument change', () => {
    const report = readHarnessExit({
      stderr: `[Sandbox Linux] applied\nstarting\n${CLAUDE_429}\n`,
      stdout: '',
      now: NOW,
    });
    expect(report.rateLimited).toBe(true);
    expect(report.line).toBe(CLAUDE_429);

    const error = errorFor(report);
    expect(error.classification).toBe('rate_limit');
    expect(error.code).toBe('RATE_LIMIT_EXCEEDED');
    // The platform does not spend further runs against a limit on its own.
    expect(error.retryable).toBe(false);
    expect(error.message).toContain(CLAUDE_429);
    expect(error.message).toContain('Changing the arguments does not help');
    expect(error.message).toContain('report the limit to the operator');
    expect(error.message).not.toMatch(/correct the arguments/i);
    expect(error.message.length).toBeLessThanOrEqual(1000);

    const agent = toAgentToolError(error);
    expect(agent.error).toBe('rate_limit');
    expect(agent.message).toContain('Request rejected (429)');
    expect(agent.details?.['harnessError']).toBe(CLAUDE_429);
  });

  it("reads the refusal out of Claude Code's event stream", () => {
    const stream = streamOf('claude-stream-json', [
      { type: 'system', subtype: 'init', model: 'claude-opus' },
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: CLAUDE_429 }] },
        error: 'rate_limit',
      },
      { type: 'result', is_error: true, result: CLAUDE_429 },
    ]);
    expect(stream).toEqual({ text: CLAUDE_429, rateLimited: true });
    const report = readHarnessExit({ stream, stderr: '', stdout: '', now: NOW });
    expect(errorFor(report).classification).toBe('rate_limit');
  });

  it('takes the reset of a refused rate-limit event as the retry time', () => {
    const resetsAt = Math.floor(NOW / 1000) + 3600;
    const stream = streamOf('claude-stream-json', [
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' },
      },
      { type: 'result', is_error: true, result: 'Session limit reached' },
    ]);
    const report = readHarnessExit({ stream, stderr: '', stdout: '', now: NOW });
    expect(report.rateLimited).toBe(true);
    expect(report.retryAfter?.at).toBe(new Date(resetsAt * 1000).toISOString());
    expect(report.retryAfterMs).toBe(resetsAt * 1000 - NOW);
    expect(errorFor(report).retryAfterMs).toBe(3_600_000);
  });
});

describe('a harness that names when to try again', () => {
  it('excludes credentials from retry metadata while retaining the reset time', () => {
    const report = readHarnessExit({
      sessionLog: {
        text: 'Usage limit reached. Retry in 2 hours token=sk-secret',
        rateLimited: true,
      },
      stderr: '',
      stdout: '',
      now: NOW,
    });
    expect(report.retryAfter).toEqual({ at: new Date(NOW + 7_200_000).toISOString() });
    expect(JSON.stringify(errorFor(report))).not.toContain('sk-secret');
  });

  it('clears a refusal after a successful assistant reply', () => {
    const stream = streamOf('claude-stream-json', [
      {
        type: 'assistant',
        error: 'rate_limit',
        message: { content: [{ type: 'text', text: 'Usage limit reached' }] },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Resumed' }] } },
      { type: 'result', is_error: true, result: 'Invalid result' },
    ]);
    expect(readHarnessExit({ stream, stderr: '', stdout: '' }).rateLimited).toBe(false);
  });
  const CODEX_LIMIT =
    "You've hit your usage limit. Upgrade to Pro (https://openai.com/chatgpt/pricing) " +
    'or try again at 9:29 PM.';

  it('retains a usage-limit refusal when a later error is generic', () => {
    const stream = streamOf('codex-jsonl', [
      { type: 'error', message: CODEX_LIMIT },
      { type: 'turn.failed', error: { message: 'The session failed' } },
    ]);
    const report = readHarnessExit({ stream, stderr: '', stdout: '', now: NOW });
    expect(report.rateLimited).toBe(true);
    expect(errorFor(report).classification).toBe('rate_limit');
    expect(report.line).toContain(CODEX_LIMIT);
  });

  it('surfaces the time as retry-after metadata', () => {
    const stream = streamOf('codex-jsonl', [
      { type: 'thread.started', thread_id: 't_1' },
      { type: 'error', message: CODEX_LIMIT },
      { type: 'turn.failed', error: { message: CODEX_LIMIT } },
    ]);
    const report = readHarnessExit({ stream, stderr: '', stdout: '', now: NOW });
    const at = new Date(2026, 11, 2, 21, 29, 0, 0);
    expect(report).toEqual({
      line: CODEX_LIMIT,
      rateLimited: true,
      retryAfter: { said: '9:29 PM', at: at.toISOString() },
      retryAfterMs: at.getTime() - NOW,
    });

    const error = errorFor(report);
    expect(error.classification).toBe('rate_limit');
    expect(error.retryAfterMs).toBe(80 * 60_000);
    expect(error.message).toContain('It names 9:29 PM as the time to try again.');
    // Ahead of the work, so the bounded copy an agent reads keeps it.
    expect(Object.keys(error.details as Record<string, unknown>).slice(0, 2)).toEqual([
      'retryAfter',
      'harnessError',
    ]);
    expect(toAgentToolError(error).details?.['retryAfter']).toEqual({
      said: '9:29 PM',
      at: at.toISOString(),
    });
  });

  it('reads a time already past today as tomorrow', () => {
    const report = readHarnessExit({
      stderr: 'Error: usage limit reached, try again at 8:00 AM.',
      stdout: '',
      now: NOW,
    });
    expect(report.retryAfter?.at).toBe(new Date(2026, 11, 3, 8, 0, 0, 0).toISOString());
  });

  it('reads a span', () => {
    const report = readHarnessExit({
      stderr: 'Rate limit exceeded. Try again in 2 hours 5 minutes.',
      stdout: '',
      now: NOW,
    });
    expect(report.retryAfter?.said).toBe('2 hours 5 minutes');
    expect(report.retryAfterMs).toBe(125 * 60_000);
  });

  it('keeps a time it cannot read as an instant in the harness’s words', () => {
    const report = readHarnessExit({
      stderr: "You've hit your weekly limit · resets Dec 9",
      stdout: '',
      now: NOW,
    });
    expect(report.retryAfter).toEqual({ said: 'Dec 9' });
    expect(report.retryAfterMs).toBeUndefined();
  });
});

describe('a genuine result problem', () => {
  it('still fails as validation, with the last error line beside it', () => {
    const report = readHarnessExit({
      stderr: 'Error: Cannot find module ./build\n',
      stdout: '',
      now: NOW,
    });
    expect(report.rateLimited).toBe(false);
    const error = errorFor(
      report,
      'the JSON at `.aflow/result.json` does not match the schema: (root) must have required property',
    );
    expect(error.classification).toBe('validation');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('does not match the schema');
    expect(error.message).toContain('Its last error was "Error: Cannot find module ./build".');
    expect(error.retryAfterMs).toBeUndefined();
    expect((error.details as Record<string, unknown>)['retryAfter']).toBeUndefined();
  });

  it('does not read a limit into an ordinary error stream', () => {
    const stream = streamOf('codex-jsonl', [
      { type: 'turn.failed', error: { message: 'stream disconnected before completion' } },
    ]);
    const report = readHarnessExit({ stream, stderr: '', stdout: '', now: NOW });
    expect(report).toEqual({ line: 'stream disconnected before completion', rateLimited: false });
    expect(errorFor(report).classification).toBe('validation');
  });

  it('does not classify a diagnostic mentioning a rate limit as a refusal', async () => {
    const sources = {
      stderr: 'Warning: rate limit settings are configured\nError: Cannot find module ./build',
      stdout: '',
    };
    expect(readHarnessExit(sources).rateLimited).toBe(false);
    expect(await harnessRateLimited(sources, undefined, undefined)).toBe(false);
  });
});

describe('a harness that printed nothing readable', () => {
  it('keeps the generic message and says it left no error line', () => {
    const report = readHarnessExit({
      stderr: '\n\n',
      stdout: '{"type":"system","subtype":"init"}\n',
      now: NOW,
    });
    expect(report).toEqual({ rateLimited: false });
    const error = errorFor(report);
    expect(error.classification).toBe('validation');
    expect(error.message).toBe(
      'The harness ended without a usable result: no result file was written at ' +
        '`.aflow/result.json`. It exited 1. It left no error line in its output. Console ' +
        'output is diagnostics, not the result. What it changed is on this error.',
    );
    expect((error.details as Record<string, unknown>)['harnessError']).toBeUndefined();
  });

  it('scrubs a credential out of the line it carries', () => {
    const report = readHarnessExit({
      stderr: 'Error: invalid key sk-secret',
      stdout: '',
      now: NOW,
    });
    const error = errorFor(report);
    expect(error.message).not.toContain('sk-secret');
    expect((error.details as Record<string, unknown>)['harnessError']).toBe(
      'Error: invalid key [redacted]',
    );
  });
});

describe('the last error line of a stream', () => {
  it('prefers a limit over a later ordinary error, and skips events', () => {
    expect(lastErrorLine('Error: 429 Too Many Requests\nError: exiting\n{"type":"result"}\n')).toBe(
      'Error: 429 Too Many Requests',
    );
  });

  it('finds nothing in narration', () => {
    expect(lastErrorLine('Reading files\nDone thinking\n')).toBeUndefined();
  });
});

describe("Claude Code's session log", () => {
  let configDir: string;
  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'aflow-harness-exit-'));
  });
  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  async function writeLog(entries: unknown[]): Promise<void> {
    const folder = join(configDir, 'projects', '-private-tmp-work');
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, 'conv-1.jsonl'),
      entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
      'utf8',
    );
  }

  it('reports the refusal a run with no stream output recorded there', async () => {
    const resetsAt = Math.floor(NOW / 1000) + 600;
    await writeLog([
      { type: 'user', message: { content: 'Fix it.' } },
      {
        type: 'assistant',
        isApiErrorMessage: true,
        error: 'rate_limit',
        apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt } },
        message: { content: [{ type: 'text', text: 'Session limit reached ∙ resets 8:19pm' }] },
      },
    ]);
    const sessionLog = await readSessionLogError(configDir, 'conv-1');
    expect(await harnessRateLimited({ stderr: '', stdout: '' }, configDir, 'conv-1')).toBe(true);
    expect(sessionLog).toEqual({
      text: 'Session limit reached ∙ resets 8:19pm',
      rateLimited: true,
      resetsAtMs: resetsAt * 1000,
    });
    const report = readHarnessExit({ sessionLog, stderr: '', stdout: '', now: NOW });
    expect(report.retryAfter).toEqual({
      said: '8:19pm',
      at: new Date(resetsAt * 1000).toISOString(),
    });
  });

  it('treats a refusal a later reply went past as over', async () => {
    await writeLog([
      {
        type: 'assistant',
        isApiErrorMessage: true,
        error: 'rate_limit',
        message: { content: [{ type: 'text', text: 'API Error: 429' }] },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
    ]);
    expect(await readSessionLogError(configDir, 'conv-1')).toBeUndefined();
  });

  it('reads nothing where there is no log', async () => {
    expect(await readSessionLogError(configDir, 'conv-missing')).toBeUndefined();
    expect(await readSessionLogError(undefined, 'conv-1')).toBeUndefined();
  });
});
