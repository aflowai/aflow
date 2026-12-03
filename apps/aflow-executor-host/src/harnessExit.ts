/**
 * Why a harness ended without a usable result, in the harness's own words.
 *
 * A harness that exits early has almost always said why: Claude Code in its
 * event stream and its session log, Codex in its event stream, any harness on
 * standard error. Reporting only that no result file was written hides that
 * sentence from the agent that commissioned the run. Classed as validation,
 * it also tells the agent to change its arguments when a usage limit refused
 * the request and the same call succeeds once the limit lifts.
 */
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { rateLimitError, validationError } from '@aflow/executor-runtime';
import type { AflowError } from '@aflow/schemas';

import { messageTextOf, resetTimeOf, type HarnessStreamError } from './harnessEvents.js';

/** One line an agent reads in an error message, not a log. */
const LINE_MAX = 300;
/** How far back from the end of a stream a last error is looked for. */
const TAIL_LINES = 40;
/** How much of a session log's end is read for its last refused request. */
const SESSION_LOG_TAIL_BYTES = 256 * 1024;

const RATE_LIMIT_PATTERNS: readonly RegExp[] = [
  /\b(?:rate[\s_-]?|usage |session |weekly |spend |credit |5-hour |five-hour |hourly |daily |monthly )limit\b\s*(?:has been |was |is )?(?:reached|exceeded|exhausted)/i,
  /\b(?:hit|reached|exceeded|exhausted) (?:your |the )?(?:rate[\s_-]?|usage |session |weekly |spend |credit |5-hour |five-hour |hourly |daily |monthly )limit\b/i,
  /\btoo many requests\b/i,
  /\(429\)|\b(?:status|code|error|http)\W{0,3}429\b|\b429 too many/i,
  /\bquota (?:exceeded|exhausted)|exceeded (?:your|the) (?:current )?quota/i,
];

const ERROR_HINT =
  /\b(?:error|fail(?:ed|ure)?|limit|denied|refused|rejected|unauthori[sz]ed|forbidden|invalid|cannot|can't|unable|not logged in|log ?in|quota|exceed(?:ed|s)?|exception|fatal)\b/i;

export function isRateLimitText(text: string): boolean {
  return RATE_LIMIT_PATTERNS.some((pattern) => pattern.test(text));
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= LINE_MAX ? flat : `${flat.slice(0, LINE_MAX - 1)}…`;
}

/**
 * The last line of a stream that reads as an error. A line that is a JSON
 * object is an event the stream reader has already read, not a sentence.
 */
export function lastErrorLine(text: string): string | undefined {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('{'))
    .slice(-TAIL_LINES)
    .reverse();
  return lines.find(isRateLimitText) ?? lines.find((line) => ERROR_HINT.test(line));
}

export interface HarnessRetryAfter {
  /** The time as the harness wrote it. */
  readonly said?: string;
  /** The same time as an instant, where it could be read as one. */
  readonly at?: string;
}

export interface HarnessExitReport {
  /** The harness's last error, as it worded it. */
  readonly line?: string;
  /** A usage or rate limit refused the harness's requests. */
  readonly rateLimited: boolean;
  readonly retryAfter?: HarnessRetryAfter;
  /** Milliseconds from now until the limit lifts, where that is known. */
  readonly retryAfterMs?: number;
}

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** "2 hours 5 minutes", "45s", "1 day": a span, in milliseconds. */
function spanMs(text: string): number | undefined {
  let total = 0;
  let matched = false;
  for (const part of text.matchAll(
    /(\d+(?:\.\d+)?)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b/gi,
  )) {
    const unit = UNIT_MS[(part[2] ?? '').charAt(0).toLowerCase()];
    if (unit === undefined) continue;
    total += Number(part[1]) * unit;
    matched = true;
  }
  return matched ? total : undefined;
}

/**
 * "9:29 PM", "9pm", "21:29": the next time the machine's clock reads it. A
 * harness on the operator's machine words its reset in that machine's local
 * time, which is the time this executor runs in.
 */
