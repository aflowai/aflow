/**
 * The operator's rule: a direct agent call never defaults to an Anthropic
 * model. GLM-5.3 Flash (`glm-flash`) is the everyday default and Grok 4.7
 * (`grok`) the stronger tier. Anthropic serves the harness lane only, so a
 * default whose name places it in the harness lane is exempt.
 *
 * The guard reads every default a direct agent call takes from the platform:
 * the model state variable of each capability agent flow, the model list
 * those flows offer, every model field `EntityDirectivesSchema` fills in, the
 * `ai.agent.turn` default (`DEFAULT_AI_MODELS.text` and the step config that
 * applies it), and the model the `ai.agent.turn` catalog example names.
 * A model is Anthropic when the catalog resolves its ref to that provider.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_MODELS, createDefaultModelCatalog } from '@aflow/ai-client';
import {
  AgentStepConfigSchema,
  DEFAULT_CYBERNETIC_MODEL,
  EntityDirectivesSchema,
  getOperation,
} from '@aflow/schemas';

import {
  CAPABILITY_FLOWS,
  ML_PREDICTION_AGENT,
  type CapabilityFlowDefinition,
} from '../capabilityAgents.js';

const CAPABILITY_AGENTS_FILE = 'packages/platform-artifacts/src/capabilityAgents.ts';
const DIRECTIVES_FILE = 'packages/schemas/src/cybernetic/directives.ts';
const LIB_FILE = 'packages/lib/src/index.ts';
const AGENT_TURN_FILE = 'packages/schemas/src/runtime/agentTurn.ts';
const AI_OPERATIONS_FILE = 'packages/schemas/src/operations/ai.ts';

interface ModelDefault {
  file: string;
  name: string;
  modelRef: string;
}

const catalog = createDefaultModelCatalog();

function isHarnessLane(entry: ModelDefault): boolean {
  return /harness/i.test(entry.name);
}

function findAnthropicDefaults(defaults: readonly ModelDefault[]): string[] {
  return defaults
    .filter((entry) => !isHarnessLane(entry))
    .filter((entry) => catalog.getModel(entry.modelRef)?.provider === 'anthropic')
    .map(
      (entry) =>
        `${entry.file}: ${entry.name} names the Anthropic model '${entry.modelRef}'. ` +
        `A direct agent call defaults to 'glm-flash', or to 'grok' where it needs a stronger agent. ` +
        `Anthropic serves the harness lane only.`,
    );
}

function flowModelDefaults(flows: readonly CapabilityFlowDefinition[]): ModelDefault[] {
  return flows.flatMap((flow) =>
    flow.stateVariables
      .filter((variable) => variable.variableId === 'model')
      .flatMap((variable): ModelDefault[] => {
        const offered = variable.typeSchema['enum'];
        const offeredRefs = Array.isArray(offered)
          ? offered.filter((ref): ref is string => typeof ref === 'string')
          : [];
        const defaults: ModelDefault[] = offeredRefs.map((ref) => ({
          file: CAPABILITY_AGENTS_FILE,
          name: `${flow.flowId} model enum (MODEL_ENUM)`,
          modelRef: ref,
        }));
        if (typeof variable.defaultValue === 'string') {
          defaults.unshift({
            file: CAPABILITY_AGENTS_FILE,
            name: `${flow.flowId} model defaultValue`,
            modelRef: variable.defaultValue,
          });
        }
        return defaults;
      }),
  );
}

function directiveModelDefaults(value: unknown, path: readonly string[] = []): ModelDefault[] {
  if (typeof value === 'string') {
    const key = path[path.length - 1] ?? '';
    const parent = path[path.length - 2] ?? '';
    const holdsModel = /model$/i.test(key) || parent === 'modelDefaults';
    return holdsModel ? [{ file: DIRECTIVES_FILE, name: path.join('.'), modelRef: value }] : [];
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    directiveModelDefaults(child, [...path, key]),
  );
}

function agentTurnExampleModel(): ModelDefault[] {
  const example: unknown = getOperation('ai.agent.turn')?.usage.minimalExampleInput['model'];
  return typeof example === 'string'
    ? [{ file: AI_OPERATIONS_FILE, name: 'ai.agent.turn example model', modelRef: example }]
    : [];
}

const DIRECT_AGENT_DEFAULTS: ModelDefault[] = [
  ...flowModelDefaults([...CAPABILITY_FLOWS, ML_PREDICTION_AGENT]),
  { file: LIB_FILE, name: 'DEFAULT_AI_MODELS.text', modelRef: DEFAULT_AI_MODELS.text },
  {
    file: AGENT_TURN_FILE,
    name: 'AgentStepConfigSchema model default',
    modelRef: AgentStepConfigSchema.parse({}).model,
  },
  ...agentTurnExampleModel(),
  { file: DIRECTIVES_FILE, name: 'DEFAULT_CYBERNETIC_MODEL', modelRef: DEFAULT_CYBERNETIC_MODEL },
  ...directiveModelDefaults(
    EntityDirectivesSchema.parse({ version: 1, responsibility: 'Run the space.' }),
  ),
];

function modelRefOf(name: string): string | undefined {
  return DIRECT_AGENT_DEFAULTS.find((entry) => entry.name === name)?.modelRef;
}

describe('direct agent model defaults', () => {
  it('reads every default it guards, each one a model the catalog resolves', () => {
    const names = DIRECT_AGENT_DEFAULTS.map((entry) => entry.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'workflow-agent model defaultValue',
        'ml-prediction-agent model defaultValue',
        'DEFAULT_AI_MODELS.text',
        'AgentStepConfigSchema model default',
        'ai.agent.turn example model',
        'modelDefaults.default',
        'learningPolicy.coachFactsEnrichment.model',
      ]),
    );
    for (const entry of DIRECT_AGENT_DEFAULTS) {
      expect(
        catalog.getModel(entry.modelRef),
        `${entry.file}: ${entry.name} names '${entry.modelRef}', which the model catalog does not resolve`,
      ).toBeDefined();
    }
  });

  it('names no Anthropic model', () => {
    expect(findAnthropicDefaults(DIRECT_AGENT_DEFAULTS)).toEqual([]);
  });

  it('defaults to glm-flash, and to grok for the stronger workflow agent', () => {
    expect(modelRefOf('ml-prediction-agent model defaultValue')).toBe('glm-flash');
    expect(modelRefOf('workflow-agent model defaultValue')).toBe('grok');
    expect(modelRefOf('learningPolicy.coachFactsEnrichment.model')).toBe('glm-flash');
    expect(modelRefOf('DEFAULT_AI_MODELS.text')).toBe('glm-flash');
    expect(modelRefOf('AgentStepConfigSchema model default')).toBe('glm-flash');
    expect(modelRefOf('ai.agent.turn example model')).toBe('glm-flash');
    const ordering = DIRECT_AGENT_DEFAULTS.filter(
      (entry) => entry.name === 'workflow-agent model enum (MODEL_ENUM)',
    ).map((entry) => entry.modelRef);
    expect(ordering.slice(0, 2)).toEqual(['glm-flash', 'grok']);
  });

  it('fails on a planted Anthropic default and names its file and default', () => {
    const violations = findAnthropicDefaults([
      {
        file: DIRECTIVES_FILE,
        name: 'learningPolicy.coachFactsEnrichment.model',
        modelRef: 'haiku',
      },
      {
        file: CAPABILITY_AGENTS_FILE,
        name: 'workflow-agent model defaultValue',
        modelRef: 'sonnet',
      },
      { file: LIB_FILE, name: 'DEFAULT_AI_MODELS.text', modelRef: 'haiku' },
    ]);
    expect(violations).toHaveLength(3);
    expect(violations[2]).toContain(`${LIB_FILE}: DEFAULT_AI_MODELS.text`);
    expect(violations[0]).toContain(
      `${DIRECTIVES_FILE}: learningPolicy.coachFactsEnrichment.model`,
    );
    expect(violations[0]).toContain("'haiku'");
    expect(violations[1]).toContain(`${CAPABILITY_AGENTS_FILE}: workflow-agent model defaultValue`);
    expect(violations[1]).toContain("'sonnet'");
  });

  it('exempts the harness lane', () => {
    expect(
      findAnthropicDefaults([{ file: DIRECTIVES_FILE, name: 'harness.model', modelRef: 'sonnet' }]),
    ).toEqual([]);
  });
});
