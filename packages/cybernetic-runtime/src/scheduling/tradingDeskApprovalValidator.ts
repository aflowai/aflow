import { z } from 'zod';
import { registerValidator } from '@aflow/schemas';
import { deskApprovalIssues } from '@aflow/platform-artifacts';

/**
 * The Strategy Desk's severity gate on its desk-run output: no candidate it
 * returns carries an unresolved critical or major finding. A refusal goes
 * back to the desk session, which revises, answers or drops the candidate.
 *
 * The ref is spelled here, not read from the skill at load, because suites
 * that mock `@aflow/platform-artifacts` still load this module. The rule is
 * read when a validation runs, for the same reason.
 */
export const TRADING_DESK_APPROVAL_VALIDATOR_REF = 'trading.desk-approval' as const;

const DeskApprovalSchema = z.unknown().superRefine((output, ctx) => {
  for (const issue of deskApprovalIssues(output)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: issue.path, message: issue.message });
  }
});

registerValidator(TRADING_DESK_APPROVAL_VALIDATOR_REF, DeskApprovalSchema);
