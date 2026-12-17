import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

/** How lexical search reads a query: as written, or as any of its words. */
export type LexicalMatch = 'phrase' | 'anyTerm';

/**
 * The words of a natural-language query, for lexical search that matches a
 * document holding any of them rather than the whole sentence.
 *
 * Function words are dropped because a substring match on `the` or `what`
 * finds nearly every document. Postgres full-text search drops its own
 * stopwords, so this list serves the substring fallback, and it stays short
 * on purpose: a word left in only lowers a ranking, while a word wrongly
 * dropped can hide the one document asked for.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'about',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'how',
  'i',
  'in',
  'is',
  'it',
  'its',
  'me',
  'my',
  'of',
  'on',
  'or',
  'our',
  'so',
  'that',
  'the',
  'their',
  'there',
  'these',
  'this',
  'to',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'you',
  'your',
]);

/** Terms past this many add cost to every row the fallback scans and rarely change its order. */
export const MAX_LEXICAL_TERMS = 16;

/**
 * Lowercased, de-duplicated letter-and-digit runs of `query`, without
 * stopwords. A query made only of stopwords keeps them, so it still matches
 * something rather than nothing.
 */
export function lexicalTerms(query: string): string[] {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
  const content = words.filter((w) => !STOPWORDS.has(w));
  return (content.length > 0 ? content : words).slice(0, MAX_LEXICAL_TERMS);
}

/** What a substring search looks for: the query as written, or each of its words. */
export function substringNeedles(query: string, match: LexicalMatch | undefined): string[] {
  return match === 'anyTerm' ? lexicalTerms(query) : [query];
}

/**
 * The tsquery a full-text search matches, or null when the query has no word
 * to match. `phrase` reads web-search syntax with every word required.
 * `anyTerm` ORs the words: `tsquery || tsquery` is OR, and a word that is
 * only a stopword folds to an empty query the OR drops.
 */
export function fullTextQuery(query: string, match: LexicalMatch | undefined): SQL | null {
  if (match !== 'anyTerm') return sql`websearch_to_tsquery('english', ${query})`;
  const terms = lexicalTerms(query);
  if (terms.length === 0) return null;
  return sql`(${sql.join(
    terms.map((t) => sql`plainto_tsquery('english', ${t})`),
    sql` || `,
  )})`;
}

/** Up to 60 characters either side of the first needle the text holds, else its opening. */
export function snippetAround(text: string, needles: readonly string[]): string {
  const lowerText = text.toLowerCase();
  for (const needle of needles) {
    const idx = lowerText.indexOf(needle.toLowerCase());
    if (idx < 0) continue;
    const start = Math.max(0, idx - 60);
    const end = Math.min(text.length, idx + needle.length + 60);
    return (start > 0 ? '...' : '') + text.substring(start, end) + (end < text.length ? '...' : '');
  }
  return text.substring(0, 200);
}

/**
 * A predicate true where any column holds any needle, and the count of
 * needles a row holds, for ranking.
 */
export function substringMatch(
  needles: readonly string[],
  columns: readonly AnyColumn[],
): { anyMatch: SQL; matchedTerms: SQL<number> } {
  const matches = needles.map((needle) => {
    const pattern = `%${needle}%`;
    return sql`(${sql.join(
      columns.map((c) => sql`${c} ILIKE ${pattern}`),
      sql` OR `,
    )})`;
  });
  return {
    anyMatch: sql`(${sql.join(matches, sql` OR `)})`,
    matchedTerms: sql<number>`(${sql.join(
      matches.map((m) => sql`(CASE WHEN ${m} THEN 1 ELSE 0 END)`),
      sql` + `,
    )})::int`,
  };
}

/** What marking a document to embed again resets. */
export const PENDING_AGAIN = {
  embeddingStatus: 'pending',
  embeddingError: null,
  embeddingRefused: false,
} as const;
