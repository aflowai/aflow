import { describe, expect, it } from 'vitest';
import type { ComposedLanes } from '@aflow/schemas';
import { isOperationComposed } from '@aflow/schemas';
import { composeHelmsmanSurface } from './helmsmanSurface.js';
import {
  CYBERNETIC_AGENTS,
  HELMSMAN_BASIC_OPERATIONS,
  HELMSMAN_DISCOVERY_PRESET,
} from './cyberneticAgents.js';

function registryDefaults(): {
  coreOperations: readonly string[];
  promotableOperations: readonly string[];
} {
  const helmsman = CYBERNETIC_AGENTS.find((a) => a.flowId === 'cybernetic-helmsman');
  const step = (helmsman!.steps as Array<Record<string, unknown>>).find(
    (s) => s['stepId'] === 'agent',
  );
  const config = step!['config'] as Record<string, unknown>;
  const catalog = config['catalog'] as Record<string, unknown>;
  const discovery = catalog['discovery'] as Record<string, unknown>;
  return {
    coreOperations: catalog['coreOperations'] as string[],
    promotableOperations: discovery['allowedOperationIds'] as string[],
  };
}

const HOSTED: ComposedLanes = {
  edition: 'enterprise',
  codeLane: 'present',
  hostLane: 'absent',
  browserLane: 'absent',
  channelLane: 'present',
};
const APPLIANCE: ComposedLanes = {
  edition: 'community-local',
  codeLane: 'absent',
  hostLane: 'present',
  browserLane: 'present',
  channelLane: 'present',
};

describe('composeHelmsmanSurface — the channel lane (Plan 327 D7)', () => {
  it.each([
    ['the local edition', APPLIANCE],
    ['the hosted edition', HOSTED],
  ])(
    'offers channel.message.send in neither tier of %s while no channel app is set up',
    (_edition, lanes) => {
      const composed = composeHelmsmanSurface(registryDefaults(), {
        ...lanes,
        channelLane: 'absent',
      });
      expect(composed.coreOperations).not.toContain('channel.message.send');
      expect(composed.promotableOperations).not.toContain('channel.message.send');
    },
  );

  it('places it discoverable, never pinned, once the lane is composed', () => {
    for (const lanes of [APPLIANCE, HOSTED]) {
      const composed = composeHelmsmanSurface(registryDefaults(), lanes);
      expect(composed.promotableOperations).toContain('channel.message.send');
      expect(composed.coreOperations).not.toContain('channel.message.send');
    }
  });
});

