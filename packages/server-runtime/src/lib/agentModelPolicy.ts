/**
 * The models a tenant lets a space assign to a cybernetic role.
 *
 * Every ref is compared as its catalog id. Refs reach these gates in whichever
 * spelling the caller used — a space may hold `sonnet`, the picker writes
 * `claude-sonnet-5-5`, and an admin may enable either — so comparing the strings
 * as given would let a model be enabled under one name and rejected under
 * another. Resolution happens here, in the one place both the governance route
 * and the space write path read, because `@aflow/schemas` cannot reach the
 * catalog to do it itself.
 */
import { createDefaultModelCatalog } from '@aflow/ai-client';
import {
  CLERK_AUTO,
  CLERK_SPACE_DEFAULT,
  DEFAULT_CYBERNETIC_MODEL,
  NON_AGENT_MODEL_ROLES,
  effectiveAgentModelRefs,
  type EditionId,
} from '@aflow/schemas';

/** The catalog id behind a ref, or undefined when it names no model. */
export function canonicalModelId(ref: string): string | undefined {
  return createDefaultModelCatalog().getModel(ref)?.id;
}

/**
 * Catalog ids a space may assign, given whatever the tenant stored.
 *
 * In the local edition a tenant following the platform recommendation may also
 * assign the catalog's models on this computer (Plan 323 D18): nothing is
 * billed for them and the machine is the operator's own, so holding them back
 * until a tenant names its own set would leave an operator with no cloud key
 * nothing to run. A tenant that named its set is held to it, as everywhere.
 */
export function allowedModelIds(
  stored: readonly string[] | null | undefined,
  edition: EditionId,
): Set<string> {
  const ids = new Set<string>();
  if (!(stored && stored.length > 0) && edition === 'community-local') {
    for (const model of createDefaultModelCatalog().listModels('ollama')) ids.add(model.id);
  }
  for (const ref of effectiveAgentModelRefs(stored)) {
    const id = canonicalModelId(ref);
    // An unresolvable stored ref is dropped rather than compared literally: it
    // names no model, so nothing can legitimately match it.
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * A ref is allowed when the model it names is. An unresolvable ref is refused —
 * it cannot run either way, and saying so at the write is the earlier failure.
 */
export function isModelIdAllowed(ref: string, allowed: ReadonlySet<string>): boolean {
  const id = canonicalModelId(ref);
  return id !== undefined && allowed.has(id);
}

/** A live chat model that can hold an agent turn, for write-time validation. */
export function isAssignableAgentModel(ref: string): boolean {
  const model = createDefaultModelCatalog().getModel(ref);
  return model !== undefined && model.capabilities.chat && model.deprecated !== true;
}

/**
 * The model a new space starts on: the platform default when the tenant allows
 * it, otherwise the first model it does.
 */
export function tenantDefaultModelId(allowed: ReadonlySet<string>): string | undefined {
  const platformDefault = canonicalModelId(DEFAULT_CYBERNETIC_MODEL);
  if (platformDefault && allowed.has(platformDefault)) return platformDefault;
  return [...allowed][0];
}

/**
 * Replace role assignments the caller never made.
 *
 * `modelDefaults.default` carries a Zod default, so a create request that never
 * mentions a model still arrives naming `glm-flash`. A tenant that excludes it
 * would otherwise fail every ordinary space creation with a teaching error
 * about a choice the caller never made. `chosenRoles` are the roles present in
 * the request as it arrived on the wire, before validation filled anything in —
 * those the caller did pick, and those stay put for the gate to accept or
 * refuse on their merits.
 */
/**
 * A role value that names a resolution strategy rather than a model.
 *
 * The Clerk's `auto` and `space_default` assign nothing, so there is no ref for
 * an allowlist to permit, refuse, or substitute. Read as refs they resolve to
 * nothing: the gate rejects every save the picker's own default can make, and
 * the default-filler quietly replaces the operator's "pick one for me" with a
 * pinned foreground model.
 */
export function isRoleModeNotRef(role: string, value: string): boolean {
  return role === 'clerk' && (value === CLERK_AUTO || value === CLERK_SPACE_DEFAULT);
}

/**
 * Whether the agent-model allowlist governs this role's value. A mode assigns
 * no model, and an embedding model is no agent model: substituting a chat
 * model for an embedding ref would leave memory naming a model that writes no
 * vectors.
 */
export function isAgentModelAssignment(role: string, value: string): boolean {
  return !isRoleModeNotRef(role, value) && !NON_AGENT_MODEL_ROLES.has(role);
}

export function withTenantDefaultModels<
  T extends { modelDefaults?: Record<string, string | undefined> },
>(directives: T, allowed: ReadonlySet<string>, chosenRoles: ReadonlySet<string>): T {
  const fallback = tenantDefaultModelId(allowed);
  const defaults = directives.modelDefaults;
  if (!fallback || !defaults) return directives;

  let changed = false;
  const next: Record<string, string | undefined> = { ...defaults };
  for (const [role, ref] of Object.entries(defaults)) {
    if (ref === undefined || !isAgentModelAssignment(role, ref)) continue;
    if (isModelIdAllowed(ref, allowed)) continue;
    // The caller named this one. Substituting would hand them a space running
    // a model they did not pick; the gate refuses it instead.
    if (chosenRoles.has(role)) continue;
    next[role] = fallback;
    changed = true;
  }

  return changed ? { ...directives, modelDefaults: next } : directives;
}
