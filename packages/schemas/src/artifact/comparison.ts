/**
 * The comparison a condition grammar reads: `<lhs> <op> <literal>`. A
 * transition edge's `when` shares it with a workflow task's `when` and
 * `poll.until`. Each caller parses its own left side.
 */

export type ComparisonOp = '==' | '!=' | '>' | '>=' | '<' | '<=';

export type PredicateLiteral =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'null'; value: null };

export interface SplitComparison {
  /** The left side, trimmed and unparsed. */
  lhs: string;
  op: ComparisonOp;
  rhs: PredicateLiteral;
}

export interface SplitComparisonOptions {
  /** Read `===` and `!==` as `==` and `!=`. Without it, either one is outside the grammar. */
  strictEqualityAliases?: boolean;
}

const COMPARISON_OPERATOR_PATTERN = /(===|!==|==|!=|>=|<=|>|<)/;
const NUMBER_LITERAL = /^-?\d+(\.\d+)?$/;

function parseComparisonLiteral(raw: string): PredicateLiteral | null {
  const s = raw.trim();
  const quoted = /^'([^']*)'$/.exec(s) ?? /^"([^"]*)"$/.exec(s);
  if (quoted) return { kind: 'string', value: quoted[1] ?? '' };
  if (s === 'true') return { kind: 'boolean', value: true };
  if (s === 'false') return { kind: 'boolean', value: false };
  // `null` matches a value that is null. A missing path is not null, and
  // each grammar's evaluator says what a comparison on one yields.
  if (s === 'null') return { kind: 'null', value: null };
  if (NUMBER_LITERAL.test(s)) return { kind: 'number', value: parseFloat(s) };
  return null;
}

/** Whether an expression holds a comparison operator. */
export function hasComparisonOperator(expression: string): boolean {
  return COMPARISON_OPERATOR_PATTERN.test(expression);
}

/**
 * Split a comparison at its first operator and parse the literal on its
 * right. Returns null where no operator is found or the literal is outside
 * the grammar. It also returns null where an ordering operator meets a literal
 * that is not a number.
 */
export function splitComparison(
  expression: string,
  options: SplitComparisonOptions = {},
): SplitComparison | null {
  const trimmed = expression.trim();
  const opMatch = COMPARISON_OPERATOR_PATTERN.exec(trimmed);
  if (!opMatch) return null;
  const rawOp = opMatch[1] ?? '';
  if ((rawOp === '===' || rawOp === '!==') && options.strictEqualityAliases !== true) return null;
  const op = (rawOp === '===' ? '==' : rawOp === '!==' ? '!=' : rawOp) as ComparisonOp;
  const rhs = parseComparisonLiteral(trimmed.slice(opMatch.index + rawOp.length));
  if (!rhs) return null;
  // Ordering operators are numeric-only. Equality applies to every literal kind.
  if (rhs.kind !== 'number' && op !== '==' && op !== '!=') return null;
  return { lhs: trimmed.slice(0, opMatch.index).trim(), op, rhs };
}
