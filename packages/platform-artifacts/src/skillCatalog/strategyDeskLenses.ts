/**
 * One review round of the desk: seven lens agents side by side, each with its
 * own focus and the same tools as the strategist, so each can check a claim
 * against the data. The tally is code, run by the round's decision task, so
 * no agent folds the verdicts.
 */
import { out, runInput, SKIP } from './localPrShepherdWiring.js';
import { DESK_REVIEW_LENSES, deskLensTask } from './strategyDeskProse.js';
import {
  countTaskId,
  lensResultSchema,
  lensTaskId,
  proposeTaskId,
} from './strategyDeskRules.js';
import { DESK_LENSES, LENS_NAMES, type DeskLens } from './strategyDeskTally.js';
import { READ_GOALS_TASK_ID, READ_PRINCIPLES_TASK_ID } from './strategyPrinciples.js';
import { DESK_AGENT_CONTEXT, READ_STRATEGY_TASK_ID } from './tradingStrategyDoc.js';

/** A round's lenses run only where its strategist proposed candidates. */
export const reviewing = (round: number) => ({
  expression: `tasks.${countTaskId(round)}.output.decision == 'review'`,
  onMissingRef: SKIP,
});

function lensTask(lens: DeskLens, round: number) {
  const principles = lens === 'principles';
  return {
    taskId: lensTaskId(lens, round),
    name: `Review round ${String(round)}: ${LENS_NAMES[lens]}`,
    goal: deskLensTask(lens),
    type: 'agent' as const,
    dependsOn: [
      countTaskId(round),
      READ_STRATEGY_TASK_ID,
      ...(principles ? [READ_GOALS_TASK_ID, READ_PRINCIPLES_TASK_ID] : []),
    ],
    when: reviewing(round),
    // A lens with no result is silent, and silence approves.
    optional: true,
    inputs: { focus: DESK_REVIEW_LENSES[lens], round },
    inputBindings: {
      tradingDay: runInput('tradingDay'),
      candidates: out(proposeTaskId(round), 'candidates'),
      strategy: out(READ_STRATEGY_TASK_ID, 'content'),
      ...(principles
        ? {
            goals: out(READ_GOALS_TASK_ID, 'content'),
            principles: out(READ_PRINCIPLES_TASK_ID, 'content'),
          }
        : {}),
    },
    context: DESK_AGENT_CONTEXT,
    outputContract: { schema: lensResultSchema(lens) },
  };
}

/** The seven lens tasks of one round. */
export const lensTasks = (round: number) => DESK_LENSES.map((lens) => lensTask(lens, round));

/** What a round's decision reads from its lenses: each verdict list and summary. A lens that failed binds nothing. */
export function lensBindings(round: number) {
  return Object.fromEntries(
    DESK_LENSES.flatMap((lens) => [
      [`verdicts_${lens}`, out(lensTaskId(lens, round), 'verdicts')],
      [`summary_${lens}`, out(lensTaskId(lens, round), 'summary')],
    ]),
  );
}
