/**
 * The JSON-field filter a proposal listing sends, rendered through drizzle's
 * own Postgres dialect. No Postgres runs here, so this proves the text and the
 * guard order only, and not what Postgres returns for it.
 */
import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { buildJsonFieldCondition } from './memoryDocConditions.js';

const dialect = new PgDialect();

describe('buildJsonFieldCondition', () => {
  it('casts to jsonb only after the content proves valid jsonb', () => {
    const { sql, params } = dialect.sqlToQuery(
      buildJsonFieldCondition('status', ['proposed', 'stale']),
    );
    const guard = sql.indexOf('pg_input_is_valid(');
    const nul = sql.indexOf('strpos(');
    const cast = sql.indexOf('::jsonb');
    expect(sql.startsWith('(CASE WHEN ')).toBe(true);
    expect(guard).toBeGreaterThan(-1);
    expect(nul).toBeGreaterThan(guard);
    expect(cast).toBeGreaterThan(nul);
    expect(sql).toContain('ELSE true END)');
    expect(params).toEqual(['status', 'proposed', 'stale']);
    expect(sql).toContain('->> $1::text) IN ($2, $3)');
  });

  it('matches nothing for an empty set', () => {
    expect(dialect.sqlToQuery(buildJsonFieldCondition('status', [])).sql).toBe('false');
  });
});
