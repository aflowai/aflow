/**
 * The grammar of a transition edge's `when` (NextStepEdgeSchema.when): its
 * parser, its evaluator and the save-time parse.
 */

/**
 * Context a transition edge's `when` reads. Its keys are the roots a path may
 * start with — the orchestrator supplies `output` and `state`.
 */
export type TransitionConditionContext = Record<string, unknown>;

/** The roots a saved `when` path may start with. */
export const TRANSITION_CONDITION_ROOTS = ['output', 'state'] as const;

type TransitionComparisonOp = '==' | '!=' | '>' | '>=' | '<' | '<=';

type TransitionPathSegment = { kind: 'key'; key: string } | { kind: 'index'; index: number };

export type ParsedTransitionCondition =
  | { kind: 'truthy'; path: TransitionPathSegment[]; negated: boolean }
  | {
      kind: 'comparison';
      path: TransitionPathSegment[];
      op: TransitionComparisonOp;
      rhs: string | number | boolean | null;
    };

const TRANSITION_OPERATOR_PATTERN = /(===|!==|==|!=|>=|<=|>|<)/;
const TRANSITION_SEGMENT_PATTERN = /^([A-Za-z_$][\w$-]*)?((?:\[\d+\])*)$/;
const TRANSITION_INDEXER_PATTERN = /\[(\d+)\]/g;
const TRANSITION_NUMBER_LITERAL = /^-?\d+(\.\d+)?$/;

function parseTransitionPath(raw: string): TransitionPathSegment[] | null {
  const path = raw.trim();
  if (path.length === 0) return null;
  const segments: TransitionPathSegment[] = [];
  for (const rawSegment of path.split('.')) {
    const match = TRANSITION_SEGMENT_PATTERN.exec(rawSegment);
    if (!match) return null;
    const key = match[1] ?? '';
    const indexers = match[2] ?? '';
    // A path starts with a context key, and no segment is empty.
    if (key.length === 0 && (indexers.length === 0 || segments.length === 0)) return null;
    if (key.length > 0) segments.push({ kind: 'key', key });
    for (const idx of indexers.matchAll(TRANSITION_INDEXER_PATTERN)) {
      segments.push({ kind: 'index', index: Number(idx[1]) });
    }
  }
  return segments;
}

function parseTransitionLiteral(raw: string): { value: string | number | boolean | null } | null {
  const s = raw.trim();
  const quoted = /^'([^']*)'$/.exec(s) ?? /^"([^"]*)"$/.exec(s);
  if (quoted) return { value: quoted[1] ?? '' };
  if (s === 'true') return { value: true };
  if (s === 'false') return { value: false };
  if (s === 'null') return { value: null };
  if (TRANSITION_NUMBER_LITERAL.test(s)) return { value: parseFloat(s) };
  return null;
}

/**
 * Parse a transition edge's `when`. Returns null for anything outside the
 * grammar on `NextStepEdgeSchema.when`.
 */
export function parseTransitionCondition(expression: string): ParsedTransitionCondition | null {
  const trimmed = expression.trim();
  const opMatch = TRANSITION_OPERATOR_PATTERN.exec(trimmed);
  if (!opMatch) {
    const negated = trimmed.startsWith('!');
    const path = parseTransitionPath(negated ? trimmed.slice(1) : trimmed);
    return path ? { kind: 'truthy', path, negated } : null;
  }
  const rawOp = opMatch[1] ?? '';
  const path = parseTransitionPath(trimmed.slice(0, opMatch.index));
  const rhs = parseTransitionLiteral(trimmed.slice(opMatch.index + rawOp.length));
  if (!path || !rhs) return null;
  const op = (rawOp === '===' ? '==' : rawOp === '!==' ? '!=' : rawOp) as TransitionComparisonOp;
  if (op !== '==' && op !== '!=' && typeof rhs.value !== 'number') return null;
  return { kind: 'comparison', path, op, rhs: rhs.value };
}

/**
 * Why a `when` falls outside the grammar, or null when it parses and its path
 * starts with a root the orchestrator supplies. Saving refuses such an edge,
 * because it would evaluate false at every run and never fire.
 */
export function transitionConditionError(expression: string): string | null {
  const parsed = parseTransitionCondition(expression);
  if (!parsed) {
    return (
      `Transition condition "${expression}" is outside the grammar. Write <path>, ` +
      `!<path>, or <path> <op> <literal>, with ops == != > >= < <= and a quoted ` +
      `string, number, true, false or null.`
    );
  }
  const root = parsed.path[0];
  const roots: readonly string[] = TRANSITION_CONDITION_ROOTS;
  if (root?.kind !== 'key' || !roots.includes(root.key)) {
    return (
      `Transition condition "${expression}" reads a path that starts with neither ` +
      `"output" nor "state".`
    );
  }
  return null;
}

/**
 * Why a `when` on an onFailure edge cannot route, or null when it can. A failed
 * step has no output, so a condition on `output` would read a missing path at
 * every run: a negated one always holds, and any other never does.
 */
export function failureTransitionConditionError(expression: string): string | null {
  const root = parseTransitionCondition(expression)?.path[0];
  if (root?.kind !== 'key' || root.key !== 'output') return null;
  return (
    `Transition condition "${expression}" is on an onFailure edge and reads "output", ` +
    `but a failed step has no output. An onFailure condition reads only "state".`
  );
}

function readTransitionPath(
  context: TransitionConditionContext,
  path: TransitionPathSegment[],
): unknown {
  let cursor: unknown = context;
  for (const segment of path) {
    if (segment.kind === 'key') {
      if (cursor === null || typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
      if (!Object.prototype.hasOwnProperty.call(cursor, segment.key)) return undefined;
      cursor = (cursor as Record<string, unknown>)[segment.key];
    } else {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[segment.index];
    }
  }
  return cursor;
}

/**
 * Evaluate a transition edge's `when` against a context. An expression outside
 * the grammar, or a comparison on a missing path, is false, so the edge is
 * skipped rather than taken on a condition nobody can read.
 */
export function evaluateTransitionCondition(
  expression: string,
  context: TransitionConditionContext,
): boolean {
  const parsed = parseTransitionCondition(expression);
  if (!parsed) return false;
  const value = readTransitionPath(context, parsed.path);
  if (parsed.kind === 'truthy') {
    return parsed.negated ? !value : Boolean(value);
  }
  if (value === undefined) return false;
  const { op, rhs } = parsed;
  if (op === '==') return value === rhs;
  if (op === '!=') return value !== rhs;
  if (typeof value !== 'number' || typeof rhs !== 'number') return false;
  if (op === '>') return value > rhs;
  if (op === '>=') return value >= rhs;
  if (op === '<') return value < rhs;
  return value <= rhs;
}
