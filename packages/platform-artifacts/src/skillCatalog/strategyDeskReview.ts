import { z } from 'zod';
import { type DeskLens } from './dailyTradingCycleLenses.js';
export { DESK_LENSES, type DeskLens } from './dailyTradingCycleLenses.js';
export const DESK_TALLY_RULE =
  'The desk approves candidates only after every blocking finding is resolved.';
export const LENS_NAMES: Record<DeskLens, string> = {
  fundamentals: 'fundamentals',
  macro: 'macro',
  technical: 'technical',
  priorLearnings: 'prior-learnings',
  priorDecisions: 'prior-decisions',
  risk: 'risk',
  principles: 'principles',
};
export const SetCandidateSchema = z
  .object({
    candidateId: z.string().min(1),
    instrument: z.string().min(1),
    direction: z.enum(['long', 'short']),
    hypothesisId: z.string().min(1),
  })
  .passthrough();
export type CandidateTally = z.infer<typeof SetCandidateSchema> & {
  approved: boolean;
  why: string;
};
