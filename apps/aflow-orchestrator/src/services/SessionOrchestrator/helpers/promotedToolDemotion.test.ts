/**
 * Promoted-tool demotion (Plan 352 §3.3, slice S3): a call records its turn,
 * and a promoted tool unused for `PROMOTED_TOOL_IDLE_TURNS` turns leaves the
 * surface on the next turn whose tool ids change anyway.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AgentDefinition } from '@aflow/schemas';
import {
  PROMOTED_TOOL_IDLE_TURNS,
  buildAvailableTools,
  buildToolsDemotingIdle,
  idlePromotedToolIds,
  settlePromotedToolRecord,
  toolSurfaceChanges,
  type VirtualToolEntry,
} from './agentTurn.js';

const IDLE = 'compute.sandbox.exec';
const ACTIVE = 'memory.store.query';
const NEW = 'search.web.fetch';

function makeAgent(): AgentDefinition {
  return {
    schemaVersion: 1,
    flowId: 'demotion-probe',
    version: '1',
    metadata: { name: 'Demotion probe', description: '' },
    systemRole: null,
    stateVariables: [],
    steps: [
      {
        stepId: 'agent',
        operation: 'ai.agent.turn',
        stepType: 'ai',
        config: {},
        onSuccess: { next: [] },
        onFailure: { next: [] },
        tags: [],
      },
    ],
    startStepId: 'agent',
    allowedOperations: [],
    supportedModes: ['api'],
    status: 'published',
  } as unknown as AgentDefinition;
}

const build = (state: Record<string, VirtualToolEntry> | undefined) =>
  buildAvailableTools(makeAgent(), 'agent', {}, state);
const ids = (state: Record<string, VirtualToolEntry> | undefined) =>
  build(state).map((tool) => tool.toolId);

/** IDLE last called at turn 10, ACTIVE promoted at turn 20. */
const promoted = (): Record<string, VirtualToolEntry> => ({
  [IDLE]: { discoveredAtTurn: 2, lastUsedAtTurn: 10 },
  [ACTIVE]: { discoveredAtTurn: 20 },
});

/** The same record with NEW promoted after the previous turn was built. */
const promotedWithNew = (): Record<string, VirtualToolEntry> => ({
  ...promoted(),
  [NEW]: { discoveredAtTurn: 26 },
});

describe('PROMOTED_TOOL_IDLE_TURNS', () => {
  it('is 16, and its comment names the retention floor it doubles', () => {
    expect(PROMOTED_TOOL_IDLE_TURNS).toBe(16);
    const source = readFileSync(new URL('./agentTurn.ts', import.meta.url), 'utf8');
    const declaration = source.indexOf('export const PROMOTED_TOOL_IDLE_TURNS = 16;');
    expect(declaration).toBeGreaterThan(0);
    const comment = source.slice(source.lastIndexOf('/**', declaration), declaration);
    expect(comment).toContain('RECENT_TURNS_FLOOR');
    expect(comment).toContain('twice');
    expect(source).not.toMatch(/from '[^']*retentionPolicy/);
  });
});

describe('a call to a promoted tool', () => {
  it('records the turn it was called', () => {
    const next = settlePromotedToolRecord(promoted(), {
      turnNumber: 23,
      calledToolIds: [IDLE],
      turnSurface: ids(promoted()),
    });
    expect(next?.[IDLE]).toEqual({ discoveredAtTurn: 2, lastUsedAtTurn: 23 });
    expect(next?.[ACTIVE]).toEqual({ discoveredAtTurn: 20 });
    expect(idlePromotedToolIds(next, 23 + PROMOTED_TOOL_IDLE_TURNS - 1)).not.toContain(IDLE);
  });

  it('records a discovered agent under the id it carries on the surface', () => {
    const next = settlePromotedToolRecord(
      { 'agent:market-scout': { discoveredAtTurn: 4 } },
      { turnNumber: 9, calledToolIds: ['market_scout'], turnSurface: ['market_scout'] },
    );
    expect(next?.['agent:market-scout']?.lastUsedAtTurn).toBe(9);
  });

  it('changes nothing when the decision calls no promoted tool', () => {
    const state = promoted();
    expect(
      settlePromotedToolRecord(state, {
        turnNumber: 23,
        calledToolIds: ['catalog.tool.search'],
        turnSurface: ids(state),
      }),
    ).toBeUndefined();
  });
});

