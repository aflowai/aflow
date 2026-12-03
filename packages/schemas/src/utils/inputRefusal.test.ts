import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PlanNodeCardSchema, PlanNodeCreateSchema } from '../cybernetic/plan.js';
import { describeInputIssues, describeInputType } from './inputRefusal.js';

function refusalOf(schema: z.ZodTypeAny, input: unknown): string {
  const parsed = schema.safeParse(input);
  if (parsed.success) throw new Error('the input was accepted');
  return describeInputIssues(schema, parsed.error.issues);
}

const NODE = { kind: 'decide', title: 't', goal: 'g', criteria: 'c' };
const CARD = {
  change: { today: 'Prose.', after: 'A card.' },
  why: ['The operator reads the decision.'],
  affects: ['The plan rail.'],
  risks: [],
  questions: [],
  notDoing: [],
};

describe('describeInputIssues', () => {
  it('names every field of the card, with its type and meaning, when a card lacks affects', () => {
    const { affects: _affects, ...card } = CARD;
    const message = refusalOf(PlanNodeCreateSchema, { ...NODE, card });
    expect(message).toMatch(
      /^- card\.affects: Required\. It takes a list of text\. What it affects/,
    );
    expect(message).toContain('`card` takes these fields:');
    for (const field of Object.keys(PlanNodeCardSchema.innerType().shape)) {
      expect(message).toMatch(new RegExp(`\\n  - ${field} \\((required|optional)\\): `));
    }
    expect(message).toContain('  - change (required): an object {today, after}. What changes');
    expect(message).toContain('  - waitsOn (optional): an object {reason, decision}.');
  });

  it('lists the outer card and the inner object for an issue two levels down', () => {
    const message = refusalOf(PlanNodeCreateSchema, {
      ...NODE,
      card: { ...CARD, change: { today: 'Prose.' } },
    });
    expect(message).toContain('- card.change.after: Required.');
    expect(message).toContain('`card` takes these fields:');
    expect(message).toContain('`card.change` takes these fields:');
  });

  it('lists the allowed kinds for a missing kind and for an unknown one', () => {
    const missing = refusalOf(PlanNodeCreateSchema, { title: 't', goal: 'g', criteria: 'c' });
    expect(missing).toBe('- kind: Required. It takes one of execute, investigate, decide.');
    const unknown = refusalOf(PlanNodeCreateSchema, { ...NODE, kind: 'run' });
    expect(unknown).toContain('It takes one of execute, investigate, decide.');
  });

  it('lists the card’s fields when the card holds a key it does not take', () => {
    const message = refusalOf(PlanNodeCreateSchema, { ...NODE, card: { ...CARD, doneWhen: 'x' } });
    expect(message).toContain('`card` takes these fields:');
  });

  it('leaves a refinement’s own message as it stands', () => {
    const message = refusalOf(PlanNodeCreateSchema, {
      ...NODE,
      kind: 'execute',
      liveCheck: { pullRequest: 'https://example.test/pr/1' },
    });
    expect(message).toBe('- kind: A live check must have kind `investigate`.');
  });

  it('describes types in words', () => {
    expect(describeInputType(z.number().int().optional())).toBe('a whole number');
    expect(describeInputType(z.union([z.string(), z.boolean()]))).toBe('text or true or false');
    expect(describeInputType(z.record(z.unknown()))).toBe('an object');
  });
});
