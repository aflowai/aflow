/**
 * A stale item takes the same audience split as any other: a reader who
 * cannot answer it gets the one-line notice, not a resolution card whose
 * controls are all disabled.
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { ActionCenterItem } from '../../hooks/use-action-center-types.js';
import type { UseActionCenterResult } from '../../hooks/use-action-center.js';

vi.mock('@aflow/design-system', () => {
  const tag = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return { Badge: tag, Column: tag, Row: tag, Text: tag };
});
vi.mock('../actionCenter/ActionCenterLane.js', () => ({
  ActionCenterItemCard: ({ item }: { item: ActionCenterItem }) =>
    createElement('article', { 'data-card': item.id }),
}));
vi.mock('../actionCenter/CarrierFailures.js', () => ({ CarrierFailures: () => null }));
vi.mock('../actionCenter/WithheldItems.js', () => ({ WithheldItems: () => null }));
vi.mock('../actionCenter/AssignControl.js', () => ({ AssignControl: () => null }));
vi.mock('../actionCenter/ItemText.js', () => ({
  ItemTitleText: ({ item }: { item: ActionCenterItem }) => item.title,
}));
vi.mock('../../hooks/use-space-people.js', () => ({ useSpacePeople: () => () => undefined }));
vi.mock('./WorkbenchSection.js', () => ({
  WorkbenchSection: ({ children, meta }: { children: ReactNode; meta?: ReactNode }) =>
    createElement('section', null, createElement('header', null, meta), children),
}));

const { WorkbenchNeedsAttention } = await import('./WorkbenchNeedsAttention.js');

function staleItem(id: string, allowedActions: ActionCenterItem['allowedActions']) {
  return {
    id,
    title: `Question ${id}`,
    allowedActions,
    stale: { reason: 'The run was cancelled.' },
  } as unknown as ActionCenterItem;
}

function render(stale: ActionCenterItem[]): string {
  const state = {
    lanes: { connections: [], approvals: [], inputs: [], stale },
    withheld: [],
    counts: { withheld: 0 },
  } as unknown as UseActionCenterResult;
  return renderToStaticMarkup(createElement(WorkbenchNeedsAttention, { state, spaceId: 'space' }));
}

it('gives a reader who cannot answer a stale item the one-line notice', () => {
  const html = render([staleItem('step:viewer', ['reassign'])]);
  expect(html).not.toContain('data-card');
  expect(html).not.toContain('No longer needed');
  expect(html).toContain('Question step:viewer');
});

it('keeps the whole card for a reader who can dismiss a stale item', () => {
  const html = render([staleItem('step:admin', ['dismiss', 'reassign'])]);
  expect(html).toContain('data-card="step:admin"');
  expect(html).toContain('No longer needed: The run was cancelled.');
});

it('counts a withheld approval in the Pending badge, though no card shows it', () => {
  const state = {
    lanes: { connections: [], approvals: [], inputs: [], stale: [] },
    withheld: [{ id: 'step:big', kind: 'human_approval', reason: 'Over its limit.' }],
    counts: { withheld: 1 },
  } as unknown as UseActionCenterResult;
  const html = renderToStaticMarkup(
    createElement(WorkbenchNeedsAttention, { state, spaceId: 'space' }),
  );
  expect(html).toContain('<header><div>1</div></header>');
});
