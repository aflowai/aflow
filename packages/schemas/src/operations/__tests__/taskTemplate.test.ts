import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  analyzeInputTemplate,
  isTemplateBindNode,
  readTemplateOperatorNode,
  substituteTemplateBinds,
  templateContainsSubstitution,
  TemplateSubstitutionError,
  WorkflowTaskSchema,
} from '../workflow.js';

// ---------------------------------------------------------------------------
// Bind-node grammar
// ---------------------------------------------------------------------------

describe('isTemplateBindNode', () => {
  it('accepts exactly { $bind: "<name>" }', () => {
    expect(isTemplateBindNode({ $bind: 'token' })).toBe(true);
  });

  it.each([
    [{ $bind: 'x', extra: 1 }, 'extra keys'],
    [{ $bind: 42 }, 'non-string value'],
    [{ $bind: '' }, 'empty string'],
    [['$bind'], 'array'],
    ['$bind', 'string'],
    [null, 'null'],
    [{}, 'empty object'],
  ])('rejects %j (%s)', (value) => {
    expect(isTemplateBindNode(value)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Analyzer
// ---------------------------------------------------------------------------

describe('analyzeInputTemplate', () => {
  it('collects nested binds with dotted + indexed paths (Kaggle finalize shape)', () => {
    const template = {
      serverId: 'kaggle',
      toolName: 'submit_to_competition',
      arguments: {
        request: {
          competitionName: { $bind: 'competitionName' },
          blobFileTokens: [{ $bind: 'blobToken' }],
          submissionDescription: { $bind: 'message' },
        },
      },
    };
    const analysis = analyzeInputTemplate(template);
    expect(analysis.malformed).toEqual([]);
    expect(analysis.binds).toEqual([
      { bindAs: 'competitionName', path: 'arguments.request.competitionName' },
      { bindAs: 'blobToken', path: 'arguments.request.blobFileTokens[0]' },
      { bindAs: 'message', path: 'arguments.request.submissionDescription' },
    ]);
  });

  it('flags malformed bind nodes (extra keys / non-string) without descending into them', () => {
    const template = {
      a: { $bind: 'x', extra: { $bind: 'inner' } },
      b: { $bind: 7 },
    };
    const analysis = analyzeInputTemplate(template);
    expect(analysis.binds).toEqual([]); // never descends into a bind-node attempt
    expect(analysis.malformed.map((m) => m.path).sort()).toEqual(['a', 'b']);
  });

  it('a root-level bind node has path ""', () => {
    const analysis = analyzeInputTemplate({ $bind: 'whole' });
    expect(analysis.binds).toEqual([{ bindAs: 'whole', path: '' }]);
  });
});

describe('templateContainsSubstitution', () => {
  it('detects binds at depth, including malformed attempts', () => {
    expect(templateContainsSubstitution({ a: [{ b: { $bind: 'x' } }] })).toBe(true);
    expect(templateContainsSubstitution({ a: [{ b: { $bind: 1, c: 2 } }] })).toBe(true);
    expect(templateContainsSubstitution({ a: [1, 'two', { b: null }] })).toBe(false);
  });

  it('counts an operator node as substituted, even with literal operands', () => {
    expect(templateContainsSubstitution({ a: { $concat: ['x', 'y'] } })).toBe(true);
    expect(templateContainsSubstitution([{ $firstOf: ['x'] }])).toBe(true);
  });
});

describe('readTemplateOperatorNode', () => {
  it('reads an operator node, says why a malformed one is, and ignores anything else', () => {
    expect(readTemplateOperatorNode({ $concat: ['a', { $bind: 'b' }] })).toEqual({
      operator: '$concat',
      operands: ['a', { $bind: 'b' }],
    });
    expect(readTemplateOperatorNode({ $firstOf: ['a'] })).toEqual({
      operator: '$firstOf',
      malformed: '"$firstOf" takes an array of at least two operands',
    });
    expect(readTemplateOperatorNode({ $bind: 'a' })).toBeUndefined();
    expect(readTemplateOperatorNode(['$concat'])).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Substitution
// ---------------------------------------------------------------------------

describe('substituteTemplateBinds', () => {
  const declared = new Set(['competitionName', 'blobToken', 'message', 'optionalNote']);

  it('deep-substitutes nested objects and arrays (Kaggle finalize shape)', () => {
    const template = {
      serverId: 'kaggle',
      toolName: 'submit_to_competition',
      arguments: {
        request: {
          competitionName: { $bind: 'competitionName' },
          blobFileTokens: [{ $bind: 'blobToken' }],
          submissionDescription: { $bind: 'message' },
        },
      },
    };
    const result = substituteTemplateBinds(
      template,
      { competitionName: 'titanic', blobToken: 'tok-123', message: 'v9 ensemble' },
      declared,
    );
    expect(result).toEqual({
      serverId: 'kaggle',
      toolName: 'submit_to_competition',
      arguments: {
        request: {
          competitionName: 'titanic',
          blobFileTokens: ['tok-123'],
          submissionDescription: 'v9 ensemble',
        },
      },
    });
  });

  it('omits object properties and array elements whose declared binding resolved absent', () => {
    const template = {
      note: { $bind: 'optionalNote' },
      tokens: [{ $bind: 'blobToken' }, { $bind: 'optionalNote' }, 'literal'],
      kept: true,
    };
    const result = substituteTemplateBinds(template, { blobToken: 't' }, declared);
    expect(result).toEqual({ tokens: ['t', 'literal'], kept: true });
    expect('note' in result).toBe(false);
  });

  it('substitutes complex values (objects/arrays) verbatim', () => {
    const result = substituteTemplateBinds(
      { payload: { $bind: 'message' } },
      { message: { nested: [1, 2, { deep: true }] } },
      declared,
    );
    expect(result).toEqual({ payload: { nested: [1, 2, { deep: true }] } });
  });

  it('throws on a $bind naming an undeclared binding', () => {
    expect(() => substituteTemplateBinds({ a: { $bind: 'nope' } }, {}, declared)).toThrowError(
      TemplateSubstitutionError,
    );
    try {
      substituteTemplateBinds({ a: { $bind: 'nope' } }, {}, declared);
    } catch (err) {
      expect((err as TemplateSubstitutionError).bindAs).toBe('nope');
      expect((err as TemplateSubstitutionError).path).toBe('a');
    }
  });

  it('throws on a malformed bind node', () => {
    expect(() =>
      substituteTemplateBinds({ a: { $bind: 'message', extra: 1 } }, { message: 'm' }, declared),
    ).toThrowError(TemplateSubstitutionError);
  });

  it('a root bind node substitutes the whole op input when it resolves to an object', () => {
    const result = substituteTemplateBinds(
      { $bind: 'message' },
      { message: { whole: 'input' } },
      declared,
    );
    expect(result).toEqual({ whole: 'input' });
  });

  it('throws when the root resolves absent or non-object', () => {
    expect(() => substituteTemplateBinds({ $bind: 'optionalNote' }, {}, declared)).toThrowError(
      TemplateSubstitutionError,
    );
    expect(() =>
      substituteTemplateBinds({ $bind: 'message' }, { message: 'a string' }, declared),
    ).toThrowError(TemplateSubstitutionError);
  });

  it('null is a present value, not an absence', () => {
    const result = substituteTemplateBinds(
      { note: { $bind: 'optionalNote' } },
      { optionalNote: null },
      declared,
    );
    expect(result).toEqual({ note: null });
  });
});

// ---------------------------------------------------------------------------
// Operator nodes
// ---------------------------------------------------------------------------

describe('$concat and $firstOf', () => {
  const declared = new Set(['owner', 'branch', 'summary', 'messageBody']);

  it('joins strings, and is absent when any part is', () => {
    const template = { head: { $concat: [{ $bind: 'owner' }, ':', { $bind: 'branch' }] } };
    expect(
      substituteTemplateBinds(template, { owner: 'aflowai', branch: 'aflow/x' }, declared),
    ).toEqual({ head: 'aflowai:aflow/x' });
    expect(substituteTemplateBinds(template, { branch: 'aflow/x' }, declared)).toEqual({});
  });

  it('refuses a part that is not a string, naming the operand', () => {
    const template = { head: { $concat: [{ $bind: 'owner' }, ':', { $bind: 'branch' }] } };
    try {
      substituteTemplateBinds(template, { owner: 7, branch: 'b' }, declared);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TemplateSubstitutionError);
      expect((err as TemplateSubstitutionError).path).toBe('head.$concat[0]');
    }
  });

  it('takes the first alternative that is present, null included, and is absent when none is', () => {
    const template = { body: { $firstOf: [{ $bind: 'summary' }, { $bind: 'messageBody' }] } };
    expect(substituteTemplateBinds(template, { summary: 'S', messageBody: 'M' }, declared)).toEqual(
      { body: 'S' },
    );
    expect(substituteTemplateBinds(template, { messageBody: 'M' }, declared)).toEqual({
      body: 'M',
    });
    expect(
      substituteTemplateBinds(template, { summary: null, messageBody: 'M' }, declared),
    ).toEqual({ body: null });
    expect(substituteTemplateBinds(template, {}, declared)).toEqual({});
  });

  it('nests, each operand substituted by the same rules', () => {
    const template = {
      v: { $concat: ['#', { $firstOf: [{ $bind: 'summary' }, 'none'] }] },
    };
    expect(substituteTemplateBinds(template, {}, declared)).toEqual({ v: '#none' });
  });

  it('collects the binds inside an operator for the analyzer', () => {
    const analysis = analyzeInputTemplate({
      head: { $concat: [{ $bind: 'owner' }, ':', { $bind: 'branch' }] },
    });
    expect(analysis.malformed).toEqual([]);
    expect(analysis.binds).toEqual([
      { bindAs: 'owner', path: 'head.$concat[0]' },
      { bindAs: 'branch', path: 'head.$concat[2]' },
    ]);
  });

  it.each([
    [{ $concat: 'owner' }, 'takes an array of at least two operands'],
    [{ $firstOf: [{ $bind: 'summary' }] }, 'takes an array of at least two operands'],
    [{ $concat: ['a', 'b'], extra: 1 }, 'exactly the single key "$concat"'],
  ])('flags %j as malformed, and substitution refuses it', (node, reason) => {
    const analysis = analyzeInputTemplate({ v: node });
    expect(analysis.malformed).toHaveLength(1);
    expect(analysis.malformed[0]?.reason).toContain(reason);
    expect(() => substituteTemplateBinds({ v: node }, { summary: 's' }, declared)).toThrowError(
      TemplateSubstitutionError,
    );
  });
});

describe('$text', () => {
  const declared = new Set(['count', 'id', 'label', 'flag', 'record']);

  it('writes a number, a boolean or a string as text, so it can stand in a $concat', () => {
    const template = {
      v: {
        $concat: [
          'attempts: ',
          { $text: [{ $bind: 'count' }] },
          ', ',
          { $text: [{ $bind: 'flag' }] },
        ],
      },
    };
    expect(substituteTemplateBinds(template, { count: 2, flag: false }, declared)).toEqual({
      v: 'attempts: 2, false',
    });
    expect(
      substituteTemplateBinds({ v: { $text: [{ $bind: 'label' }] } }, { label: 'x' }, declared),
    ).toEqual({ v: 'x' });
  });

  it('is absent where the value is null or absent, so a $firstOf falls through to its default', () => {
    const template = { v: { $firstOf: [{ $text: [{ $bind: 'id' }] }, 'none'] } };
    expect(substituteTemplateBinds(template, { id: null }, declared)).toEqual({ v: 'none' });
    expect(substituteTemplateBinds(template, {}, declared)).toEqual({ v: 'none' });
    expect(substituteTemplateBinds(template, { id: 556 }, declared)).toEqual({ v: '556' });
  });

  it('refuses an object, naming the operand', () => {
    try {
      substituteTemplateBinds(
        { v: { $text: [{ $bind: 'record' }] } },
        { record: { a: 1 } },
        declared,
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TemplateSubstitutionError);
      expect((err as TemplateSubstitutionError).path).toBe('v.$text[0]');
    }
  });

  it.each([[{ $text: [] }], [{ $text: ['a', 'b'] }], [{ $text: 'a' }]])(
    'flags %j as malformed: it takes exactly one operand',
    (node) => {
      expect(analyzeInputTemplate({ v: node }).malformed[0]?.reason).toContain(
        'exactly one operand',
      );
    },
  );
});

describe('$length', () => {
  const declared = new Set(['brief', 'summary', 'count']);

  it('counts the characters of a string, composed or bound, as JSON Schema counts them', () => {
    const template = {
      length: { $length: [{ $concat: ['a', { $bind: 'brief' }, { $bind: 'summary' }] }] },
    };
    expect(substituteTemplateBinds(template, { brief: 'bc', summary: 'de' }, declared)).toEqual({
      length: 5,
    });
    // One astral character is two UTF-16 units and one character.
    expect(
      substituteTemplateBinds(
        { length: { $length: [{ $bind: 'brief' }] } },
        { brief: '😀' },
        declared,
      ),
    ).toEqual({ length: 1 });
  });

  it('counts the items of a list', () => {
    const template = { length: { $length: [{ $bind: 'brief' }] } };
    expect(substituteTemplateBinds(template, { brief: ['a', { b: 1 }, null] }, declared)).toEqual({
      length: 3,
    });
  });

  it('is absent where the value is null or absent', () => {
    const template = { length: { $length: [{ $bind: 'brief' }] } };
    expect(substituteTemplateBinds(template, { brief: null }, declared)).toEqual({});
    expect(substituteTemplateBinds(template, {}, declared)).toEqual({});
  });

  it('refuses a value that is neither a string nor a list, naming the operand', () => {
    try {
      substituteTemplateBinds(
        { length: { $length: [{ $bind: 'count' }] } },
        { count: 3 },
        declared,
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TemplateSubstitutionError);
      expect((err as TemplateSubstitutionError).path).toBe('length.$length[0]');
    }
  });

  it.each([[{ $length: [] }], [{ $length: ['a', 'b'] }], [{ $length: 'a' }]])(
    'flags %j as malformed: it takes exactly one operand',
    (node) => {
      expect(analyzeInputTemplate({ v: node }).malformed[0]?.reason).toContain(
        'exactly one operand',
      );
    },
  );
});

describe('$jsonBytes', () => {
  const declared = new Set(['brief', 'absent']);

  it('counts the UTF-8 bytes of a value written as JSON, omitted keys left out', () => {
    const inputs = { task: { $concat: ['a', { $bind: 'brief' }] }, gone: { $bind: 'absent' } };
    const result = substituteTemplateBinds(
      { bytes: { $jsonBytes: [inputs] } },
      { brief: '😀\n' },
      declared,
    );
    expect(result).toEqual({ bytes: Buffer.byteLength(JSON.stringify({ task: 'a😀\n' }), 'utf8') });
  });

  it('is absent where the value is absent, and counts null as JSON writes it', () => {
    const template = { bytes: { $jsonBytes: [{ $bind: 'brief' }] } };
    expect(substituteTemplateBinds(template, {}, declared)).toEqual({});
    expect(substituteTemplateBinds(template, { brief: null }, declared)).toEqual({ bytes: 4 });
  });
});

describe('$join', () => {
  const declared = new Set(['symbols', 'absent']);
  const template = { symbols: { $join: [{ $bind: 'symbols' }, ','] } };

  it('writes a list of strings or numbers as one string, the separator between each two', () => {
    expect(substituteTemplateBinds(template, { symbols: ['AAPL', 'MSFT', 7] }, declared)).toEqual({
      symbols: 'AAPL,MSFT,7',
    });
  });

  it('is absent where the list is absent or null', () => {
    expect(substituteTemplateBinds(template, {}, declared)).toEqual({});
    expect(substituteTemplateBinds(template, { symbols: null }, declared)).toEqual({});
  });

  it('refuses a list holding another value, and a separator that is not a string', () => {
    expect(() =>
      substituteTemplateBinds(template, { symbols: ['AAPL', { s: 1 }] }, declared),
    ).toThrow(TemplateSubstitutionError);
    expect(() =>
      substituteTemplateBinds(
        { symbols: { $join: [{ $bind: 'symbols' }, { $bind: 'absent' }] } },
        { symbols: ['AAPL'] },
        declared,
      ),
    ).toThrow(TemplateSubstitutionError);
  });

  it('takes exactly two operands', () => {
    expect(readTemplateOperatorNode({ $join: [{ $bind: 'symbols' }] })).toMatchObject({
      malformed: expect.stringContaining('exactly two operands'),
    });
  });
});

describe('$json', () => {
  const declared = new Set(['table', 'fault']);

  it('writes a value as indented JSON text, its binds substituted first', () => {
    const template = {
      text: { $concat: ['```json\n', { $json: [{ arms: { $bind: 'table' } }] }, '\n```'] },
    };
    expect(
      substituteTemplateBinds(template, { table: [{ id: 'a', opened: 2 }] }, declared),
    ).toEqual({
      text: '```json\n{\n  "arms": [\n    {\n      "id": "a",\n      "opened": 2\n    }\n  ]\n}\n```',
    });
  });

  it('is absent where the value is absent, and writes null as null', () => {
    const template = { text: { $json: [{ $bind: 'fault' }] } };
    expect(substituteTemplateBinds(template, {}, declared)).toEqual({});
    expect(substituteTemplateBinds(template, { fault: null }, declared)).toEqual({ text: 'null' });
  });

  it('takes exactly one operand', () => {
    expect(readTemplateOperatorNode({ $json: [] })).toMatchObject({
      malformed: expect.stringContaining('exactly one operand'),
    });
  });
});

describe('$truncate', () => {
  const declared = new Set(['name']);
  const template = { name: { $truncate: [{ $concat: ['run: ', { $bind: 'name' }] }, 10] } };

  it('keeps a string that fits, and cuts a longer one to the limit, ending it in …', () => {
    expect(substituteTemplateBinds(template, { name: 'abcde' }, declared)).toEqual({
      name: 'run: abcde',
    });
    expect(substituteTemplateBinds(template, { name: 'abcdef' }, declared)).toEqual({
      name: 'run: abcd…',
    });
  });

  it('counts UTF-16 code units as a Zod .max() does, never splitting a character', () => {
    const cap = z.string().max(10);
    const cut = (name: string) =>
      (substituteTemplateBinds(template, { name }, declared) as { name: string }).name;

    // 'run: abc😀' is 10 units and 9 code points: it fits and is kept whole.
    expect(cut('abc😀')).toBe('run: abc😀');
    // 'run: abcd😀' is 10 code points but 11 units, so it is cut.
    expect(cut('abcd😀')).toBe('run: abcd…');
    // The emoji straddles the cut, so it is dropped whole rather than split.
    expect(cut('abc😀d')).toBe('run: abc…');
    expect(cut('😀😀😀😀😀😀')).toBe('run: 😀😀…');

    for (const name of ['abc😀', 'abcd😀', 'abc😀d', '😀😀😀😀😀😀']) {
      expect(cap.safeParse(cut(name)).success).toBe(true);
    }
  });

  it('is absent where the value is absent or null', () => {
    const bare = { name: { $truncate: [{ $bind: 'name' }, 10] } };
    expect(substituteTemplateBinds(bare, {}, declared)).toEqual({});
    expect(substituteTemplateBinds(bare, { name: null }, declared)).toEqual({});
  });

  it('refuses a value that is not a string, naming the operand', () => {
    const bare = { name: { $truncate: [{ $bind: 'name' }, 10] } };
    expect(() => substituteTemplateBinds(bare, { name: 7 }, declared)).toThrow(
      TemplateSubstitutionError,
    );
  });

  it('takes a string and a literal integer limit of at least 1', () => {
    for (const node of [
      { $truncate: ['a'] },
      { $truncate: ['a', 0] },
      { $truncate: ['a', 1.5] },
      { $truncate: ['a', { $bind: 'name' }] },
    ]) {
      expect(readTemplateOperatorNode(node)).toMatchObject({
        malformed: expect.stringContaining('literal integer maxLength'),
      });
    }
  });
});

// ---------------------------------------------------------------------------
// WorkflowTaskSchema parse-time teachers
// ---------------------------------------------------------------------------

describe('WorkflowTaskSchema — inputTemplate', () => {
  const baseOp = {
    taskId: 'finalize',
    name: 'Finalize',
    goal: 'Submit the result.',
    type: 'operation' as const,
    operation: 'mcp.tool.call',
  };

  it('parses an operation task with a valid template referencing declared bindings + literal inputs', () => {
    const parsed = WorkflowTaskSchema.safeParse({
      ...baseOp,
      inputs: { competitionName: 'titanic' },
      inputBindings: {
        blobToken: { kind: 'task_output', taskId: 'upload', path: 'token' },
      },
      inputTemplate: {
        serverId: 'kaggle',
        toolName: 'submit_to_competition',
        arguments: {
          request: {
            competitionName: { $bind: 'competitionName' },
            blobFileTokens: [{ $bind: 'blobToken' }],
          },
        },
      },
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects inputTemplate on an agent task', () => {
    const parsed = WorkflowTaskSchema.safeParse({
      taskId: 'a',
      name: 'A',
      goal: 'g',
      type: 'agent',
      inputTemplate: { x: 1 },
    });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.success ? [] : parsed.error.issues)).toContain(
      'only valid on operation tasks',
    );
  });

  it('rejects a $bind that names no declared binding or literal inputs key', () => {
    const parsed = WorkflowTaskSchema.safeParse({
      ...baseOp,
      inputTemplate: { a: { $bind: 'ghost' } },
    });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.success ? [] : parsed.error.issues)).toContain('ghost');
  });

  it('rejects a malformed bind node', () => {
    const parsed = WorkflowTaskSchema.safeParse({
      ...baseOp,
      inputs: { x: 1 },
      inputTemplate: { a: { $bind: 'x', extra: true } },
    });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.success ? [] : parsed.error.issues)).toContain('malformed');
  });
});
