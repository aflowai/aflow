import { z } from 'zod';

/**
 * A refusal of a tool's input that teaches the shape it wanted. A bare Zod
 * issue (`card.affects: Required`, `kind: Required`) names the gap and not
 * what fills it, and a turn's tool declaration may collapse a nested field to
 * `object`. So each issue carries the type and description of the field it
 * names, and each nested object it sits in lists all of its fields. Everything
 * here is read off the schema that refused the input, never a hand-kept list.
 */

type Path = ReadonlyArray<string | number>;

function inner(schema: z.ZodTypeAny): z.ZodTypeAny | undefined {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return schema.unwrap() as z.ZodTypeAny;
  }
  if (schema instanceof z.ZodDefault) return schema._def.innerType as z.ZodTypeAny;
  if (schema instanceof z.ZodCatch) return schema._def.innerType as z.ZodTypeAny;
  if (schema instanceof z.ZodReadonly) return schema._def.innerType as z.ZodTypeAny;
  if (schema instanceof z.ZodEffects) return schema.innerType() as z.ZodTypeAny;
  if (schema instanceof z.ZodBranded) return schema.unwrap() as z.ZodTypeAny;
  if (schema instanceof z.ZodPipeline) return schema._def.in as z.ZodTypeAny;
  if (schema instanceof z.ZodLazy) return schema.schema as z.ZodTypeAny;
  return undefined;
}

function unwrap(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current = schema;
  for (let next = inner(current); next !== undefined; next = inner(current)) current = next;
  return current;
}

/** The first description on the field or on any wrapper around it. */
function descriptionOf(schema: z.ZodTypeAny): string | undefined {
  for (let current: z.ZodTypeAny | undefined = schema; current; current = inner(current)) {
    const description = current.description?.trim();
    if (description !== undefined && description.length > 0) return description;
  }
  return undefined;
}

function childOf(schema: z.ZodTypeAny, segment: string | number): z.ZodTypeAny | undefined {
  const base = unwrap(schema);
  if (base instanceof z.ZodObject) {
    return (base.shape as Record<string, z.ZodTypeAny | undefined>)[String(segment)];
  }
  if (base instanceof z.ZodArray) return base.element as z.ZodTypeAny;
  if (base instanceof z.ZodRecord) return base.valueSchema as z.ZodTypeAny;
  if (base instanceof z.ZodTuple && typeof segment === 'number') {
    return (base.items as z.ZodTypeAny[])[segment];
  }
  return undefined;
}

function schemaAt(schema: z.ZodTypeAny, path: Path): z.ZodTypeAny | undefined {
  let current: z.ZodTypeAny | undefined = schema;
  for (const segment of path) {
    if (current === undefined) return undefined;
    current = childOf(current, segment);
  }
  return current;
}

function objectKeys(shape: Record<string, z.ZodTypeAny>): string {
  const keys = Object.entries(shape).map(([key, field]) => (field.isOptional() ? `${key}?` : key));
  return `{${keys.join(', ')}}`;
}

/** The type of a field in words: `text`, `one of a, b`, `a list of objects {risk, mitigation?}`. */
export function describeInputType(schema: z.ZodTypeAny): string {
  const base = unwrap(schema);
  if (base instanceof z.ZodString) return 'text';
  if (base instanceof z.ZodNumber) return base.isInt ? 'a whole number' : 'a number';
  if (base instanceof z.ZodBoolean) return 'true or false';
  if (base instanceof z.ZodEnum) return `one of ${(base.options as string[]).join(', ')}`;
  if (base instanceof z.ZodNativeEnum) {
    const values = Object.values(base.enum as Record<string, string | number>).map(String);
    return `one of ${values.join(', ')}`;
  }
  if (base instanceof z.ZodLiteral) return JSON.stringify(base.value);
  if (base instanceof z.ZodArray) {
    const element = unwrap(base.element as z.ZodTypeAny);
    return element instanceof z.ZodObject
      ? `a list of objects ${objectKeys(element.shape as Record<string, z.ZodTypeAny>)}`
      : `a list of ${describeInputType(element)}`;
  }
  if (base instanceof z.ZodObject)
    return `an object ${objectKeys(base.shape as Record<string, z.ZodTypeAny>)}`;
  if (base instanceof z.ZodRecord) return 'an object';
  if (base instanceof z.ZodUnion || base instanceof z.ZodDiscriminatedUnion) {
    const options = (base.options as z.ZodTypeAny[]).map(describeInputType);
    return [...new Set(options)].join(' or ');
  }
  return 'a value';
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function typeAndDescription(field: z.ZodTypeAny): string {
  const description = descriptionOf(field);
  return `${describeInputType(field)}.${description !== undefined ? ` ${sentence(description)}` : ''}`;
}

function issueLine(schema: z.ZodTypeAny, issue: z.ZodIssue): string {
  const where = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
  const head = `- ${where}${sentence(issue.message)}`;
  if (issue.path.length === 0 || issue.code === z.ZodIssueCode.custom) return head;
  const field = schemaAt(schema, issue.path);
  return field === undefined ? head : `${head} It takes ${typeAndDescription(field)}`;
}

/** Every object below the root that holds the issue's field, outermost first. */
function enclosingPaths(issue: z.ZodIssue): Path[] {
  const found: Path[] = [];
  for (let end = 1; end < issue.path.length; end += 1) found.push(issue.path.slice(0, end));
  // An unknown key is refused on the object itself, so that object's fields are the remedy.
  if (issue.code === z.ZodIssueCode.unrecognized_keys && issue.path.length > 0) {
    found.push(issue.path);
  }
  return found;
}

/**
 * The issues of a refused input, one line each, then the full field list of
 * every nested object an issue sits in. An issue at the top level carries its
 * own field's type and description, which is all it needs.
 */
export function describeInputIssues(schema: z.ZodTypeAny, issues: readonly z.ZodIssue[]): string {
  const lines = issues.map((issue) => issueLine(schema, issue));
  const listed = new Set<string>();
  for (const path of issues.flatMap(enclosingPaths)) {
    const key = path.join('.');
    if (listed.has(key)) continue;
    const container = schemaAt(schema, path);
    const base = container === undefined ? undefined : unwrap(container);
    if (!(base instanceof z.ZodObject)) continue;
    listed.add(key);
    lines.push(`\`${key}\` takes these fields:`);
    for (const [name, field] of Object.entries(base.shape as Record<string, z.ZodTypeAny>)) {
      const required = field.isOptional() ? 'optional' : 'required';
      lines.push(`  - ${name} (${required}): ${typeAndDescription(field)}`);
    }
  }
  return lines.join('\n');
}
