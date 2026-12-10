/**
 * A chat id rides Redis streams as a raw field, and the stream reader
 * JSON-parses every field. `ChatIdSchema` therefore refuses every id JSON can
 * read, and keeps every other printable id, a UUID that starts with a digit
 * included.
 */
import { describe, expect, it } from 'vitest';

import { ChatIdSchema } from './chatId.js';

function readsAsJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

const REFUSED = [
  '17',
  '42',
  '0',
  '-3',
  '1.5',
  '2e10',
  '-0.25E-3',
  'true',
  'false',
  'null',
  '"chat-a"',
  '{"chat":1}',
  '[1]',
  '{}',
];

const ACCEPTED = [
  'chat-17',
  'chat-a',
  '3f2a9c1e-0b7d-4c8e-9f10-2a3b4c5d6e7f',
  '12345678-1234-4123-8123-123456789abc',
  '17a',
  '017',
  '1.',
  '.5',
  '0x11',
  'True',
  'nullable',
  'truest',
  '_17',
  '+17',
];

describe('ChatIdSchema', () => {
  it.each(REFUSED)('refuses %s, which a stream reader would parse as JSON', (id) => {
    expect(readsAsJson(id)).toBe(true);
    const parsed = ChatIdSchema.safeParse(id);
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain('chat-17');
  });

  it.each(ACCEPTED)('accepts %s, which a stream reader keeps as a string', (id) => {
    expect(readsAsJson(id)).toBe(false);
    expect(ChatIdSchema.safeParse(id).success).toBe(true);
  });

  it('still refuses a space and an empty id', () => {
    expect(ChatIdSchema.safeParse('chat a').success).toBe(false);
    expect(ChatIdSchema.safeParse('').success).toBe(false);
  });
});
