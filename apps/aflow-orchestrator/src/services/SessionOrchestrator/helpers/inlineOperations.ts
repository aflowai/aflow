export function isInlineOperation(operationId: string): boolean {
  return (
    operationId.startsWith('catalog.') ||
    operationId.startsWith('platform.') ||
    operationId.startsWith('space.manage.') ||
    operationId === 'space.autonomy.update' ||
    operationId.startsWith('agent.manage.') ||
    operationId.startsWith('agent.schedule.') ||
    operationId.startsWith('guardrail.') ||
    operationId.startsWith('workflow.') ||
    operationId.startsWith('learner.') ||
    operationId.startsWith('proposal.') ||
    operationId.startsWith('skill.compose.') || // 104f
    operationId.startsWith('capability.binding.') || // 104g
    operationId.startsWith('capability.validate.') ||
    operationId.startsWith('integration.registry.') ||
    operationId.startsWith('integration.simulation.') ||
    operationId.startsWith('store.listing.') ||
    operationId.startsWith('plan.') ||
    operationId.startsWith('model.') ||
    operationId === 'eval.dataset.get' ||
    operationId === 'eval.dataset.list' ||
    operationId === 'eval.case.promote' ||
    operationId === 'eval.case.propose' ||
    operationId === 'eval.criterion.propose' ||
    operationId === 'eval.batch.run' ||
    operationId === 'eval.batch.get' ||
    operationId === 'eval.batch.compare' ||
    operationId === 'eval.batch.list' ||
    operationId === 'api.definition.list' ||
    operationId.startsWith('api.definition.') ||
    operationId.startsWith('api.binding.') ||
    operationId.startsWith('api.webhook.') ||
    operationId === 'agent.control.run_step' ||
    operationId === 'agent.control.delegate' ||
    operationId === 'agent.link.ask' ||
    operationId === 'session.turns.read' ||
    operationId === 'agent.control.resume' ||
    operationId === 'agent.control.end' ||
    operationId === 'agent.control.submit_output' ||
    operationId === 'agent.control.draft_patch' ||
    operationId === 'agent.control.draft_get' ||
    operationId === 'agent.control.signal_blocked' ||
    operationId === 'mcp.tool.discover' ||
    operationId === 'mcp.tool.promote' ||
    operationId === 'mcp.binding.consent' ||
    operationId === 'mcp.binding.get' ||
    operationId === 'mcp.binding.list' ||
    operationId === 'mcp.binding.upsert' ||
    operationId === 'mcp.binding.delete' ||
    operationId === 'mcp.server.upsert' ||
    operationId === 'mcp.server.get' ||
    operationId === 'mcp.server.list' ||
    operationId === 'mcp.server.delete' ||
    operationId === 'human.chat.ask' ||
    operationId === 'human.action_center.focus' ||
    operationId === 'artifact.inspect.list' ||
    operationId === 'artifact.inspect.read'
  );
}

export const WORKFLOW_TASK_SAFE_INLINE_OPERATIONS: ReadonlySet<string> = new Set([
  // compose-skill workflow tasks
  'skill.compose.prepare_surface',
  'skill.compose.validate_task_graph',
  'skill.compose.validate_source_coverage',
  'skill.compose.assemble_workflow',
  'skill.compose.propose',
  'capability.validate.grants',
  // eval-suite-design workflow task: proposes, never writes
  'eval.case.propose',
  // bind-capability workflow tasks
  'capability.binding.propose',
  'store.listing.install',
  'workflow.learn',
  // Waits on the run it starts, no deeper than MAX_WORKFLOW_RUN_DEPTH; the waiter answers the task
  'workflow.run.start',
  // Always fails its own task, with the reason it was handed
  'workflow.run.fail',
  // Read the space's runs, one bounded page, or one run by id; write nothing
  'workflow.run.list',
  'workflow.run.detail',
  // Pure: picks a decision from the rules and the state it is handed
  'workflow.run.decide',
  // Pure: computes a value from the arguments it is handed through a registered deriver
  'workflow.run.derive',
  // Reads a campaign's stored docs through a registered reader; writes nothing
  'workflow.campaign.read',
  // Reads the space's campaigns, or one skill's run ledger, one bounded page
  'workflow.campaign.list',
  'workflow.ledger.get',
  // A campaign's lifecycle in the task's space, by the same rules an agent call meets
  'workflow.campaign.start',
  'workflow.campaign.end',
  'agent.schedule.snooze',
  // Reads one schedule of the space
  'agent.schedule.get',
  // Reads the space's API definitions with each endpoint's method, never a credential or a tier. Writes nothing
  'api.definition.list',
  // Writes as the creator of the grant the task's run executes under, never the task's synthetic session
  'agent.schedule.create',
]);

export function isWorkflowTaskSafeInlineOperation(operationId: string): boolean {
  return WORKFLOW_TASK_SAFE_INLINE_OPERATIONS.has(operationId);
}

/** The safelist as a stable list, for the guard that pins it to `isInlineOperation`. */
export const WORKFLOW_TASK_SAFE_INLINE_OPERATION_IDS: readonly string[] = [
  ...WORKFLOW_TASK_SAFE_INLINE_OPERATIONS,
];
