import { SpaceContextSchema, stableHash, toJsonSchemaSync } from '@aflow/schemas';

let shape: string | undefined;

/**
 * The fingerprint of the SpaceContext shape this build writes, derived from
 * its schema. A cached context stamped with another fingerprint was built by
 * code that wrote another shape. A deploy that changes the shape therefore
 * rebuilds each running conversation's block on its next turn, not after the
 * one-hour TTL.
 */
export function spaceContextShape(): string {
  shape ??= stableHash(toJsonSchemaSync(SpaceContextSchema)).slice(0, 16);
  return shape;
}
