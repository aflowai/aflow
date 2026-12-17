/**
 * What an MCP tool call's result becomes: the op output, or a provider failure
 * when the server answered `isError: true`.
 */
import type { ExecutorContext, StepResult } from '@aflow/executor-runtime';
import { failureWithError, providerError, successWithData } from '@aflow/executor-runtime';

/** The mapped tool-result envelope that becomes the op output (`McpToolCallOutput`). */
export interface MappedToolResult {
  content: Array<Record<string, string>>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

export function mapToolResult(result: {
  content?: unknown;
  isError?: boolean | undefined;
  structuredContent?: unknown;
}): MappedToolResult {
  const toStr = (v: unknown): string =>
    typeof v === 'object' && v !== null
      ? JSON.stringify(v)
      : String((v ?? '') as string | number | boolean);
  const content = Array.isArray(result.content)
    ? (result.content as Array<Record<string, unknown>>).map((c) => ({
        type: toStr(c['type'] ?? 'text'),
        ...(c['text'] != null ? { text: toStr(c['text']) } : {}),
        ...(c['data'] != null ? { data: toStr(c['data']) } : {}),
        ...(c['mimeType'] != null ? { mimeType: toStr(c['mimeType']) } : {}),
      }))
    : [];
  const structuredContent =
    result.structuredContent !== null &&
    typeof result.structuredContent === 'object' &&
    !Array.isArray(result.structuredContent)
      ? (result.structuredContent as Record<string, unknown>)
      : undefined;
  return {
    content,
    ...(result.isError ? { isError: true } : {}),
    ...(structuredContent !== undefined ? { structuredContent } : {}),
  };
}

// MCP protocol: a tool call returns 200-OK shaped `{ content, isError: true }`
// when the tool itself errors (auth, rate limit, invalid input, business
// logic). Pre-fix the executor treated that as success because the dispatch
// returned without throwing — so the step finished `succeeded` with an error
// payload, eval criteria couldn't measure anything, and downstream tasks
// (and learnings) processed garbage as if the call had worked.
//
// `result.isError === true` → route as a provider failure (classification
// 'provider', non-retryable by default — these are application errors, not
// transient transport faults; the skill / agent decides whether to retry).
// The original content array is preserved in `details.content` so the agent
// next turn or the operator inspecting the task can see what the server said.
export function routeToolResult(
  ctx: ExecutorContext,
  toolName: string,
  mapped: MappedToolResult,
  /**
   * The arguments we passed to the tool.
   * When `isError: true` and the server's text is opaque (e.g. Kaggle MCP
   * returns "An error occurred invoking 'X'" with no detail), the only
   * actionable info left is "what did we send?" — recording it on the
   * failure means the operator can compare against the tool's documented
   * schema to spot a missing required arg without running a separate
   * `mcp.tool.list` diagnostic. Plain JSON, truncated to a sensible cap
   * so a huge `fileContent` doesn't bloat the error payload.
   * Optional for call sites that don't have args in scope (e.g. legacy
   * paths) — those keep the old behaviour.
   */
  sentArgs?: Record<string, unknown>,
): Promise<StepResult> {
  if (!mapped.isError) {
    return successWithData(ctx, mapped);
  }
  const firstText = mapped.content.find((c) => c['type'] === 'text')?.['text'];
  const message = firstText
    ? `MCP tool "${toolName}" returned isError=true: ${firstText}`
    : `MCP tool "${toolName}" returned isError=true with no text content`;
  // Surface a list of the keys we sent so the operator can spot a missing
  // required arg at a glance; the truncated args themselves go in details.
  const sentArgKeys = sentArgs ? Object.keys(sentArgs).sort() : [];
  const friendlyMessage =
    sentArgKeys.length > 0 ? `${message} (sent args keys: ${sentArgKeys.join(', ')})` : message;
  return failureWithError(
    ctx,
    providerError(friendlyMessage, {
      retryable: false,
      details: {
        toolName,
        content: mapped.content,
        ...(sentArgs ? { sentArgs: truncateArgsForError(sentArgs) } : {}),
      },
    }),
  );
}

/**
 * Truncate large string fields in tool-call args so the error payload
 * stays under reasonable size. Keeps the first 200 chars + "…" for any
 * string field over 200 chars; preserves everything else as-is.
 * Recurses one level into objects.
 */
function truncateArgsForError(args: Record<string, unknown>): Record<string, unknown> {
  const CAP = 200;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string' && v.length > CAP) {
      out[k] = `${v.slice(0, CAP)}… (truncated; full length ${String(v.length)})`;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner: Record<string, unknown> = {};
      for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) {
        inner[ik] =
          typeof iv === 'string' && iv.length > CAP
            ? `${iv.slice(0, CAP)}… (truncated; full length ${String(iv.length)})`
            : iv;
      }
      out[k] = inner;
    } else {
      out[k] = v;
    }
  }
  return out;
}
