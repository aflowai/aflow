/** Filter predicates on memory documents that need more than a column comparison. */
import { sql, type SQL } from 'drizzle-orm';
import { memoryDocs } from '../schema/tenant.js';

/**
 * jsonb containment predicate for one property filter key, served by the
 * `properties jsonb_path_ops` GIN index (`@>` only). A scalar candidate `v`
 * matches when the stored value equals `v` OR is an array that contains `v` —
 * so each candidate expands to `(properties @> {k:v} OR properties @> {k:[v]})`.
 * An array of candidates is the OR of its members' predicates (any-of).
 */
export function buildPropertyCondition(
  key: string,
  value: string | number | boolean | Array<string | number | boolean>,
): SQL {
  const candidates = Array.isArray(value) ? value : [value];
  const perCandidate = candidates.map((candidate) => {
    const scalarDoc = JSON.stringify({ [key]: candidate });
    const arrayDoc = JSON.stringify({ [key]: [candidate] });
    return sql`(${memoryDocs.properties} @> ${scalarDoc}::jsonb OR ${memoryDocs.properties} @> ${arrayDoc}::jsonb)`;
  });
  return sql`(${sql.join(perCandidate, sql` OR `)})`;
}

/**
 * CASE, not AND, because Postgres does not promise to evaluate an AND's operands
 * in order, and one document that is not JSON would fail the whole query on the cast.
 */
export function buildJsonFieldCondition(key: string, anyOf: string[]): SQL {
  if (anyOf.length === 0) return sql`false`;
  const candidates = sql.join(
    anyOf.map((value) => sql`${value}`),
    sql`, `,
  );
  return sql`(CASE WHEN pg_input_is_valid(${memoryDocs.inlineContent}, 'jsonb') AND strpos(${memoryDocs.inlineContent}, '\\u0000') = 0 THEN (${memoryDocs.inlineContent}::jsonb ->> ${key}::text) IN (${candidates}) ELSE true END)`;
}
