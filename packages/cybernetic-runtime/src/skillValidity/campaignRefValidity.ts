import {
  CAMPAIGN_GOAL_DIRECTIONS,
  isCampaignRef,
  THRESHOLD_OPERATORS,
  type CampaignRef,
  type EvalCriterion,
  type SkillCampaignContract,
  type SkillDiagnostic,
  type WorkflowTask,
} from '@aflow/schemas';
import type { SkillCampaignChecks } from './skillValidity.js';
import { renderSkillDiagnostics } from './renderDiagnostics.js';

/** One parameterizable slot a `$campaign` ref may occupy. */
type CampaignSlot = { kind: 'number' } | { kind: 'enum'; allowed: readonly string[] };

interface CampaignRefSite {
  ref: CampaignRef;
  slot: CampaignSlot;
  /** Human-readable slot location for the diagnostic detail. */
  where: string;
  dimension: 'ref' | 'eval_linkage';
  taskId?: string | undefined;
  /** The eval-suite criterion holding the ref, when the site is one. */
  criterion?: { name: string; slot: 'operator' | 'target' } | undefined;
}

function thresholdCriterionRefSites(
  criterion: EvalCriterion,
  whereBase: string,
  dimension: 'ref' | 'eval_linkage',
  taskId: string | undefined,
  sites: CampaignRefSite[],
): void {
  if (criterion.type !== 'threshold') return;
  if (isCampaignRef(criterion.operator)) {
    sites.push({
      ref: criterion.operator,
      slot: { kind: 'enum', allowed: THRESHOLD_OPERATORS },
      where: `${whereBase}.operator`,
      dimension,
      taskId,
      criterion: { name: criterion.name, slot: 'operator' },
    });
  }
  if (isCampaignRef(criterion.target)) {
    sites.push({
      ref: criterion.target,
      slot: { kind: 'number' },
      where: `${whereBase}.target`,
      dimension,
      taskId,
      criterion: { name: criterion.name, slot: 'target' },
    });
  }
}

function collectCampaignRefSites(
  campaign: SkillCampaignChecks,
  taskCriteria: Readonly<Record<string, readonly EvalCriterion[]>>,
): CampaignRefSite[] {
  const sites: CampaignRefSite[] = [];

  if (campaign.goal?.type === 'numeric' && isCampaignRef(campaign.goal.direction)) {
    sites.push({
      ref: campaign.goal.direction,
      slot: { kind: 'enum', allowed: CAMPAIGN_GOAL_DIRECTIONS },
      where: 'manifest.goal.direction',
      dimension: 'ref',
      taskId: undefined,
    });
  }

  for (const outcome of campaign.outcomes ?? []) {
    const ev = outcome.evaluator;
    if (ev.type !== 'threshold') continue;
    if (isCampaignRef(ev.operator)) {
      sites.push({
        ref: ev.operator,
        slot: { kind: 'enum', allowed: THRESHOLD_OPERATORS },
        where: `outcome '${outcome.id}'.evaluator.operator`,
        dimension: 'ref',
        taskId: undefined,
      });
    }
    if (isCampaignRef(ev.target)) {
      sites.push({
        ref: ev.target,
        slot: { kind: 'number' },
        where: `outcome '${outcome.id}'.evaluator.target`,
        dimension: 'ref',
        taskId: undefined,
      });
    }
  }

  for (const criterion of campaign.goalCriteria ?? []) {
    thresholdCriterionRefSites(
      criterion,
      `goalCriteria '${criterion.name}'`,
      'eval_linkage',
      undefined,
      sites,
    );
  }
  for (const criterion of campaign.trajectoryCriteria ?? []) {
    thresholdCriterionRefSites(
      criterion,
      `trajectoryCriteria '${criterion.name}'`,
      'eval_linkage',
      undefined,
      sites,
    );
  }
  for (const [taskId, criteria] of Object.entries(taskCriteria)) {
    for (const criterion of criteria) {
      thresholdCriterionRefSites(
        criterion,
        `taskCriteria['${taskId}'] '${criterion.name}'`,
        'eval_linkage',
        taskId,
        sites,
      );
    }
  }

  return sites;
}

/** Pull the string-enum values out of a contract field's JSON Schema, if any. */
function fieldSchemaEnum(schema: Record<string, unknown>): string[] | null {
  const raw = schema['enum'];
  if (!Array.isArray(raw)) return null;
  const values = raw.filter((v): v is string => typeof v === 'string');
  return values.length === raw.length ? values : null;
}