describe('composeHelmsmanSurface', () => {
  it('returns the registry default for a hosted edition composing every lane, less the models on this computer', () => {
    const authored = registryDefaults();
    const composed = composeHelmsmanSurface(authored, {
      ...HOSTED,
      hostLane: 'present',
      browserLane: 'present',
    });

    expect(composed.coreOperations).toEqual([...authored.coreOperations]);
    expect(composed.promotableOperations).toEqual(
      HELMSMAN_DISCOVERY_PRESET.filter((op) => !op.startsWith('model.')),
    );
  });

  it('drops only the machine operations from the hosted ceiling while no machine is paired', () => {
    const authored = registryDefaults();
    const composed = composeHelmsmanSurface(authored, HOSTED);

    expect(composed.coreOperations).toEqual([...authored.coreOperations]);
    expect(composed.promotableOperations).toEqual(
      authored.promotableOperations.filter(
        (op) => !op.startsWith('host.') && !op.startsWith('browser.') && !op.startsWith('model.'),
      ),
    );
    expect(authored.promotableOperations.some((op) => op.startsWith('host.'))).toBe(true);
    expect(authored.promotableOperations.some((op) => op.startsWith('browser.'))).toBe(true);
  });

  it('names nothing in either tier that the edition does not compose', () => {
    const authored = registryDefaults();
    for (const lanes of [HOSTED, APPLIANCE, { ...APPLIANCE, hostLane: 'absent' as const }]) {
      const composed = composeHelmsmanSurface(authored, lanes);
      for (const op of [...composed.coreOperations, ...composed.promotableOperations]) {
        expect(isOperationComposed(op, lanes)).toBe(true);
      }
    }
    expect(authored.promotableOperations.some((op) => op.startsWith('code.'))).toBe(true);
  });

  it('pins exactly the basics in every edition (Plan 352 §3.1)', () => {
    const authored = registryDefaults();
    expect([...authored.coreOperations].sort()).toEqual(
      [
        'catalog.skill.search',
        'catalog.tool.promote',
        'catalog.tool.search',
        'memory.store.get',
        'workflow.run.start',
        'workflow.wait',
        'workflow.run.detail',
      ].sort(),
    );
    expect(authored.coreOperations).toEqual([...HELMSMAN_BASIC_OPERATIONS]);
    for (const lanes of [HOSTED, APPLIANCE, { ...APPLIANCE, hostLane: 'absent' as const }]) {
      expect(composeHelmsmanSurface(authored, lanes).coreOperations).toEqual([
        ...authored.coreOperations,
      ]);
    }
  });

  it('keeps every operation the basics left on demand promotable, none pinned', () => {
    const authored = registryDefaults();
    const composed = composeHelmsmanSurface(authored, APPLIANCE);
    for (const op of [
      'plan.node.create',
      'plan.node.update',
      'plan.node.get',
      'plan.node.list',
      'plan.node.link',
      'memory.store.query',
      'memory.context.list',
      'workflow.manage.get',
      'workflow.run.resume',
      'workflow.run.cancel',
      'proposal.get',
      'human.chat.ask',
      'human.action_center.focus',
      'search.web.search',
      'search.web.fetch',
      'catalog.tool.list',
      'host.harness.run',
      'host.file.list',
      'host.file.get',
      'browser.page.open',
      'model.runtime.status',
    ]) {
      expect(composed.promotableOperations, op).toContain(op);
      expect(composed.coreOperations, op).not.toContain(op);
    }
  });

  it('keeps every browser operation promotable on the local edition, as one bundle', () => {
    const composed = composeHelmsmanSurface(registryDefaults(), APPLIANCE);
    const browser = (ops: readonly string[]): string[] =>
      ops.filter((op) => op.startsWith('browser.')).sort();
    expect(browser(composed.coreOperations)).toEqual([]);
    expect(browser(composed.promotableOperations)).toEqual(
      [
        'browser.page.open',
        'browser.page.act',
        'browser.page.close',
        'browser.page.handoff',
        'browser.page.list',
        'browser.page.navigate',
        'browser.page.read',
        'browser.page.screenshot',
        'browser.page.snapshot',
        'browser.profile.list',
      ].sort(),
    );
  });

  it('keeps the machine writes and shell promotable on the local edition', () => {
    const authored = registryDefaults();
    const composed = composeHelmsmanSurface(authored, APPLIANCE);

    for (const op of [
      'host.file.put',
      'host.file.patch',
      'host.process.exec',
      'host.process.input',
      'host.process.inspect',
      'host.process.stop',
    ]) {
      expect(composed.promotableOperations).toContain(op);
    }

    const removed = authored.promotableOperations.filter(
      (op) => !composed.promotableOperations.includes(op),
    );
    const added = composed.promotableOperations.filter(
      (op) => !authored.promotableOperations.includes(op),
    );

    const uncomposed = authored.promotableOperations.filter((op) => op.startsWith('code.'));
    expect(uncomposed.length).toBeGreaterThan(0);
    expect(removed.sort()).toEqual([...uncomposed].sort());
    expect(added).toEqual([]);
  });

  it('keeps the local edition hosted-shaped while no machine is paired', () => {
    const authored = registryDefaults();
    const lanes = { ...APPLIANCE, hostLane: 'absent' as const };
    const composed = composeHelmsmanSurface(authored, lanes);

    expect(composed.coreOperations).toEqual([...authored.coreOperations]);
    expect(composed.promotableOperations).toEqual(
      authored.promotableOperations.filter((op) => isOperationComposed(op, lanes)),
    );
  });

  it('adds nothing twice when applied to an already composed surface', () => {
    const authored = registryDefaults();
    const once = composeHelmsmanSurface(authored, APPLIANCE);
    const twice = composeHelmsmanSurface(
      { coreOperations: once.coreOperations, promotableOperations: once.promotableOperations },
      APPLIANCE,
    );

    expect(twice).toEqual(once);
  });
});

describe('Helmsman does not hold workflow.manage.put', () => {
  it('is absent from the promotable set — skills reach the playbook through compose-skill', () => {
    expect(HELMSMAN_DISCOVERY_PRESET).not.toContain('workflow.manage.put');
  });
});
