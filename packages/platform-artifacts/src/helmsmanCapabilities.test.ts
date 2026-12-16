import { describe, expect, it } from 'vitest';
import { type ComposedLanes, MAX_PINNED_TOOLS, getOperation } from '@aflow/schemas';
import { HELMSMAN_PINNED_FLOOR, HELMSMAN_DISCOVERY_PRESET } from './cyberneticAgents.js';
import {
  HELMSMAN_COUNTED_PIN_MIN_CALLS,
  resolveHelmsmanCapabilities,
  estimateOperationTokens,
  withCountedPins,
} from './helmsmanCapabilities.js';
const local: ComposedLanes = {
  edition: 'community-local',
  hostLane: 'present',
  browserLane: 'present',
  codeLane: 'absent',
};

describe('Helmsman capability resolution', () => {
  it('prices the actual local defaults and pins only the basics', () => {
    const result = resolveHelmsmanCapabilities(local);
    expect([...result.coreOperations].sort()).toEqual([...HELMSMAN_PINNED_FLOOR].sort());
    for (const id of [
      'host.harness.run',
      'workflow.manage.get',
      'workflow.run.resume',
      'memory.store.query',
      'memory.store.put',
      'memory.context.remember',
      'ui.artifact.render',
      'workflow.campaign.get',
    ]) {
      expect(result.coreOperations).not.toContain(id);
      expect(result.discoverableOperationIds).toContain(id);
    }
    expect(result.pinnedTokens).toBe(
      result.coreOperations.reduce((n, id) => n + estimateOperationTokens(id), 0),
    );
    expect(result.pinnedCount).toBeLessThan(MAX_PINNED_TOOLS);
  });
  it('offers the campaign lifecycle, Store updates and the space autonomy with no operator ceiling', () => {
    const hosted: ComposedLanes = {
      edition: 'enterprise',
      hostLane: 'absent',
      browserLane: 'absent',
      codeLane: 'present',
    };
    const ops = [
      'workflow.campaign.start',
      'workflow.campaign.list',
      'workflow.campaign.get',
      'workflow.campaign.update',
      'workflow.campaign.end',
      'workflow.campaign.refresh',
      'store.listing.update',
      'space.autonomy.update',
    ];
    for (const id of ops) {
      const op = getOperation(id);
      expect(op?.opTaskOnly, id).toBe(false);
      expect(HELMSMAN_DISCOVERY_PRESET, id).toContain(id);
    }
    for (const lanes of [local, hosted]) {
      const result = resolveHelmsmanCapabilities(lanes, {});
      for (const id of ops) {
        expect(result.discoverableOperationIds, id).toContain(id);
      }
    }
  });
  it('offers artifact publishing beside generation, in the group nested under Visuals', () => {
    const result = resolveHelmsmanCapabilities(local);
    for (const id of ['ui.artifact.generate', 'ui.artifact.publish', 'ui.artifact.render']) {
      expect(result.coreOperations).not.toContain(id);
      expect(result.discoverableOperationIds).toContain(id);
    }
    const artifacts = result.bundles.find((b) => b.id === 'artifacts')!;
    expect(artifacts.operations.map((o) => o.operationId)).toEqual(
      expect.arrayContaining(['ui.artifact.generate', 'ui.artifact.publish']),
    );
    expect(artifacts.parentId).toBe('visuals');
    const visuals = result.bundles.find((b) => b.id === 'visuals')!;
    expect(visuals.operations.map((o) => o.operationId).sort()).toEqual([
      'ui.artifact.render',
      'ui.surface.visualize',
    ]);
  });
  it('does not offer an absent lane or an operation outside a custom ceiling', () => {
    const result = resolveHelmsmanCapabilities(local, {
      helmsmanOperations: ['code.agent.run', 'memory.store.delete'],
    });
    expect(result.discoverableOperationIds).toEqual(['memory.store.delete']);
    expect(result.bundles.find((b) => b.id === 'integrations')).toBeUndefined();
    expect(result.bundles.flatMap((b) => b.operations.map((o) => o.operationId))).not.toContain(
      'code.agent.run',
    );
  });
  it('pins a whole explicitly selected bundle and retains a mandatory output reader when memory is off', () => {
    const result = resolveHelmsmanCapabilities(local, {
      bundlePlacements: { memory_write: 'always_on', memory_read: 'off' },
    });
    const writes = result.bundles.find((b) => b.id === 'memory_write')!.operations;
    expect(writes.every((o) => result.coreOperations.includes(o.operationId))).toBe(true);
    expect(result.coreOperations).not.toContain('memory.store.get');
    expect(result.coreOperations.some((id) => id.startsWith('memory.run_output.'))).toBe(true);
  });
  it('keeps an operation the operator pins on the surface, outside the basics rule', () => {
    const pinned = resolveHelmsmanCapabilities(local, {
      operationPlacements: { 'host.harness.run': 'always_on', 'workflow.manage.get': 'always_on' },
    });
    expect(pinned.coreOperations).toContain('host.harness.run');
    expect(pinned.coreOperations).toContain('workflow.manage.get');
    for (const id of HELMSMAN_PINNED_FLOOR) expect(pinned.coreOperations).toContain(id);
  });
  it('allows smaller operation choices while off at group level revokes every member', () => {
    const selected = resolveHelmsmanCapabilities(local, {
      operationPlacements: { 'memory.store.put': 'always_on' },
    });
    expect(selected.coreOperations).toContain('memory.store.put');
    expect(selected.coreOperations).not.toContain('memory.store.delete');
    const off = resolveHelmsmanCapabilities(local, {
      bundlePlacements: { memory_write: 'off' },
      operationPlacements: { 'memory.store.put': 'always_on' },
    });
    expect(off.coreOperations).not.toContain('memory.store.put');
    expect(off.offOperationIds.has('memory.store.put')).toBe(true);
    expect(off.discoverableOperationIds).not.toContain('memory.store.put');
  });
});

