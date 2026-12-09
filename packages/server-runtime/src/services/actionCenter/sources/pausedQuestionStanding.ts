import { and, desc, eq, inArray, ne, or } from 'drizzle-orm';
import {
  type Database,
  agentSchedules,
  createTenantContext,
  withTenantSchema,
  workflowRuns,
} from '@aflow/database';
import type { ActionCenterScope } from '../types.js';

/** A paused conversation's question, as the standing read needs it. */
export interface PausedQuestion {
  sessionId: string;
  /** When the question was asked (ISO 8601). */
  requestedAt: string;
  /** The workflow run a Runner session works for, read from its snapshot. */
  workflowRunId?: string;
  /** The resident schedule that started the conversation, read from its snapshot. */
  residentScheduleId?: string;
}

export interface StandingRun {
  runId: string;
  status: string;
  completedAt: Date | null;
}

export interface StandingSchedule {
  id: string;
  status: string;
}

/** What is known about the work behind one question. */
export interface QuestionStandingFacts {
  /** The run the question is about: the run it works for, else the newest it started. */
  run?: StandingRun;
  /** Every schedule in the renewal chains that start or wake the conversation. */
  schedules: readonly StandingSchedule[];
}

/**
 * Why a question no longer needs the operator, or null where it still does.
 *
 * A run cancelled after the question was asked takes the question with it.
 * A run cancelled before it was asked does not, because the question may be
 * about that cancellation. A conversation whose live schedules are all paused
 * has been stopped by the operator, so its question asks for work he ended.
 */
export function staleReason(question: PausedQuestion, facts: QuestionStandingFacts): string | null {
  const run = facts.run;
  if (
    run?.status === 'cancelled' &&
    (run.completedAt === null || run.completedAt.getTime() >= Date.parse(question.requestedAt))
  ) {
    return `The run this question is about (${run.runId}) was cancelled after it was asked.`;
  }
  const live = facts.schedules.filter((schedule) => schedule.status !== 'deleted');
  if (live.length > 0 && live.every((schedule) => schedule.status === 'paused')) {
    return 'Every schedule that runs this conversation is paused.';
  }
  return null;
}

/** Reads why each question is stale, keyed by session id, in a fixed number of queries. */
export type PausedQuestionStandingReader = (
  scope: ActionCenterScope,
  questions: readonly PausedQuestion[],
) => Promise<Map<string, string>>;

export function createPausedQuestionStandingReader(db: Database): PausedQuestionStandingReader {
  return async (scope, questions) => {
    const stale = new Map<string, string>();
    if (questions.length === 0) return stale;
    const facts = await readStandingFacts(db, scope, questions);
    for (const question of questions) {
      const reason = staleReason(question, facts.get(question.sessionId) ?? { schedules: [] });
      if (reason !== null) stale.set(question.sessionId, reason);
    }
    return stale;
  };
}

async function readStandingFacts(
  db: Database,
  scope: ActionCenterScope,
  questions: readonly PausedQuestion[],
): Promise<Map<string, QuestionStandingFacts>> {
  const sessionIds = questions.map((q) => q.sessionId);
  const workedForRunIds = questions.flatMap((q) => (q.workflowRunId ? [q.workflowRunId] : []));
  const residentIds = questions.flatMap((q) =>
    q.residentScheduleId ? [q.residentScheduleId] : [],
  );

  return withTenantSchema(db, createTenantContext(scope.tenantId), async (tx) => {
    const runFields = {
      runId: workflowRuns.runId,
      sessionId: workflowRuns.sessionId,
      status: workflowRuns.status,
      completedAt: workflowRuns.completedAt,
    };
    // The newest run each conversation started: one row per conversation.
    const started = await tx
      .selectDistinctOn([workflowRuns.sessionId], runFields)
      .from(workflowRuns)
      .where(
        and(eq(workflowRuns.spaceId, scope.spaceId), inArray(workflowRuns.sessionId, sessionIds)),
      )
      .orderBy(workflowRuns.sessionId, desc(workflowRuns.startedAt));
    const workedFor =
      workedForRunIds.length > 0
        ? await tx
            .select(runFields)
            .from(workflowRuns)
            .where(
              and(
                eq(workflowRuns.spaceId, scope.spaceId),
                inArray(workflowRuns.runId, workedForRunIds),
              ),
            )
        : [];

    const linked = await tx
      .select({
        id: agentSchedules.id,
        originalScheduleId: agentSchedules.originalScheduleId,
        lastSessionId: agentSchedules.lastSessionId,
        targetSessionId: agentSchedules.targetSessionId,
      })
      .from(agentSchedules)
      .where(
        and(
          eq(agentSchedules.spaceId, scope.spaceId),
          or(
            inArray(agentSchedules.lastSessionId, sessionIds),
            inArray(agentSchedules.targetSessionId, sessionIds),
            ...(residentIds.length > 0 ? [inArray(agentSchedules.id, residentIds)] : []),
          ),
        ),
      );
    const chainOf = (row: { id: string; originalScheduleId: string | null }): string =>
      row.originalScheduleId ?? row.id;
    const chainIds = [...new Set(linked.map(chainOf))];
    const members =
      chainIds.length > 0
        ? await tx
            .select({
              id: agentSchedules.id,
              originalScheduleId: agentSchedules.originalScheduleId,
              status: agentSchedules.status,
            })
            .from(agentSchedules)
            .where(
              and(
                eq(agentSchedules.spaceId, scope.spaceId),
                ne(agentSchedules.status, 'deleted'),
                or(
                  inArray(agentSchedules.id, chainIds),
                  inArray(agentSchedules.originalScheduleId, chainIds),
                ),
              ),
            )
        : [];
    const membersByChain = new Map<string, StandingSchedule[]>();
    for (const member of members) {
      const chain = chainOf(member);
      const list = membersByChain.get(chain) ?? [];
      list.push({ id: member.id, status: member.status });
      membersByChain.set(chain, list);
    }

    const facts = new Map<string, QuestionStandingFacts>();
    for (const question of questions) {
      const run =
        (question.workflowRunId
          ? workedFor.find((r) => r.runId === question.workflowRunId)
          : undefined) ?? started.find((r) => r.sessionId === question.sessionId);
      const chains = new Set(
        linked
          .filter(
            (row) =>
              row.lastSessionId === question.sessionId ||
              row.targetSessionId === question.sessionId ||
              row.id === question.residentScheduleId,
          )
          .map(chainOf),
      );
      facts.set(question.sessionId, {
        ...(run
          ? { run: { runId: run.runId, status: run.status, completedAt: run.completedAt } }
          : {}),
        schedules: [...chains].flatMap((chain) => membersByChain.get(chain) ?? []),
      });
    }
    return facts;
  });
}
