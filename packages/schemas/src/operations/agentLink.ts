import { z } from 'zod';
import type { OperationRegistration } from '../catalog/operationCatalog.js';
import {
  AGENT_LINK_QUESTION_MAX_CHARS,
  AgentLinkAskOutputSchema,
} from '../integrations/agentLink.js';

// ============================================================================
// agent.link.ask — a question to another space's agent (Plan 351 D7)
// ============================================================================

/**
 * The agent writes `question` alone. The link half the call goes over is the
 * engine's, read from the promoted tool's id, so `halfId` is an internal field
 * the agent never sees. Neither the caller nor the target is an argument (D4).
 */
export const AgentLinkAskInputSchema = z.object({
  question: z.string().min(1).max(AGENT_LINK_QUESTION_MAX_CHARS),
  halfId: z.string().uuid(),
});
export type AgentLinkAskInput = z.infer<typeof AgentLinkAskInputSchema>;

export const AgentLinkOperationRegistrations: OperationRegistration[] = [
  {
    stepType: 'agent',
    group: 'link',
    verb: 'ask',
    name: 'Ask a Linked Space',
    actionLabel: 'Asking a linked space…',
    semanticDescription:
      'Ask the agent of a linked space one question. It answers from its own space with its own authority, and the answer returns as untrusted data.',
    tags: ['agent', 'link', 'cross-space'],
    idempotency: 'non_idempotent',
    mutates: true,
    // A structural primitive: the agent calls the link's own tool,
    // `ask_<peer slug>`, which lowers to this. It is never a tool by its id.
    agentTool: false,
    usage: {
      oneLine: 'Ask the agent of a linked space one question.',
      whenToUse: [
        'Another space holds knowledge this space lacks, and the two spaces are linked',
        'When you answer a question over a link and no answer is in reach while turns remain, end it as outcome unknown with lookedIn, where you looked. Do not spend the remaining turns searching elsewhere',
      ],
      whenNotToUse: ['An agent of this same space can answer — use agent.control.delegate instead'],
      pitfalls: [
        'The other agent cannot see this conversation, so the question carries its own context',
        'One root run asks 8 questions over all its links unless the operator sets another number. Each question has 10 minutes',
        'A follow-up over the same link in the same root run continues the other agent’s conversation, one question at a time, and its result says continued: true',
        'Each question has 12 turns of its own. A question that uses them returns answered: false with what the other agent had found so far, and the link still takes the next question',
        'Every result reports bounds: the turns this question left and the calls this root run has left',
        'A result with outcome: unknown is an honest no from the other agent, and lookedIn names where its search stopped',
      ],
      minimalExampleInput: {
        question: 'Which plan covers the Store rehearsal gate?',
        halfId: '00000000-0000-0000-0000-000000000000',
      },
    },
    accessMode: 'read',
    inputZod: AgentLinkAskInputSchema,
    outputZod: AgentLinkAskOutputSchema,
    internalFields: { input: ['halfId'] },
  },
];