export function validateCampaignParameterization(
  campaign: SkillCampaignChecks,
  taskCriteria: Readonly<Record<string, readonly EvalCriterion[]>> = {},
): SkillDiagnostic[] {
  const out: SkillDiagnostic[] = [];
  appendCampaignRefDiagnostics(campaign, taskCriteria, out);
  return out;
}

/**
 * A campaign contract or a campaign_input binding binds every run to a
 * campaign, and a campaign tracks a numeric or objective goal. Under a
 * subjective goal no run could bind one, so each is refused where the skill
 * is staged rather than at run start. The rule reads the contract and the
 * bindings, never the goal's text.
 */
export function appendCampaignGoalDiagnostics(
  campaign: SkillCampaignChecks,
  tasks: readonly WorkflowTask[],
  out: SkillDiagnostic[],
): void {
  if (campaign.goal?.type !== 'subjective') return;
  if (campaign.contract !== undefined) {
    out.push({
      code: 'campaign_contract_subjective_goal',
      dimension: 'graph',
      severity: 'error',
      detail:
        'The skill declares a campaign contract (manifest.campaign) on a subjective goal. ' +
        'A campaign tracks a numeric or objective goal, so no run of this skill could bind one.',
      fixHint:
        'Give the skill a numeric goal (metricKey + direction) or an objective goal (criteria), ' +
        'or remove manifest.campaign.',
    });
  }
  for (const task of tasks) {
    for (const [bindAs, binding] of Object.entries(task.inputBindings ?? {})) {
      if (binding.kind !== 'campaign_input') continue;
      out.push({
        code: 'campaign_input_subjective_goal',
        dimension: 'graph',
        severity: 'error',
        taskId: task.taskId,
        field: bindAs,
        detail:
          `Task '${task.taskId}' input "${bindAs}" binds campaign_input.${binding.path} on a skill with a subjective goal. ` +
          'A campaign tracks a numeric or objective goal, so no run of this skill has a campaign config to read.',
        fixHint:
          'Give the skill a numeric or objective goal, or rebind the input in the same patch: ' +
          '{ "kind": "literal", "value": … } for a fixed value, or run_input with a declared /runInputs entry.',
      });
    }
  }
}

function siteLocation(site: CampaignRefSite): { taskId?: string; criterionName?: string } {
  return {
    ...(site.taskId !== undefined ? { taskId: site.taskId } : {}),
    ...(site.criterion ? { criterionName: site.criterion.name } : {}),
  };
}

function unknownCampaignFieldDiagnostic(
  site: CampaignRefSite,
  contract: SkillCampaignContract | undefined,
): SkillDiagnostic {
  const key = site.ref.$campaign;
  const missing = contract
    ? `the campaign contract declares no field "${key}" ` +
      `(declared: ${Object.keys(contract.fields).join(', ') || '(none)'})`
    : 'the skill declares no campaign contract';
  const base = {
    code: 'campaign_ref_unknown_field',
    dimension: site.dimension,
    severity: 'error' as const,
    field: key,
    ...siteLocation(site),
  };
  if (site.criterion) {
    const scope =
      site.taskId !== undefined
        ? `task '${site.taskId}'`
        : site.where.startsWith('goalCriteria')
          ? 'goal criteria'
          : 'trajectory criteria';
    return {
      ...base,
      criterionName: site.criterion.name,
      detail:
        `Eval criterion '${site.criterion.name}' (${scope}) reads its ${site.criterion.slot} ` +
        `from campaign field "${key}", but ${missing}.`,
      fixHint:
        `Remove criterion '${site.criterion.name}' from the eval suite (eval.criterion.remove), ` +
        `or point its ${site.criterion.slot} at a declared field or a literal ` +
        `(eval.criterion.update), or declare "${key}" in the campaign contract again.`,
    };
  }
  return {
    ...base,
    detail: `${site.where} references "$campaign": "${key}", but ${missing}.`,
    fixHint: contract
      ? 'Reference a declared contract field, or add the field to manifest.campaign.fields.'
      : 'Declare manifest.campaign with the referenced field, or replace the ref with a literal.',
  };
}

