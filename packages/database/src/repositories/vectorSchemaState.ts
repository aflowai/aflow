/**
 * The SQLSTATEs a vector read raises on a Postgres that lacks pgvector or a
 * model's embedding column. Migration 6 skips those columns when the extension
 * is absent, so each names a supported schema state rather than an outage.
 */
const VECTOR_SCHEMA_ABSENT_CODES = new Set([
  // undefined_column: `c.embedding_1536` was never added.
  '42703',
  // undefined_object: type "vector" does not exist.
  '42704',
  // undefined_function: operator `<=>` does not exist.
  '42883',
]);

/**
 * Whether a failed vector read failed because the schema has no vector
 * support. Drizzle wraps the driver's error, so the cause chain is searched.
 * Any other failure, a refused connection included, answers false.
 */
export function isVectorSchemaAbsent(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && VECTOR_SCHEMA_ABSENT_CODES.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * The hits of hybrid search's two settled reads. A failed read rejects the
 * search, because settling it to [] would report an unreadable store as no
 * match. The one exception is a vector read on a schema without vector
 * support, a supported state in which full text alone answers.
 */
export function hybridLegResults<Hit>(
  vectorHits: PromiseSettledResult<Hit[]>,
  ftsHits: PromiseSettledResult<Hit[]>,
): { vectorResults: Hit[]; ftsResults: Hit[] } {
  if (ftsHits.status === 'rejected') throw ftsHits.reason;
  if (vectorHits.status === 'fulfilled') {
    return { vectorResults: vectorHits.value, ftsResults: ftsHits.value };
  }
  if (isVectorSchemaAbsent(vectorHits.reason)) {
    return { vectorResults: [], ftsResults: ftsHits.value };
  }
  throw vectorHits.reason;
}
