import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { type Database, agentSchedules, type NewAgentScheduleRow } from '@aflow/database';
import type { ActiveTargetSchedule } from './scheduleCollision.js';

/**
 * What names one schedule: its space, its creator, its target, its name, its
 * kind and its source. The target is the agent it starts or the run it resumes,
 * so both column sets take part. A schedule runs as its creator with that
 * person's access, so the creator takes part too and one user's create never
 * removes another's. The kind and the source keep a cron schedule beside an
 * on_completion one of the same name, and two on_completion schedules that
 * follow different agents beside each other. The source columns are null on
 * every schedule that is not on_completion.
 */
export interface ScheduleIdentity {
  spaceId: string;
  creatorUserId: string;
  name: string;
  kind: string;
  targetKind: 'platform-role' | 'custom-agent' | null;
  targetSystemRole: string | null;
  targetAgentId: string | null;
  targetSessionId: string | null;
  sourceKind: 'platform-role' | 'custom-agent' | null;
  sourceSystemRole: string | null;
  sourceAgentId: string | null;
}

export interface CreatedScheduleRow {
  id: string;
  name: string;
  kind: string;
  status: string;
  maxFirings: number | null;
  nextFireAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

/** The writes agent.schedule.create makes, inside one transaction. */
export interface ScheduleCreateStore {
  /** Holds the identity until the transaction ends, so two creates of it run one after the other. */
  lockIdentity(identity: ScheduleIdentity): Promise<void>;
  /** Holds the wakes of the identity's creator and target agent until the transaction ends. */
  lockWakes(identity: ScheduleIdentity): Promise<void>;
  /** Deletes every active schedule of the identity and returns their ids. */
  retirePending(identity: ScheduleIdentity): Promise<string[]>;
  insert(row: NewAgentScheduleRow): Promise<CreatedScheduleRow | undefined>;
  /** The active start_run schedules of the space that start the identity's target agent. */
  activeForTarget(identity: ScheduleIdentity): Promise<ActiveTargetSchedule[]>;
}

export function sameValue(column: AnyPgColumn, value: string | null): SQL {
  return value === null ? isNull(column) : eq(column, value);
}

function identityLockKey(identity: ScheduleIdentity): string {
  return [
    'schedule-identity',
    identity.spaceId,
    identity.creatorUserId,
    identity.targetKind ?? '',
    identity.targetSystemRole ?? '',
    identity.targetAgentId ?? '',
    identity.targetSessionId ?? '',
    identity.kind,
    identity.sourceKind ?? '',
    identity.sourceSystemRole ?? '',
    identity.sourceAgentId ?? '',
    identity.name,
  ].join(':');
}

/** The wakes one creator holds on one agent, whatever their names. */
export interface WakeOwner {
  spaceId: string;
  creatorUserId: string | null;
  targetKind: string | null;
  targetSystemRole: string | null;
  targetAgentId: string | null;
}

/**
 * Two creates under different names, or a create and a resume, take different
 * identity locks. This lock makes each of them read the other's wake before it
 * writes its own.
 */
function wakeLockKey(owner: WakeOwner): string {
  return [
    'schedule-wakes',
    owner.spaceId,
    owner.creatorUserId ?? '',
    owner.targetKind ?? '',
    owner.targetSystemRole ?? '',
    owner.targetAgentId ?? '',
  ].join(':');
}

export function lockWakesSql(owner: WakeOwner): SQL {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended(${wakeLockKey(owner)}, 0))`;
}

export function tenantScheduleCreateStore(tx: Database): ScheduleCreateStore {
  return {
    async lockIdentity(identity) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${identityLockKey(identity)}, 0))`,
      );
    },
    async lockWakes(identity) {
      await tx.execute(lockWakesSql(identity));
    },
    async retirePending(identity) {
      const rows = await tx
        .update(agentSchedules)
        .set({ status: 'deleted', nextFireAt: null, updatedAt: new Date() })
        .where(
          and(
            eq(agentSchedules.spaceId, identity.spaceId),
            eq(agentSchedules.creatorUserId, identity.creatorUserId),
            eq(agentSchedules.name, identity.name),
            eq(agentSchedules.kind, identity.kind),
            eq(agentSchedules.status, 'active'),
            sameValue(agentSchedules.targetKind, identity.targetKind),
            sameValue(agentSchedules.targetSystemRole, identity.targetSystemRole),
            sameValue(agentSchedules.targetAgentId, identity.targetAgentId),
            sameValue(agentSchedules.targetSessionId, identity.targetSessionId),
            sameValue(agentSchedules.sourceKind, identity.sourceKind),
            sameValue(agentSchedules.sourceSystemRole, identity.sourceSystemRole),
            sameValue(agentSchedules.sourceAgentId, identity.sourceAgentId),
          ),
        )
        .returning({ id: agentSchedules.id });
      return rows.map((row) => row.id);
    },
    async activeForTarget(identity) {
      return tx
        .select({
          id: agentSchedules.id,
          name: agentSchedules.name,
          kind: agentSchedules.kind,
          creatorUserId: agentSchedules.creatorUserId,
          targetSessionId: agentSchedules.targetSessionId,
          cronExpression: agentSchedules.cronExpression,
          timezone: agentSchedules.timezone,
          nextFireAt: agentSchedules.nextFireAt,
          expiresAt: agentSchedules.expiresAt,
          selfArmed: agentSchedules.selfArmed,
        })
        .from(agentSchedules)
        .where(
          and(
            eq(agentSchedules.spaceId, identity.spaceId),
            eq(agentSchedules.status, 'active'),
            eq(agentSchedules.action, 'start_run'),
            sameValue(agentSchedules.targetKind, identity.targetKind),
            sameValue(agentSchedules.targetSystemRole, identity.targetSystemRole),
            sameValue(agentSchedules.targetAgentId, identity.targetAgentId),
          ),
        );
    },
    async insert(row) {
      const [inserted] = await tx.insert(agentSchedules).values(row).returning({
        id: agentSchedules.id,
        name: agentSchedules.name,
        kind: agentSchedules.kind,
        status: agentSchedules.status,
        maxFirings: agentSchedules.maxFirings,
        nextFireAt: agentSchedules.nextFireAt,
        expiresAt: agentSchedules.expiresAt,
        createdAt: agentSchedules.createdAt,
      });
      return inserted;
    },
  };
}

/**
 * Create a schedule in place of the active one of the same identity, so two
 * sessions of one creator that each arm the next wake under one name leave one
 * wake, not two firing together. A schedule of another creator, name, target,
 * kind or source is left alone, and so is one that is no longer active.
 */
export async function createScheduleReplacing(
  store: ScheduleCreateStore,
  row: NewAgentScheduleRow & ScheduleIdentity,
): Promise<{ row: CreatedScheduleRow | undefined; replacedScheduleIds: string[] }> {
  await store.lockIdentity(row);
  const replacedScheduleIds = await store.retirePending(row);
  const inserted = await store.insert(row);
  return { row: inserted, replacedScheduleIds };
}