function nextClockTime(text: string, now: number): number | undefined {
  const clock = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?$/i.exec(
    text.replace(/\s*\([^)]*\)\s*$/, '').trim(),
  );
  if (clock === null) return undefined;
  let hours = Number(clock[1]);
  const minutes = clock[2] === undefined ? 0 : Number(clock[2]);
  const meridiem = clock[3]?.toLowerCase();
  if (meridiem === undefined && clock[2] === undefined) return undefined;
  if (minutes > 59 || hours > (meridiem === undefined ? 23 : 12)) return undefined;
  if (meridiem === 'p' && hours < 12) hours += 12;
  if (meridiem === 'a' && hours === 12) hours = 0;
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** The time a harness says to try again, in its own words and as an instant. */
export function retryAfterOf(
  text: string,
  now: number,
): { said?: string; atMs?: number } | undefined {
  const seconds = /\bretry[- ]after\W{0,3}(\d+)\b/i.exec(text);
  if (seconds?.[1] !== undefined) {
    return { said: `${seconds[1]} seconds`, atMs: now + Number(seconds[1]) * 1000 };
  }
  // Claude Code's older wording: "Claude AI usage limit reached|1733000000".
  // It names no time a person reads, so only the instant is kept.
  const epoch = /limit reached\|(\d{10,13})\b/i.exec(text);
  if (epoch?.[1] !== undefined) {
    const atMs = resetTimeOf({ resetsAt: Number(epoch[1]) });
    if (atMs !== undefined) return { atMs };
  }
  const relative = /\b(?:try again|retry|resets?) in ([^.!;\n·∙|]+)/i.exec(text);
  if (relative?.[1] !== undefined) {
    const span = spanMs(relative[1]);
    const said = relative[1].trim();
    return span === undefined ? { said } : { said, atMs: now + span };
  }
  const absolute = /\b(?:try again|retry) (?:at|after) ([^!;\n·∙|]+?)\s*(?:[.!;]\s|[.!;]?$)/i.exec(
    text,
  );
  const reset = /\bresets?(?: at)? ([^.!;\n·∙|]+)/i.exec(text);
  const said = (absolute?.[1] ?? reset?.[1])?.trim();
  if (said === undefined || said === '') return undefined;
  const atMs = nextClockTime(said, now);
  return atMs === undefined ? { said } : { said, atMs };
}

export interface HarnessExitSources {
  /** What the harness's event stream reported, last turn. */
  readonly stream?: HarnessStreamError | undefined;
  /** What the harness's own session log recorded, where it keeps one. */
  readonly sessionLog?: HarnessStreamError | undefined;
  readonly stderr: string;
  readonly stdout: string;
  readonly now?: number;
}

/** The harness's last error and whether a usage or rate limit was behind it. */
export function readHarnessExit(sources: HarnessExitSources): HarnessExitReport {
  const now = sources.now ?? Date.now();
  const said = [
    sources.stream?.text,
    sources.sessionLog?.text,
    lastErrorLine(sources.stderr),
    lastErrorLine(sources.stdout),
  ]
    .filter((text): text is string => text !== undefined && text.trim() !== '')
    .map(oneLine);
  const limitLine = said.find(isRateLimitText);
  const rateLimited =
    limitLine !== undefined ||
    sources.stream?.rateLimited === true ||
    sources.sessionLog?.rateLimited === true;
  const line = limitLine ?? said[0];
  if (!rateLimited) return { ...(line !== undefined ? { line } : {}), rateLimited };

  const resetsAtMs = sources.stream?.resetsAtMs ?? sources.sessionLog?.resetsAtMs;
  const named = said.map((text) => retryAfterOf(text, now)).find((found) => found !== undefined);
  const atMs = resetsAtMs ?? named?.atMs;
  const safeSaid =
    named?.said !== undefined &&
    /^(?:\d+|\s|[:,./()-]|am|pm|utc|gmt|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)+$/i.test(
      named.said,
    )
      ? named.said
      : undefined;
  const retryAfter: HarnessRetryAfter | undefined =
    safeSaid === undefined && atMs === undefined
      ? undefined
      : {
          ...(safeSaid !== undefined ? { said: safeSaid } : {}),
          ...(atMs !== undefined ? { at: new Date(atMs).toISOString() } : {}),
        };
  return {
    ...(line !== undefined ? { line } : {}),
    rateLimited,
    ...(retryAfter !== undefined ? { retryAfter } : {}),
    ...(atMs !== undefined ? { retryAfterMs: Math.max(0, atMs - now) } : {}),
  };
}

