import { and, eq, ne } from 'drizzle-orm';
import {
  type Database,
  agentSchedules,
  type AgentScheduleRow,
  type NewAgentScheduleRow,
} from '@aflow/database';
import { lockWakesSql, sameValue } from './scheduleCreateStore.js';

/** The reads and writes agent.schedule.get, update and delete make on one schedule of a space. */
export interface ScheduleRecordStore {
  find(scheduleId: string, spaceId: string): Promise<AgentScheduleRow | undefined>;
  /** Reads the schedule and holds it until the transaction ends. */
  lock(scheduleId: string, spaceId: string): Promise<AgentScheduleRow | undefined>;
  write(
    scheduleId: string,
    spaceId: string,
    set: Partial<NewAgentScheduleRow>,
  ): Promise<AgentScheduleRow | undefined>;
  /** Holds the wakes of the schedule's creator and target agent until the transaction ends. */
  lockWakes(schedule: AgentScheduleRow): Promise<void>;
  /** The other active self-armed start_run one-shots of the schedule's space, creator and target agent. */
  otherActiveWakes(schedule: AgentScheduleRow): Promise<AgentScheduleRow[]>;
}

export function tenantScheduleRecordStore(tx: Database): ScheduleRecordStore {
  const ofSpace = (scheduleId: string, spaceId: string) =>
    and(eq(agentSchedules.id, scheduleId), eq(agentSchedules.spaceId, spaceId));
  return {
    async find(scheduleId, spaceId) {
      const [row] = await tx
        .select()
        .from(agentSchedules)
        .where(ofSpace(scheduleId, spaceId))
        .limit(1);
      return row;
    },
    async lock(scheduleId, spaceId) {
      const [row] = await tx
        .select()
        .from(agentSchedules)
        .where(ofSpace(scheduleId, spaceId))
        .limit(1)
        .for('update');
      return row;
    },
    async write(scheduleId, spaceId, set) {
      const [row] = await tx
        .update(agentSchedules)
        .set(set)
        .where(ofSpace(scheduleId, spaceId))
        .returning();
      return row;
    },
    async lockWakes(schedule) {
      await tx.execute(lockWakesSql(schedule));
    },
    async otherActiveWakes(schedule) {
      return tx
        .select()
        .from(agentSchedules)
        .where(
          and(
            eq(agentSchedules.spaceId, schedule.spaceId),
            ne(agentSchedules.id, schedule.id),
            eq(agentSchedules.status, 'active'),
            eq(agentSchedules.action, 'start_run'),
            eq(agentSchedules.kind, 'one_shot'),
            eq(agentSchedules.selfArmed, true),
            sameValue(agentSchedules.creatorUserId, schedule.creatorUserId),
            sameValue(agentSchedules.targetKind, schedule.targetKind),
            sameValue(agentSchedules.targetSystemRole, schedule.targetSystemRole),
            sameValue(agentSchedules.targetAgentId, schedule.targetAgentId),
          ),
        );
    },
  };
}
