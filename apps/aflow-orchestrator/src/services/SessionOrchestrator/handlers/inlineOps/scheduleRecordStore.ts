import { and, eq } from 'drizzle-orm';
import {
  type Database,
  agentSchedules,
  type AgentScheduleRow,
  type NewAgentScheduleRow,
} from '@aflow/database';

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
  };
}
