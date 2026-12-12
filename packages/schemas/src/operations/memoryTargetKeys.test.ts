import { describe, it, expect } from 'vitest';
import {
  MemoryGetInputSchema,
  MemoryPatchInputSchema,
  MemoryDeleteInputSchema,
  MemoryPutInputSchema,
} from './memory.js';

function issueMessages(result: { success: boolean; error?: { issues: { message: string }[] } }) {
  return result.error?.issues.map((i) => i.message) ?? [];
}

describe('arguments written inside target', () => {
  const PATH = '/run/outputs/0537_0/data';

  it('lifts view and jsonPath out of a get target instead of dropping them', () => {
    const r = MemoryGetInputSchema.safeParse({
      target: { path: PATH, view: 'content', jsonPath: 'title' },
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.target).toEqual({ path: PATH });
      expect(r.data.view).toBe('content');
      expect(r.data.jsonPath).toBe('title');
    }
  });

  it('lifts every read option and ifMissing out of a get target', () => {
    const r = MemoryGetInputSchema.safeParse({
      target: {
        path: PATH,
        maxBytes: 4000,
        itemRange: { start: 0, count: 5 },
        ifMissing: 'absent',
      },
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.maxBytes).toBe(4000);
      expect(r.data.itemRange).toEqual({ start: 0, count: 5 });
      expect(r.data.ifMissing).toBe('absent');
    }
  });

  it('accepts a read option written in both places with one value', () => {
    const r = MemoryGetInputSchema.safeParse({
      target: { path: PATH, view: 'content' },
      view: 'content',
    });
    expect(r.success).toBe(true);
  });

  it('refuses a read option written in both places with two values, naming where it belongs', () => {
    const r = MemoryGetInputSchema.safeParse({
      target: { path: PATH, view: 'content' },
      view: 'stat',
    });
    expect(r.success).toBe(false);
    expect(issueMessages(r).some((m) => /view belongs beside target/.test(m))).toBe(true);
  });

  it('refuses a key in a get target that the operation does not take', () => {
    const r = MemoryGetInputSchema.safeParse({ target: { path: PATH, format: 'json' } });
    expect(r.success).toBe(false);
    expect(
      issueMessages(r).some((m) =>
        m.includes('target takes only id, path, version, expectedContentHash'),
      ),
    ).toBe(true);
  });

  it('leaves the caller input unmodified', () => {
    const input = { target: { path: PATH, view: 'content' } };
    MemoryGetInputSchema.parse(input);
    expect(input).toEqual({ target: { path: PATH, view: 'content' } });
  });

  it('lifts expectedHash out of a patch target so the guard still applies', () => {
    const r = MemoryPatchInputSchema.safeParse({
      target: { path: '/notes/a.md', expectedHash: 'h1' },
      patch: { type: 'text_patch', lineRange: { startLine: 0, endLine: 1 }, replacement: 'x' },
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.target).toEqual({ path: '/notes/a.md' });
      expect(r.data.expectedHash).toBe('h1');
    }
  });

  it('lifts recursive and expectedHash out of a delete target', () => {
    const r = MemoryDeleteInputSchema.safeParse({
      target: { path: '/notes', recursive: true, expectedHash: 'h1' },
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.recursive).toBe(true);
      expect(r.data.expectedHash).toBe('h1');
    }
  });

  it('refuses a key in a delete target that the operation does not take', () => {
    const r = MemoryDeleteInputSchema.safeParse({ target: { path: '/notes', force: true } });
    expect(r.success).toBe(false);
    expect(issueMessages(r).some((m) => m.includes('target takes only id, path'))).toBe(true);
  });

  it('lifts every key of a put target, not only path', () => {
    const r = MemoryPutInputSchema.safeParse({
      target: { path: '/notes/a.md', content: 'hello', docType: 'markdown' },
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.path).toBe('/notes/a.md');
      expect(r.data.content).toEqual({ inlineText: 'hello' });
      expect(r.data.docType).toBe('markdown');
    }
  });

  it('refuses a put target whose path differs from the top-level path', () => {
    const r = MemoryPutInputSchema.safeParse({
      path: '/notes/a.md',
      target: { path: '/notes/b.md' },
      content: 'hello',
    });
    expect(r.success).toBe(false);
    expect(issueMessages(r).some((m) => /path belongs beside target/.test(m))).toBe(true);
  });
});