/** One eval-suite criterion whose `$campaign` ref names a field the contract does not declare. */
export interface DanglingCampaignRefCriterion {
  name: string;
  scope: 'goal' | 'trajectory' | 'task';
  taskId?: string | undefined;
  /** The undeclared field keys the criterion reads. */
  fields: string[];
  /** The operator authored it, so an apply sourced from an agent may not remove it. */
  operatorOwned: boolean;
}

/**
 * Every suite criterion that reads a campaign field the contract does not
 * declare. A contract edit that drops a field either refuses or carries the
 * removal of exactly these criteria, so no suite is left reading a field that
 * is gone.
 */
export function findDanglingCampaignRefCriteria(
  contract: SkillCampaignContract | undefined,
  suite: {
    goalCriteria?: readonly EvalCriterion[] | undefined;
    trajectoryCriteria?: readonly EvalCriterion[] | undefined;
    taskCriteria?: Readonly<Record<string, readonly EvalCriterion[]>> | undefined;
  },
): DanglingCampaignRefCriterion[] {
  const declared = new Set(Object.keys(contract?.fields ?? {}));
  const out: DanglingCampaignRefCriterion[] = [];
  const visit = (
    criterion: EvalCriterion,
    scope: DanglingCampaignRefCriterion['scope'],
    taskId?: string,
  ): void => {
    if (criterion.type !== 'threshold') return;
    const slots: unknown[] = [criterion.operator, criterion.target];
    const fields = slots
      .filter((slot): slot is CampaignRef => isCampaignRef(slot))
      .map((ref) => ref.$campaign)
      .filter((key) => !declared.has(key));
    if (fields.length === 0) return;
    out.push({
      name: criterion.name,
      scope,
      ...(taskId !== undefined ? { taskId } : {}),
      fields: [...new Set(fields)],
      operatorOwned: criterion.source === 'operator',
    });
  };
  for (const c of suite.goalCriteria ?? []) visit(c, 'goal');
  for (const c of suite.trajectoryCriteria ?? []) visit(c, 'trajectory');
  for (const [taskId, criteria] of Object.entries(suite.taskCriteria ?? {})) {
    for (const c of criteria) visit(c, 'task', taskId);
  }
  return out;
}

/**
 * The refusal an operator reads when a `$campaign` ref does not resolve: which
 * criterion, in which suite, and what clears it. The first diagnostic leads,
 * because the stored copy of a ratification error is clamped.
 */
export function renderCampaignRefRefusal(
  diagnostics: readonly SkillDiagnostic[],
  opts: { suitePath?: string | undefined } = {},
): string {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const first = errors[0];
  if (!first) return renderSkillDiagnostics(diagnostics);
  const where =
    first.criterionName !== undefined && opts.suitePath !== undefined
      ? ` The criterion is in ${opts.suitePath}.`
      : '';
  const fix = first.fixHint ? ` To clear it: ${first.fixHint}` : '';
  const more =
    errors.length > 1
      ? ` ${String(errors.length - 1)} more: ${errors
          .slice(1)
          .map((d) => (d.criterionName !== undefined ? `criterion '${d.criterionName}'` : d.code))
          .join(', ')}.`
      : '';
  return `${first.detail}${where}${fix}${more}`;
}

