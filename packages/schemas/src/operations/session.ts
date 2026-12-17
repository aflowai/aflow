import { z } from 'zod';
import type { OperationRegistration } from '../catalog/operationCatalog.js';
import { buildOperationId } from '../catalog/operationId.js';

// ============================================================================
// session.turns.read — a session's agent turns, counts and names only
// ============================================================================

export const SESSION_TURNS_READ_OPERATION_ID = buildOperationId('session', 'turns', 'read');

export const SESSION_TURNS_DEFAULT_LIMIT = 50;
export const SESSION_TURNS_MAX_LIMIT = 200;
/** Generous against the encoded shape, an event position and a turn count. */
export const SESSION_TURNS_CURSOR_MAX_CHARS = 1024;

export const SessionTurnsOrderSchema = z.enum(['newest_first', 'oldest_first']);
export type SessionTurnsOrder = z.infer<typeof SessionTurnsOrderSchema>;

export const SessionTurnsReadInputSchema = z
  .object({
    sessionId: z
      .string()
      .uuid()
      .describe('The session to read: this conversation, or another session of this space.'),
    runId: z
      .string()
      .uuid()
      .optional()
      .describe(
        'A child run this session shows, such as a delegated Runner or a linked conversation. ' +
          'Given, the read returns each turn that run forwarded to this session. ' +
          'A run forwards its turns only while this session waits on it.',
      ),
    cursor: z
      .string()
      .min(1)
      .max(SESSION_TURNS_CURSOR_MAX_CHARS)
      .optional()
      .describe(
        '`next.cursor` from the page before, read with the same `order`. ' +
          'Absent, the read starts at the newest turn, or at the first with `oldest_first`.',
      ),
    order: SessionTurnsOrderSchema.default('newest_first').describe(
      '`newest_first` returns the latest turns first, and its cursor walks back to older turns. ' +
        '`oldest_first` starts at the first turn, and its cursor walks forward.',
    ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(SESSION_TURNS_MAX_LIMIT)
      .default(SESSION_TURNS_DEFAULT_LIMIT)
      .describe('The most turns one page returns.'),
  })
  .strict();
export type SessionTurnsReadInput = z.infer<typeof SessionTurnsReadInputSchema>;

/**
 * One agent turn as its events record it. Counts and names only: no message,
 * no tool argument and no tool result is ever part of it.
 */
export const SessionTurnSchema = z
  .object({
    index: z
      .number()
      .int()
      .min(1)
      .describe(
        'The turn’s place in the read, counted from 1 across every page. ' +
          'With `newest_first`, 1 is the newest turn. With `oldest_first`, 1 is the first turn.',
      ),
    at: z.string().datetime().describe('When the turn ended.'),
    model: z.string().optional(),
    promptTokens: z.number().int().min(0).optional(),
    completionTokens: z.number().int().min(0).optional(),
    totalTokens: z.number().int().min(0).optional(),
    costUsd: z
      .number()
      .min(0)
      .optional()
      .describe('Absent where the turn’s events carry no cost, or mark it unpriced.'),
    tools: z
      .array(z.string())
      .describe('The operations the turn called, in the order it called them. Empty for a reply.'),
  })
  .strict();
export type SessionTurn = z.infer<typeof SessionTurnSchema>;

export const SessionTurnsReadOutputSchema = z
  .object({
    sessionId: z.string().uuid(),
    runId: z.string().uuid().optional(),
    found: z
      .boolean()
      .describe('False when this space holds no session with this id. `turns` is then empty.'),
    turns: z.array(SessionTurnSchema),
    next: z
      .object({ cursor: z.string().min(1) })
      .strict()
      .optional()
      .describe('Present while events remain past this page: read again with this `cursor`.'),
  })
  .strict();
export type SessionTurnsReadOutput = z.infer<typeof SessionTurnsReadOutputSchema>;

export const SessionOperationRegistrations: OperationRegistration[] = [
  {
    stepType: 'session',
    group: 'turns',
    verb: 'read',
    name: 'Read Session Turns',
    actionLabel: 'Reading the session’s turns…',
    groupDisplayName: 'Session turns',
    groupDescription: 'The agent turns a session recorded, with their token counts and costs.',
    semanticDescription:
      'Read the agent turns of a session of this space, newest first unless `order` says otherwise. Each turn carries its time, model, token counts, cost and the operations it called.',
    tags: ['session', 'turns', 'cost', 'tokens', 'read'],
    idempotency: 'idempotent',
    mutates: false,
    usage: {
      oneLine: 'Read a session’s turns with their token counts, costs and tool names.',
      whenToUse: [
        'Count or price the turns of this conversation or another session of this space',
        'Compare what two sessions spent, turn by turn',
      ],
      whenNotToUse: [
        'Reading what a turn said — the read returns counts and names only',
        'Reading a skill run’s tasks and outputs — use workflow.run.detail',
      ],
      pitfalls: [
        'A result with `next` is one page: read again with `next.cursor` until `next` is absent',
        'A refused cursor names a position the session no longer holds, or was written by the other `order`. Read again without `cursor`',
        'A turn’s cost is absent where its events carry none, so a sum over turns is a lower bound',
        'With `runId`, a turn the child ended after this session stopped waiting on it is absent',
      ],
      minimalExampleInput: { sessionId: '00000000-0000-0000-0000-000000000000' },
    },
    accessMode: 'read',
    inputZod: SessionTurnsReadInputSchema,
    outputZod: SessionTurnsReadOutputSchema,
  },
];
