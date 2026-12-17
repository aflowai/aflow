import type { StagedChange } from './stagedChange.js';

/**
 * A graph/goal/task edit to the skill itself — the kinds where an unconfirmed
 * causal guess would durably mutate the workflow. Eval-suite, block, and
 * informational kinds are out of scope: they don't rewrite the procedure.
 */
export function kindIsWorkflowChange(kind: StagedChange['kind']): boolean {
  return kind === 'workflow_refinement' || kind === 'context_strategy';
}

export function kindRequiresWarrant(kind: StagedChange['kind']): boolean {
  switch (kind) {
    case 'workflow_refinement':
    case 'eval_criterion_change':
    case 'context_strategy':
    case 'learning_merge':
      return true;
    case 'pattern_flag':
    case 'platform_issue':
    case 'workflow_block':
    case 'directive_amendment':
    case 'skill_compose':
    case 'capability_binding':
    case 'store_install':
    case 'artifact_update':
    case 'eval_case_draft':
      // A drafted case states what it requires and carries checks that must
      // survive the authoring gate. That IS its evidence; a causal warrant is
      // what a Coach-inferred change to a running skill needs, and this is not
      // one.
      return false;
    default: {
      const exhaustive: never = kind;
      void exhaustive;
      return false;
    }
  }
}

export function kindRequiresApplyPreview(kind: StagedChange['kind']): boolean {
  return kind === 'workflow_refinement' || kind === 'eval_criterion_change';
}