export function appendCampaignRefDiagnostics(
  campaign: SkillCampaignChecks,
  taskCriteria: Readonly<Record<string, readonly EvalCriterion[]>>,
  out: SkillDiagnostic[],
): void {
  const contract = campaign.contract;
  const sites = collectCampaignRefSites(campaign, taskCriteria);

  for (const site of sites) {
    const field = contract?.fields[site.ref.$campaign];
    if (!field) {
      out.push(unknownCampaignFieldDiagnostic(site, contract));
      continue;
    }

    const refMap = site.ref.map;
    if (refMap !== undefined) {
      const enumValues = fieldSchemaEnum(field.schema);
      if (enumValues === null) {
        out.push({
          code: 'campaign_ref_map_incomplete',
          dimension: site.dimension,
          severity: 'error',
          field: site.ref.$campaign,
          ...siteLocation(site),
          detail:
            `${site.where} uses an enum-mapped ref on "$campaign": "${site.ref.$campaign}", but the ` +
            'field schema declares no string enum — a map is only checkable (and resolvable) over an enum.',
          fixHint: `Give "${site.ref.$campaign}" an enum schema (e.g. { "type": "string", "enum": [...] }).`,
        });
        continue;
      }
      const missing = enumValues.filter((v) => !Object.prototype.hasOwnProperty.call(refMap, v));
      if (missing.length > 0) {
        out.push({
          code: 'campaign_ref_map_incomplete',
          dimension: site.dimension,
          severity: 'error',
          field: site.ref.$campaign,
          ...siteLocation(site),
          detail:
            `${site.where}: map on "$campaign": "${site.ref.$campaign}" does not cover the field's ` +
            `enum — missing [${missing.join(', ')}]. An uncovered value fails resolution at read time.`,
          fixHint: `Add map entries for [${missing.join(', ')}].`,
        });
      }
      continue;
    }

    // Value ref — the field's schema must produce a slot-compatible value.
    if (site.slot.kind === 'number') {
      const type = field.schema['type'];
      if (type !== 'number' && type !== 'integer') {
        out.push({
          code: 'campaign_ref_type_mismatch',
          dimension: site.dimension,
          severity: 'error',
          field: site.ref.$campaign,
          ...siteLocation(site),
          detail:
            `${site.where} requires a number, but contract field "${site.ref.$campaign}" has ` +
            `schema type ${JSON.stringify(type)} — resolution would fail on every run.`,
          fixHint: `Make "${site.ref.$campaign}" numeric, or reference a numeric field.`,
        });
      }
    } else {
      const enumValues = fieldSchemaEnum(field.schema);
      const allowed = site.slot.allowed;
      const invalid = enumValues?.filter((v) => !allowed.includes(v)) ?? null;
      if (enumValues === null || (invalid !== null && invalid.length > 0)) {
        out.push({
          code: 'campaign_ref_type_mismatch',
          dimension: site.dimension,
          severity: 'error',
          field: site.ref.$campaign,
          ...siteLocation(site),
          detail:
            `${site.where} requires one of [${allowed.join(', ')}], but contract field ` +
            `"${site.ref.$campaign}" ` +
            (enumValues === null
              ? 'declares no string enum.'
              : `allows incompatible value(s) [${invalid!.join(', ')}].`),
          fixHint:
            `Add a "map" translating the field's enum to [${allowed.join(', ')}], or constrain the ` +
            'field schema enum to slot-compatible values.',
        });
      }
    }
  }

  // Placeholder-constant rule — only meaningful when a contract exists. On
  // the OUTCOME side it is scoped to the goal metric, mirroring
  // `resolveCampaignTargetBar`: the campaign bar is the threshold outcome ON
  // `goal.metricKey`, so a literal there is the §1b placeholder failure — but
  // a constant threshold on a NON-goal metric (e.g. `errorRate lte 0.01`) is
  // a legitimate fixed check and must not be blocked. Without a numeric goal
  // there is no bar to protect, so the outcome-side rule stays silent.
  if (contract) {
    const goalMetricKey = campaign.goal?.type === 'numeric' ? campaign.goal.metricKey : null;
    for (const outcome of campaign.outcomes ?? []) {
      const ev = outcome.evaluator;
      if (
        ev.type === 'threshold' &&
        typeof ev.target === 'number' &&
        goalMetricKey !== null &&
        ev.metric === goalMetricKey
      ) {
        out.push({
          code: 'placeholder_constant_in_parameterized_skill',
          dimension: 'ref',
          severity: 'error',
          detail:
            `Outcome '${outcome.id}' carries a literal numeric target (${String(ev.target)}) on the ` +
            `goal metric "${goalMetricKey}" of a campaign-contracted skill. The bar lives on the ` +
            'campaign — a literal here is a placeholder that every instance would be scored against ' +
            '(the Plan 195 §1b failure).',
          fixHint:
            'Replace with a $campaign reference, e.g. "target": { "$campaign": "<numericField>" }.',
        });
      }
    }
    for (const criterion of campaign.goalCriteria ?? []) {
      if (criterion.type === 'threshold' && typeof criterion.target === 'number') {
        out.push({
          code: 'placeholder_constant_in_parameterized_skill',
          dimension: 'eval_linkage',
          severity: 'error',
          detail:
            `Goal-tier criterion "${criterion.name}" carries a literal numeric target ` +
            `(${String(criterion.target)}) on a campaign-contracted skill. The bar lives on the ` +
            'campaign — reference it instead of baking a constant into the suite.',
          fixHint:
            'Replace with a $campaign reference, e.g. "target": { "$campaign": "<numericField>" }.',
        });
      }
    }
  }
}
