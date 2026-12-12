import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { type Database, agentSchedules, type NewAgentScheduleRow } from '@aflow/database';

/**
 * What names one schedule: its space, its creator, its target and its name.
 * The target is the agent it starts or the run it resumes, so both column sets
 * take part. A schedule runs as its creator with that person's access, so the
 * creator takes part too and one user's create never removes another's.
 */
export interface ScheduleIdentity {
  spaceId: string;
  creatorUserId: string;
  name: string;
  targetKind: 'platform-role' | 'custom-agent' | null;
  targetSystemRole: string | null;
  targetAgentId: string | null;
  targetSessionId: string | null;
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
  /** Deletes every active schedule of the identity and returns their ids. */
  retirePending(identity: ScheduleIdentity): Promise<string[]>;
  insert(row: NewAgentScheduleRow): Promise<CreatedScheduleRow | undefined>;
}

function sameValue(column: AnyPgColumn, value: string | null): SQL {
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
    identity.name,
  ].join(':');
}

export function tenantScheduleCreateStore(tx: Database): ScheduleCreateStore {
  return {
    async lockIdentity(identity) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${identityLockKey(identity)}, 0))`,
      );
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
            eq(agentSchedules.status, 'active'),
            sameValue(agentSchedules.targetKind, identity.targetKind),
            sameValue(agentSchedules.targetSystemRole, identity.targetSystemRole),
            sameValue(agentSchedules.targetAgentId, identity.targetAgentId),
            sameValue(agentSchedules.targetSessionId, identity.targetSessionId),
          ),
        )
        .returning({ id: agentSchedules.id });
      return rows.map((row) => row.id);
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
 * wake, not two firing together. A schedule of another creator, name or target
 * is left alone, and so is one that is no longer active.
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