describe('an idle promoted tool', () => {
  it('stays at 15 unused turns, on a turn whose surface changes anyway', () => {
    const result = buildToolsDemotingIdle({
      virtualToolsState: promotedWithNew(),
      turnNumber: 10 + PROMOTED_TOOL_IDLE_TURNS - 1,
      previousSurface: ids(promoted()),
      build,
    });
    expect(result.demoted).toEqual([]);
    expect(result.tools.map((tool) => tool.toolId)).toContain(IDLE);
  });

  it('stays at 16 unused turns while the surface does not change', () => {
    const result = buildToolsDemotingIdle({
      virtualToolsState: promoted(),
      turnNumber: 10 + PROMOTED_TOOL_IDLE_TURNS,
      previousSurface: ids(promoted()),
      build,
    });
    expect(result.demoted).toEqual([]);
    expect(result.tools.map((tool) => tool.toolId)).toContain(IDLE);
    expect(
      toolSurfaceChanges(
        ids(promoted()),
        result.tools.map((tool) => tool.toolId),
      ),
    ).toBe(false);
  });

  it('leaves on the next turn whose surface changes anyway, and the record drops it', () => {
    const previousSurface = ids(promoted());
    let turnNumber = 10 + PROMOTED_TOOL_IDLE_TURNS;
    for (; turnNumber < 30; turnNumber++) {
      const unchanged = buildToolsDemotingIdle({
        virtualToolsState: promoted(),
        turnNumber,
        previousSurface,
        build,
      });
      expect(unchanged.demoted).toEqual([]);
      expect(
        settlePromotedToolRecord(promoted(), {
          turnNumber,
          calledToolIds: [],
          turnSurface: unchanged.tools.map((tool) => tool.toolId),
        }),
      ).toBeUndefined();
    }

    const changed = buildToolsDemotingIdle({
      virtualToolsState: promotedWithNew(),
      turnNumber,
      previousSurface,
      build,
    });
    const surface = changed.tools.map((tool) => tool.toolId);
    expect(changed.demoted).toEqual([IDLE]);
    expect(surface).not.toContain(IDLE);
    expect(surface).toEqual(expect.arrayContaining([ACTIVE, NEW]));

    const record = settlePromotedToolRecord(promotedWithNew(), {
      turnNumber,
      calledToolIds: [],
      turnSurface: surface,
    });
    expect(record).not.toHaveProperty(IDLE);
    expect(record).toHaveProperty(ACTIVE);
    expect(record).toHaveProperty(NEW);
  });

  it('adds no schema change of its own on a turn whose surface changes anyway', () => {
    const previousSurface = ids(promoted());
    const withIdle = ids(promotedWithNew());
    const withoutIdle = buildToolsDemotingIdle({
      virtualToolsState: promotedWithNew(),
      turnNumber: 10 + PROMOTED_TOOL_IDLE_TURNS,
      previousSurface,
      build,
    }).tools.map((tool) => tool.toolId);

    // The turn misses the prompt cache with or without the idle tool.
    expect(toolSurfaceChanges(previousSurface, withIdle)).toBe(true);
    expect(toolSurfaceChanges(previousSurface, withoutIdle)).toBe(true);

    // Beside the idle tool, the two surfaces carry the same diff.
    const besidesIdle = (surface: string[]) => surface.filter((id) => id !== IDLE);
    expect([...besidesIdle(withoutIdle)].sort()).toEqual([...besidesIdle(withIdle)].sort());
    expect(toolSurfaceChanges(besidesIdle(previousSurface), besidesIdle(withoutIdle))).toBe(
      toolSurfaceChanges(besidesIdle(previousSurface), besidesIdle(withIdle)),
    );
  });

  it('stays in the record while it is still on the surface', () => {
    const state = promoted();
    expect(
      settlePromotedToolRecord(state, {
        turnNumber: 10 + PROMOTED_TOOL_IDLE_TURNS + 4,
        calledToolIds: [],
        turnSurface: ids(state),
      }),
    ).toBeUndefined();
  });
});

describe('toolSurfaceChanges', () => {
  it('reads order as no change, because declarations are emitted sorted', () => {
    expect(toolSurfaceChanges(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(toolSurfaceChanges(['a', 'b'], ['a'])).toBe(true);
    expect(toolSurfaceChanges(undefined, ['a'])).toBe(true);
  });
});
