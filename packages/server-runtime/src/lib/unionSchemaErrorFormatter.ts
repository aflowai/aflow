import type { FastifySchemaValidationError } from 'fastify';
import type { ZodInvalidUnionIssue, ZodIssue } from 'zod';

// A Zod union that fails every branch reports one `invalid_union` issue at the
// union's own path, so Fastify's default formatter answers "body/ Invalid input"
// and names no field. This formatter reports the issues of the branch the caller
// meant instead: the first branch whose own required keys are all present.

function zodIssueOf(error: FastifySchemaValidationError): ZodIssue | null {
  const issue = error.params['issue'];
  if (typeof issue !== 'object' || issue === null) return null;
  return 'code' in issue && 'path' in issue && Array.isArray(issue.path)
    ? (issue as ZodIssue)
    : null;
}

function isMissingKeyBelow(issue: ZodIssue, depth: number): boolean {
  return (
    issue.code === 'invalid_type' &&
    issue.received === 'undefined' &&
    issue.path.length === depth + 1
  );
}

function intendedBranchIssues(issue: ZodIssue & ZodInvalidUnionIssue): ZodIssue[] {
  const branches = issue.unionErrors.map((error) => error.issues);
  const depth = issue.path.length;
  const intended =
    branches.find(
      (branch) => !branch.some((branchIssue) => isMissingKeyBelow(branchIssue, depth)),
    ) ?? branches[0];
  return intended ? intended.flatMap(namedIssues) : [issue];
}

function namedIssues(issue: ZodIssue): ZodIssue[] {
  return issue.code === 'invalid_union' ? intendedBranchIssues(issue) : [issue];
}

export function unionSchemaErrorFormatter(
  errors: FastifySchemaValidationError[],
  dataVar: string,
): Error {
  const parts = errors.flatMap((error) => {
    const issue = zodIssueOf(error);
    if (!issue) return [`${dataVar}${error.instancePath} ${error.message ?? ''}`];
    return namedIssues(issue).map((named) => `${dataVar}/${named.path.join('/')} ${named.message}`);
  });
  return new Error(parts.join(', '));
}