/**
 * The last request Claude Code's session log records as refused, from
 * `<configDir>/projects/<folder>/<conversation>.jsonl`. A refusal followed by
 * a reply that went through is over, so the scan stops at the first ordinary
 * reply from the end.
 */
export async function readSessionLogError(
  configDir: string | undefined,
  conversationId: string | undefined,
): Promise<HarnessStreamError | undefined> {
  if (configDir === undefined || conversationId === undefined) return undefined;
  const projects = join(configDir, 'projects');
  const folders = await readdir(projects).catch(() => [] as string[]);
  for (const folder of folders) {
    const text = await readTail(join(projects, folder, `${conversationId}.jsonl`));
    if (text === undefined) continue;
    for (const line of text.split('\n').reverse()) {
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (record['type'] !== 'assistant') continue;
      const failed = record['error'];
      if (record['isApiErrorMessage'] !== true && typeof failed !== 'string') return undefined;
      const text = messageTextOf(record['message']);
      const params = record['apiErrorParams'];
      const resetsAtMs =
        typeof params === 'object' && params !== null
          ? resetTimeOf((params as Record<string, unknown>)['rate_limit_info'])
          : undefined;
      return {
        ...(text !== undefined ? { text } : {}),
        rateLimited: failed === 'rate_limit',
        ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
      };
    }
    return undefined;
  }
  return undefined;
}

export async function harnessRateLimited(
  sources: HarnessExitSources,
  configDir: string | undefined,
  conversationId: string | undefined,
): Promise<boolean> {
  const sessionLog = await readSessionLogError(configDir, conversationId);
  return readHarnessExit({ ...sources, sessionLog }).rateLimited;
}

async function readTail(path: string): Promise<string | undefined> {
  const file = await open(path, 'r').catch(() => undefined);
  if (file === undefined) return undefined;
  try {
    const { size } = await file.stat();
    const length = Math.min(size, SESSION_LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await file.close();
  }
}

export interface HarnessExitErrorInput {
  /** Why the result is not usable. */
  readonly problem: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly report: HarnessExitReport;
  /** The run's work, carried on the error after the cause. */
  readonly details: Record<string, unknown>;
  /** Takes every credential out of the text it is given. */
  readonly scrub: (text: string) => string;
}

/** The error a run that ended without a usable result fails with. */
export function harnessExitError(input: HarnessExitErrorInput): AflowError {
  const { report, scrub } = input;
  const exited =
    `It exited ${input.exitCode === null ? 'without a code' : String(input.exitCode)}` +
    (input.timedOut ? ' after its time ran out' : '');
  const line = report.line === undefined ? undefined : scrub(report.line);
  // First, so the bounded copy an agent reads keeps them ahead of the work.
  const cause = {
    ...(report.retryAfter !== undefined ? { retryAfter: report.retryAfter } : {}),
    ...(line !== undefined ? { harnessError: line } : {}),
  };
  const details = { ...cause, ...input.details };
  if (report.rateLimited) {
    const when =
      report.retryAfter?.said !== undefined
        ? ` It names ${report.retryAfter.said} as the time to try again.`
        : report.retryAfter?.at !== undefined
          ? ' Its limit lifts at the time in details.retryAfter.'
          : '';
    return rateLimitError(
      scrub(
        `The harness stopped on a usage or rate limit` +
          `${line !== undefined ? `: "${line}"` : ''}. ${exited} without a usable result.` +
          `${when} Changing the arguments does not help. Run it again once the limit lifts, ` +
          'or report the limit to the operator. What it changed is on this error.',
      ),
      {
        // Not retried by the platform: a limit like this lifts in hours, and
        // each automatic attempt would spend a harness run to hit it again.
        retryable: false,
        ...(report.retryAfterMs !== undefined ? { retryAfterMs: report.retryAfterMs } : {}),
        details,
      },
    );
  }
  return validationError(
    scrub(
      `The harness ended without a usable result: ${input.problem}. ${exited}. ` +
        (line !== undefined
          ? `Its last error was "${line}". `
          : 'It left no error line in its output. ') +
        'Console output is diagnostics, not the result. What it changed is on this error.',
    ),
    details,
  );
}