describe('withCountedPins', () => {
  const surface = {
    coreOperations: [...HELMSMAN_PINNED_FLOOR],
    promotableOperations: ['workflow.wait', 'workflow.run.detail', 'plan.node.update'],
  };

  it('pins promotable tools called at least the minimum, most-called first, after the floor', () => {
    const pinned = withCountedPins(
      surface,
      new Map([
        ['workflow.run.detail', HELMSMAN_COUNTED_PIN_MIN_CALLS],
        ['workflow.wait', HELMSMAN_COUNTED_PIN_MIN_CALLS + 3],
        ['plan.node.update', HELMSMAN_COUNTED_PIN_MIN_CALLS - 1],
        ['agent.control.delegate', 9],
      ]),
    );
    expect(pinned.coreOperations).toEqual([
      ...HELMSMAN_PINNED_FLOOR,
      'workflow.wait',
      'workflow.run.detail',
    ]);
    expect(pinned.promotableOperations).toEqual(surface.promotableOperations);
    expect(pinned.countedOperations).toEqual(['workflow.wait', 'workflow.run.detail']);
  });

  it('names no counted pin for an operation the floor already pins', () => {
    const pinned = withCountedPins(
      { ...surface, promotableOperations: [...surface.promotableOperations, 'memory.store.get'] },
      new Map([['memory.store.get', HELMSMAN_COUNTED_PIN_MIN_CALLS + 1]]),
    );
    expect(pinned.coreOperations).toEqual([...HELMSMAN_PINNED_FLOOR]);
    expect(pinned.countedOperations).toEqual([]);
  });

  it('treats a tool the operator pinned as already pinned, ahead of counted pins', () => {
    const pinned = withCountedPins(
      surface,
      new Map([
        ['workflow.wait', HELMSMAN_COUNTED_PIN_MIN_CALLS],
        ['workflow.run.detail', HELMSMAN_COUNTED_PIN_MIN_CALLS + 3],
      ]),
      { operationPlacements: { 'workflow.wait': 'always_on' } },
    );
    expect(pinned.coreOperations).toEqual([
      ...HELMSMAN_PINNED_FLOOR,
      'workflow.wait',
      'workflow.run.detail',
    ]);
    expect(pinned.countedOperations).toEqual(['workflow.run.detail']);
  });

  it('keeps the floor alone with no call history', () => {
    expect(withCountedPins(surface, new Map()).coreOperations).toEqual([...HELMSMAN_PINNED_FLOOR]);
  });
});
