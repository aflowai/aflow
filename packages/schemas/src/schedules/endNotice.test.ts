import { describe, expect, it } from 'vitest';
import {
  describeScheduleEnding,
  endNoticeKeyForSuccessor,
  SCHEDULE_CAP_NOTICE_FIRINGS,
  scheduleEndingSoon,
} from './endNotice.js';

const NOW = new Date('2026-12-04T12:00:00Z');
const SCHEDULE_ID = '2306752d-0000-4000-8000-000000000001';

function hourlyIntraday(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'cron' as const,
    status: 'active' as const,
    maxFirings: null as number | null,
    firingCount: 0,
    expiresAt: '2027-01-03T12:00:00Z' as string | null,
    cron: '10 15-20 * * 1-5',
    timezone: 'UTC',
    ...overrides,
  };
}

describe('a schedule with no maxFirings does not end by firing count', () => {
  it('is not ending at any firing count while its expiry is far', () => {
    for (const firingCount of [0, 50, 51, 5000]) {
      expect(scheduleEndingSoon(hourlyIntraday({ firingCount }), NOW)).toBeNull();
    }
  });
});

describe('an end its owner did not choose is found before it comes', () => {
  it(`a ceiling within ${String(SCHEDULE_CAP_NOTICE_FIRINGS)} firings is ending`, () => {
    expect(scheduleEndingSoon(hourlyIntraday({ maxFirings: 50, firingCount: 48 }), NOW)).toEqual({
      reason: 'firing_cap',
      firingsLeft: 2,
      key: 'firing_cap:50',
    });
    expect(scheduleEndingSoon(hourlyIntraday({ maxFirings: 50, firingCount: 47 }), NOW)).toBeNull();
  });

  it('a ceiling inside the renewal window but short of the notice is not told', () => {
    // A schedule that renews itself does so at five firings left, and the
    // successor expires it before the notice is due.
    for (const firingCount of [45, 46, 47]) {
      expect(scheduleEndingSoon(hourlyIntraday({ maxFirings: 50, firingCount }), NOW)).toBeNull();
    }
  });

  it('a ceiling already reached is past telling', () => {
    expect(scheduleEndingSoon(hourlyIntraday({ maxFirings: 50, firingCount: 50 }), NOW)).toBeNull();
  });

  it('an expiresAt fewer than the window of firings away is ending', () => {
    // 15:10 to 20:10 on a weekday is six firings, so a 17:30 expiry leaves three.
    const ending = scheduleEndingSoon(hourlyIntraday({ expiresAt: '2026-12-04T17:30:00Z' }), NOW);
    expect(ending).toEqual({
      reason: 'expires_at',
      firingsLeft: 3,
      key: 'expires_at:2026-12-04T17:30:00.000Z',
    });
  });

  it('a moved expiresAt is another end', () => {
    const first = scheduleEndingSoon(hourlyIntraday({ expiresAt: '2026-12-04T17:30:00Z' }), NOW);
    const moved = scheduleEndingSoon(hourlyIntraday({ expiresAt: '2026-12-04T18:30:00Z' }), NOW);
    expect(first?.key).not.toBe(moved?.key);
  });

  it('the nearer of two ends is the one told', () => {
    const ending = scheduleEndingSoon(
      hourlyIntraday({ maxFirings: 50, firingCount: 46, expiresAt: '2026-12-04T16:00:00Z' }),
      NOW,
    );
    expect(ending?.reason).toBe('expires_at');
    expect(ending?.firingsLeft).toBe(1);
  });

  it('a successor keeps an expiry already told, and counts its own ceiling again', () => {
    expect(endNoticeKeyForSuccessor('expires_at:2026-12-04T17:30:00.000Z')).toBe(
      'expires_at:2026-12-04T17:30:00.000Z',
    );
    expect(endNoticeKeyForSuccessor('firing_cap:50')).toBeNull();
    expect(endNoticeKeyForSuccessor(null)).toBeNull();
  });

  it('a paused or one-shot schedule is not told', () => {
    const near = { maxFirings: 50, firingCount: 48 };
    expect(scheduleEndingSoon(hourlyIntraday({ ...near, status: 'paused' }), NOW)).toBeNull();
    expect(scheduleEndingSoon(hourlyIntraday({ ...near, kind: 'one_shot' }), NOW)).toBeNull();
  });
});

describe('the notice names the call that keeps the schedule firing', () => {
  const schedule = {
    id: SCHEDULE_ID,
    name: 'Intraday',
    maxFirings: 50,
    expiresAt: '2026-12-04T17:30:00.000Z',
  };

  it('a ceiling is cleared with maxFirings: null', () => {
    const body = describeScheduleEnding(schedule, {
      reason: 'firing_cap',
      firingsLeft: 2,
      key: 'firing_cap:50',
    });
    expect(body).toContain('ends in 2 firings');
    expect(body).toContain('maxFirings: null');
    expect(body).toContain(SCHEDULE_ID);
  });

  it('an expiry is moved with expiresAt, and renewal is said not to help', () => {
    const body = describeScheduleEnding(schedule, {
      reason: 'expires_at',
      firingsLeft: 0,
      key: 'expires_at:2026-12-04T17:30:00.000Z',
    });
    expect(body).toContain('has fired for the last time');
    expect(body).toContain('expiresAt');
    expect(body).toContain('does not extend this end');
  });
});
