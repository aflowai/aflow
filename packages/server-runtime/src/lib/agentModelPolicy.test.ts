import { describe, it, expect } from 'vitest';
import {
  allowedModelIds,
  canonicalModelId,
  isModelIdAllowed,
  tenantDefaultModelId,
  withTenantDefaultModels,
} from './agentModelPolicy.js';
import { offListAgentModelRefs } from '../routes/spacesShared.js';

const GLM_ID = 'accounts/fireworks/models/glm-5p3-flash';

describe('canonical comparison', () => {
  it('resolves an alias and an id to the same model', () => {
    expect(canonicalModelId('luna')).toBe('gpt-6-luna');
    expect(canonicalModelId('gpt-6-luna')).toBe('gpt-6-luna');
    expect(canonicalModelId('glm-flash')).toBe(GLM_ID);
  });

  it('admits a directive alias against an allowlist stored as ids', () => {
    // The gate's original bug: default directives held `glm-pro`, the Settings
    // page saves catalog ids, and comparing the strings refused the same model.
    const allowed = allowedModelIds([GLM_ID], 'enterprise');
    expect(isModelIdAllowed('glm-flash', allowed)).toBe(true);
    expect(isModelIdAllowed(GLM_ID, allowed)).toBe(true);
  });

  it('admits an id against an allowlist stored as an alias', () => {
    const allowed = allowedModelIds(['luna'], 'enterprise');
    expect(isModelIdAllowed('gpt-6-luna', allowed)).toBe(true);
  });

  it('still refuses a model the tenant did not enable', () => {
    expect(isModelIdAllowed('claude-sonnet-5-5', allowedModelIds(['luna'], 'enterprise'))).toBe(
      false,
    );
  });

  it('refuses a ref that names no model', () => {
    expect(isModelIdAllowed('not-a-model', allowedModelIds(['luna'], 'enterprise'))).toBe(false);
  });

  it('falls back to the platform recommendations when the tenant never chose', () => {
    const recommended = allowedModelIds(null, 'enterprise');
    expect(isModelIdAllowed('claude-haiku-4-5', recommended)).toBe(true);
    expect(isModelIdAllowed(GLM_ID, recommended)).toBe(true);
    // The recommendation names each provider's cost tier, so a tenant that never
    // chose cannot move a space onto a mid or frontier tier.
    expect(isModelIdAllowed('claude-sonnet-5-5', recommended)).toBe(false);
  });
});

describe('tenantDefaultModelId', () => {
  it('keeps the platform default when the tenant allows it', () => {
    expect(tenantDefaultModelId(allowedModelIds([GLM_ID, 'gpt-6-luna'], 'enterprise'))).toBe(
      GLM_ID,
    );
  });

  it('picks one the tenant does allow when the platform default is excluded', () => {
    expect(tenantDefaultModelId(allowedModelIds(['gpt-6-luna'], 'enterprise'))).toBe('gpt-6-luna');
  });
});

describe('withTenantDefaultModels', () => {
  const NONE: ReadonlySet<string> = new Set();

  it('rehomes a default the caller never named', () => {
    // Space creation carries `glm-flash` from a Zod default even when the caller
    // never named a model; without this every create would 400 for a tenant
    // that excludes GLM.
    const allowed = allowedModelIds(['gemini-3.8-flash'], 'enterprise');
    const out = withTenantDefaultModels({ modelDefaults: { default: 'glm-flash' } }, allowed, NONE);
    expect(out.modelDefaults?.['default']).toBe('gemini-3.8-flash');
  });

  it('leaves an explicitly requested model alone, even the platform default', () => {
    // Substituting here would hand the caller a space running a model they did
    // not choose; the gate refuses the request instead.
    const allowed = allowedModelIds(['gemini-3.8-flash'], 'enterprise');
    const out = withTenantDefaultModels(
      { modelDefaults: { default: 'glm-flash' } },
      allowed,
      new Set(['default']),
    );
    expect(out.modelDefaults?.['default']).toBe('glm-flash');
  });

  it('leaves a deliberately chosen other model alone for the gate to refuse', () => {
    const allowed = allowedModelIds(['gemini-3.8-flash'], 'enterprise');
    const out = withTenantDefaultModels(
      { modelDefaults: { default: 'claude-sonnet-5-5' } },
      allowed,
      new Set(['default']),
    );
    expect(out.modelDefaults?.['default']).toBe('claude-sonnet-5-5');
  });

  it('leaves an allowed default untouched', () => {
    const allowed = allowedModelIds([GLM_ID], 'enterprise');
    const out = withTenantDefaultModels({ modelDefaults: { default: 'glm-flash' } }, allowed, NONE);
    expect(out.modelDefaults?.['default']).toBe('glm-flash');
  });

  it('rehomes only the roles the caller left unnamed', () => {
    const allowed = allowedModelIds(['gpt-6-luna'], 'enterprise');
    const out = withTenantDefaultModels(
      { modelDefaults: { default: 'glm-flash', runner: 'glm-flash', coach: 'gpt-6-luna' } },
      allowed,
      new Set(['runner']),
    );
    expect(out.modelDefaults).toEqual({
      default: 'gpt-6-luna',
      runner: 'glm-flash',
      coach: 'gpt-6-luna',
    });
  });
});

