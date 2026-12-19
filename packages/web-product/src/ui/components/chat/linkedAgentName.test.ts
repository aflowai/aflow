/**
 * The name a chat shows for each side of a linked exchange. Both spaces run a
 * Helmsman, so the space tells them apart wherever it is not the one viewed.
 */
import { describe, expect, it } from 'vitest';
import type { Message } from '../../lib/types.js';
import { isLinkedQuestion, messageSenderName, messageSubflowLabel } from './linkedAgentName.js';

const TRADING_JOE = 'tj-space';
const FULL_CIRCLE = 'fc-space';
const asker = { spaceId: TRADING_JOE, spaceName: 'Trading Joe', agentName: 'Helmsman' };
const answerer = { spaceId: FULL_CIRCLE, spaceName: 'Full Circle', agentName: 'Helmsman' };

function message(fields: Partial<Message>): Message {
  return {
    id: 'm1',
    role: 'assistant',
    content: 'x',
    timestamp: '2026-12-18T00:00:00Z',
    ...fields,
  };
}

describe('the asking space sees the answering agent with its space', () => {
  const answer = message({ senderName: 'Helmsman', subflowLabel: 'Helmsman', linkParty: answerer });

  it('names the answer and its cluster "Helmsman · Full Circle"', () => {
    expect(messageSenderName(answer, TRADING_JOE)).toBe('Helmsman · Full Circle');
    expect(messageSubflowLabel(answer, TRADING_JOE)).toBe('Helmsman · Full Circle');
  });

  it('leaves its own agent bare', () => {
    expect(messageSenderName(message({ senderName: 'Helmsman' }), TRADING_JOE)).toBe('Helmsman');
  });
});

describe('the answering space sees the asking agent with its space', () => {
  const question = message({ role: 'user', content: 'Which plan?', linkParty: asker });

  it('reads the question as the asking agent\'s, named "Helmsman · Trading Joe"', () => {
    expect(isLinkedQuestion(question)).toBe(true);
    expect(messageSenderName(question, FULL_CIRCLE)).toBe('Helmsman · Trading Joe');
  });

  it('leaves the answering agent bare in its own space', () => {
    const reply = message({ senderName: 'Helmsman' });
    expect(messageSenderName(reply, FULL_CIRCLE)).toBe('Helmsman');
    expect(isLinkedQuestion(message({ role: 'user', content: 'hi' }))).toBe(false);
  });
});

describe('a party of the space being viewed', () => {
  it('shows the bare name', () => {
    expect(messageSenderName(message({ linkParty: answerer }), FULL_CIRCLE)).toBe('Helmsman');
  });
});
