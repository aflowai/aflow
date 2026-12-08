import { describe, expect, it } from 'vitest';
import { EVENT_SCHEDULE_MAX_FIRINGS } from '@aflow/schemas';
import {
  CreateScheduleBodySchema,
  createdScheduleMaxFirings,
  UpdateScheduleBodySchema,
} from './schemas.js';

describe('UpdateScheduleBodySchema', () => {
  it('takes the reason for a pause in whatever length the person writes it', () => {
    const why =
      'Pausing the resident while the review base is repaired; resume once main is green. '.repeat(
        30,
      );
    const parsed = UpdateScheduleBodySchema.safeParse({ status: 'paused', why });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.why).toBe(why.trim());
  });

  it('still refuses an empty reason', () => {
    expect(UpdateScheduleBodySchema.safeParse({ status: 'paused', why: '  ' }).success).toBe(false);
  });
});

describe('CreateScheduleBodySchema on an on_completion schedule', () => {
  const body = {
    name: 'After the review',
    flowId: 'cybernetic-helmsman',
    kind: 'on_completion',
    sourceFlowId: 'cybernetic-helmsman',
  };

  it('stores the event ceiling when none is named', () => {
    const parsed = CreateScheduleBodySchema.parse(body);
    expect(createdScheduleMaxFirings(parsed)).toBe(EVENT_SCHEDULE_MAX_FIRINGS);
  });

  it('keeps a smaller ceiling it names', () => {
    const parsed = CreateScheduleBodySchema.parse({ ...body, maxFirings: 10 });
    expect(createdScheduleMaxFirings(parsed)).toBe(10);
  });

  it('refuses a ceiling above the event ceiling, saying why', () => {
    const parsed = CreateScheduleBodySchema.safeParse({
      ...body,
      maxFirings: EVENT_SCHEDULE_MAX_FIRINGS + 1,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['maxFirings']);
    expect(parsed.error?.issues[0]?.message).toContain('onFlowComplete');
  });

  it('leaves a cron schedule without a ceiling, and a one-shot with one firing', () => {
    expect(
      createdScheduleMaxFirings(
        CreateScheduleBodySchema.parse({ ...body, kind: 'cron', cronExpression: '0 9 * * *' }),
      ),
    ).toBeNull();
    expect(
      createdScheduleMaxFirings(
        CreateScheduleBodySchema.parse({
          ...body,
          kind: 'cron',
          cronExpression: '0 9 * * *',
          maxFirings: 500,
        }),
      ),
    ).toBe(500);
    expect(
      createdScheduleMaxFirings(CreateScheduleBodySchema.parse({ ...body, kind: 'one_shot' })),
    ).toBe(1);
  });
});