describe('the Clerk against the same gate', () => {
  const recommended = { ids: allowedModelIds(null, 'enterprise'), explicit: false };

  it('lets every value its picker can produce be saved', () => {
    // Each of these was refused before the gate learned the role: the two
    // modes resolve to no model at all, and several small models the Clerk
    // exists to use are absent from the foreground lineup.
    for (const value of ['auto', 'space_default', 'glm-flash', 'haiku', 'gpt-mini']) {
      expect(offListAgentModelRefs({ modelDefaults: { clerk: value } }, recommended)).toEqual([]);
    }
  });

  it('still holds the Clerk to a tenant that named its own set', () => {
    const strict = { ids: allowedModelIds(['sonnet'], 'enterprise'), explicit: true };
    expect(offListAgentModelRefs({ modelDefaults: { clerk: 'glm-flash' } }, strict)).toEqual([
      'glm-flash',
    ]);
    // The modes stay assignable: they name no model, so there is nothing for
    // an allowlist to refuse. Resolution honours the same set at run time and
    // reports that it found nothing permitted.
    expect(offListAgentModelRefs({ modelDefaults: { clerk: 'auto' } }, strict)).toEqual([]);
  });

  it('does not widen any other role', () => {
    expect(offListAgentModelRefs({ modelDefaults: { helmsman: 'gpt-mini' } }, recommended)).toEqual(
      ['gpt-mini'],
    );
  });

  it('leaves a Clerk mode alone when filling tenant defaults', () => {
    // The filler runs before the gate. Reading `auto` as an unassignable ref
    // replaces the operator's "pick one for me" with a pinned foreground model.
    const allowed = allowedModelIds([GLM_ID], 'enterprise');
    const filled = withTenantDefaultModels(
      { modelDefaults: { clerk: 'auto', helmsman: 'some-retired-model' } },
      allowed,
      new Set<string>(),
    );
    expect(filled.modelDefaults).toEqual({
      clerk: 'auto',
      helmsman: tenantDefaultModelId(allowed),
    });
  });
});

describe('the memory embedding model beside the agent roles', () => {
  const strict = { ids: allowedModelIds(['sonnet'], 'enterprise'), explicit: true };

  it('is neither refused nor substituted by the agent allowlist', () => {
    expect(
      offListAgentModelRefs({ modelDefaults: { embedding: 'qwen-embedding' } }, strict),
    ).toEqual([]);
    const filled = withTenantDefaultModels(
      { modelDefaults: { embedding: 'qwen-embedding' } },
      allowedModelIds([GLM_ID], 'enterprise'),
      new Set<string>(),
    );
    expect(filled.modelDefaults).toEqual({ embedding: 'qwen-embedding' });
  });
});

describe('models on this computer', () => {
  it('may be assigned in the local edition by a tenant following the recommendation', () => {
    expect(isModelIdAllowed('gemma-local', allowedModelIds(null, 'community-local'))).toBe(true);
  });

  it('are held to a tenant that named its own set, and absent from the hosted edition', () => {
    expect(isModelIdAllowed('gemma-local', allowedModelIds(['sonnet'], 'community-local'))).toBe(
      false,
    );
    expect(isModelIdAllowed('gemma-local', allowedModelIds(null, 'enterprise'))).toBe(false);
  });
});
