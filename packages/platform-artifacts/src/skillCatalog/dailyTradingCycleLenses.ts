/** Review lenses shared by the desk and campaign successor. */
export const REVIEWER_VERDICTS = ['approved', 'revise', 'rejected'] as const;

export const DESK_LENSES = [
  'fundamentals',
  'macro',
  'technical',
  'priorLearnings',
  'priorDecisions',
  'risk',
  'principles',
] as const;
export type DeskLens = (typeof DESK_LENSES)[number];
