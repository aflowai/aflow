import {
  describeInputIssues,
  SessionTurnsReadInputSchema,
  type SessionId,
  type SessionTurnsReadOutput,
} from '@aflow/schemas';
import { getDatabase, readSessionMetadata } from '@aflow/database';
import { getSessionSpaceId } from '@aflow/redis';
import {
  createSessionEventPages,
  readSessionTurns,
  type SessionEventPages,
} from '@aflow/cybernetic-runtime';
import { getOrchestratorLogger } from '../../../../lib/orchestratorLogger.js';
import type { InlineHandlerArgs } from './types.js';
import { emitStepError, emitStepSuccess, readInlineOpInput } from './helpers.js';
import { requireSpaceId } from './spaceScope.js';

/**
 * A session the projection worker has not yet written to Postgres, such as
 * the caller's own new conversation, lives only in Redis. Its hot state names
 * its space, and one event in the pages the read walks proves it holds events.
 */
async function liveSessionInSpace(
  args: InlineHandlerArgs,
  pages: Pick<SessionEventPages, 'tailAfter'>,
  sessionId: SessionId,
  spaceId: string,
): Promise<boolean> {
  const { tenantId } = args.context;
  if ((await getSessionSpaceId(args.redis, tenantId, sessionId)) !== spaceId) return false;
  const first = await pages.tailAfter(tenantId, sessionId, undefined, { limit: 1 });
  return first.kind === 'events' && first.events.length > 0;
}

/**
 * `session.turns.read` — a session's agent turns, through the pages the
 * Timeline reads. Writes nothing. A session outside the caller's space reads as
 * not found, never as an error, so the answer says nothing about other spaces.
 */
export async function handleSessionTurnsReadInline(args: InlineHandlerArgs): Promise<void> {
  const startTime = Date.now();
  try {
    const parsed = SessionTurnsReadInputSchema.safeParse((await readInlineOpInput(args)) ?? {});
    if (!parsed.success) {
      await emitStepError(
        args,
        'SESSION_TURNS_INVALID_INPUT',
        `Invalid input for ${args.stepDef.operation}:\n${describeInputIssues(SessionTurnsReadInputSchema, parsed.error.issues)}`,
        startTime,
        'validation',
      );
      return;
    }
    const input = parsed.data;
    const { tenantId } = args.context;
    const spaceId = requireSpaceId(args.context);
    const db = getDatabase();
    const base = {
      sessionId: input.sessionId,
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
    };

    const pages = createSessionEventPages({ db, redis: args.redis });
    const session = await readSessionMetadata(db, tenantId, input.sessionId);
    const inSpace =
      session === null
        ? await liveSessionInSpace(args, pages, input.sessionId as SessionId, spaceId)
        : session.spaceId === spaceId;
    if (!inSpace) {
      const output: SessionTurnsReadOutput = { ...base, found: false, turns: [] };
      await emitStepSuccess(args, output, startTime);
      return;
    }

    const result = await readSessionTurns(pages, tenantId, input.sessionId as SessionId, {
      limit: input.limit,
      order: input.order,
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
      ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    });
    if (result.kind === 'cursor_refused') {
      await emitStepError(
        args,
        'SESSION_TURNS_CURSOR_REFUSED',
        `The cursor names no position this session holds (${result.reason}). Read again without \`cursor\`.`,
        startTime,
        'validation',
        false,
        { reason: result.reason },
      );
      return;
    }
    const output: SessionTurnsReadOutput = {
      ...base,
      found: true,
      turns: result.turns,
      ...(result.nextCursor !== undefined ? { next: { cursor: result.nextCursor } } : {}),
    };
    await emitStepSuccess(args, output, startTime);
  } catch (err) {
    getOrchestratorLogger().error(
      `session.turns.read failed: ${err instanceof Error ? err.message : String(err)}`,
      err instanceof Error ? err : undefined,
      { tenantId: args.context.tenantId, sessionId: args.context.runId },
    );
    await emitStepError(
      args,
      'SESSION_TURNS_READ_FAILED',
      'System error: session.turns.read could not be completed due to an internal failure. Do not retry — report this to the operator.',
      startTime,
      'internal',
    );
  }
}
