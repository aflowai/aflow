/**
 * Taking a diff into a connected folder.
 *
 * A patch is a third way to write files, alongside `host.file.put` and a
 * command, so it is held to the same containment: every path the diff claims is
 * resolved through the binding before anything is applied. Git refuses `.git`
 * and `../` paths on its own, but a check that exists in one implementation is
 * a check that a flag or a version can remove — and the thing it prevents is a
 * planted hook running unconfined on the next checkout.
 *
 * There is no push here, and there is no plan for one on this path. Producing a
 * change and publishing it are separate decisions, and a step that could do
 * both would collapse them. A commit is as far as this reaches: it is made in a
 * checkout of the executor's own and leaves a branch behind — a new one, or one
 * commit further along the branch the patch was made on — which is a thing the
 * operator can read, push or reset rather than a change already published.
 */
import type { z } from 'zod';

import type { ExecutorContext, StepResult } from '@aflow/executor-runtime';
import {
  successWithData,
  failureWithError,
  PayloadAccessError,
  permissionError,
  providerError,
  validationError,
  internalError,
} from '@aflow/executor-runtime';
import {
  HostFilePatchInputSchema,
  parsePayloadRef,
  STORED_PAYLOAD_REF_PATTERN,
  type AflowError,
} from '@aflow/schemas';

import {
  HostBindingError,
  loadHostPolicy,
  requireBinding,
  requireDirectory,
  requireSpace,
  requireWritable,
  resolveWithin,
} from '../bindings.js';
import { resolvePushBase } from '../pushBase.js';
import { branchAsItStands, commitPatchOnBranch } from '../branchCommit.js';
import {
  applyPatch,
  DIFF_CEILING_BYTES,
  isGitRepository,
  patchPaths,
  WorktreeError,
} from '../worktree.js';

async function failure(ctx: ExecutorContext, error: unknown): Promise<StepResult> {
  if (error instanceof HostBindingError) {
    return await failureWithError(ctx, permissionError(error.message));
  }
  if (error instanceof WorktreeError) {
    return await failureWithError(ctx, validationError(error.message));
  }
  return await failureWithError(
    ctx,
    internalError(error instanceof Error ? error.message : String(error)),
  );
}

/** How a unified diff opens: git's own header, or a plain one. */
const UNIFIED_DIFF_START = /^(?:diff --git |--- )/;

const STORED_REF = new RegExp(STORED_PAYLOAD_REF_PATTERN);

/** The refusal for a stored diff that could not be read, named by the field that carried it. */
function storedDiffGone(field: 'patch' | 'patchRef', ref: string): AflowError {
  return validationError(
    `The diff \`${field}\` names could not be read — stored diffs expire, and this one is ` +
      'gone or was never stored. Commission the change again for a fresh `patchRef`.',
    { [field]: ref },
  );
}

/**
 * The refusal for a stored diff that is still there but arrived in `patch` as
 * its reference. The handler sees only the resolved call, so it cannot tell a
 * `$ref` whose read failed from a reference written as a literal string. The
 * refusal names the read failure first, and sends only a literal to `patchRef`,
 * where a `$ref` would resolve to the diff text and be refused.
 *
 * The refusal is retryable, because a retry is what it advises for a failed
 * read. It is a provider failure, so the runtime retries it and an agent still
 * reads its words, which a `transient` failure would replace.
 */
function storedDiffInPatch(ref: string): AflowError {
  return providerError(
    '`patch` holds a stored reference, not diff text, and the diff it names is still ' +
      'stored. A `$ref` leaves the reference in place when its read of the store fails. ' +
      'If a `$ref` gave `patch`, that read failed: keep the `$ref` in `patch` and retry ' +
      'the call. If you wrote the reference as a literal string, send it as `patchRef`.',
    { retryable: true, details: { patch: ref } },
  );
}

/**
 * The refusal for a stored diff in `patch` the store could not be asked about.
 * A store fault is transient, so this is a retryable provider failure.
 */
function storedDiffUnread(ref: string, error: unknown): AflowError {
  const reason = error instanceof Error ? error.message : String(error);
  return providerError(
    `The store could not be read for the diff \`patch\` names: ${reason}. ` +
      'Nothing was applied. Retry the call.',
    { retryable: true, details: { patch: ref } },
  );
}

/** The refusal for a stored reference in `patch` that names a payload other than a diff. */
function storedOtherInPatch(ref: string, kind: string): AflowError {
  return validationError(
    `\`patch\` names a stored \`${kind}\` payload, which is not a diff. ` +
      '`patch` takes only a diff. In a flow, give it as a `$ref` to the `patchRef` of the ' +
      "state variable that holds the run's result.",
    { patch: ref },
  );
}

/**
 * Whether a stored diff a reference in `patch` names is still there, asked
 * without fetching it. A refusal of another tenant's payload keeps its own
 * words. A store that fails to answer is named as a failed read, not an
 * expired diff, since the diff may still be there.
 */
async function storedDiffInPatchState(ctx: ExecutorContext, ref: string): Promise<AflowError> {
  let exists: boolean;
  try {
    exists = await ctx.payloadExists(ref);
  } catch (error) {
    if (error instanceof PayloadAccessError) return error.toAflowError();
    return storedDiffUnread(ref, error);
  }
  return exists ? storedDiffInPatch(ref) : storedDiffGone('patch', ref);
}

/**
 * The stored payload a reference names. A refusal of another tenant's payload
 * keeps its own words, and any other failure reads as an expired diff.
 */
async function readStored(
  ctx: ExecutorContext,
  field: 'patch' | 'patchRef',
  ref: string,
): Promise<{ readonly stored: unknown } | AflowError> {
  try {
    return { stored: await ctx.readPayload(ref) };
  } catch (error) {
    if (error instanceof PayloadAccessError) return error.toAflowError();
    return storedDiffGone(field, ref);
  }
}

/**
 * The diff the call names, as text: the bytes it carried, or the stored diff its
 * `patchRef` points at. A ref is read through the job's own tenant, so one
 * naming another tenant's payload is refused before anything is fetched.
 */
async function diffOf(
  ctx: ExecutorContext,
  input: z.infer<typeof HostFilePatchInputSchema>,
): Promise<string | AflowError> {
  if (input.patchRef === undefined) {
    // A flow's `$ref` to a result's `patchRef` resolves to the diff text. When
    // the resolver's read fails, for any reason, it leaves the reference
    // itself. A reference whose diff is still stored came from a failed read
    // or was written as a literal string. A reference to another kind of
    // payload is refused by the kind its name carries, without a read.
    const patch = input.patch?.trim();
    if (patch !== undefined && STORED_REF.test(patch)) {
      const ref = parsePayloadRef(patch);
      if (ref?.form === 'object' && ref.payloadKind !== 'patch') {
        return storedOtherInPatch(patch, ref.payloadKind);
      }
      return await storedDiffInPatchState(ctx, patch);
    }
    return input.patch ?? '';
  }
  const notADiff = validationError(
    '`patchRef` names a payload that is not a diff. Pass the `patchRef` a ' +
      '`host.harness.run` result reports.',
    { patchRef: input.patchRef },
  );
  // The kind is in the ref itself, so another step's payload is refused
  // without reading it — and never reaches git to fail there in git's words.
  const ref = parsePayloadRef(input.patchRef);
  if (ref?.form !== 'object' || ref.payloadKind !== 'patch') return notADiff;
  const read = await readStored(ctx, 'patchRef', input.patchRef);
  if (!('stored' in read)) return read;
  const { stored } = read;
  if (typeof stored !== 'string' || !UNIFIED_DIFF_START.test(stored)) return notADiff;
  if (Buffer.byteLength(stored, 'utf8') > DIFF_CEILING_BYTES) {
    return validationError(
      `The diff \`patchRef\` names is over the ${String(DIFF_CEILING_BYTES / (1024 * 1024))} MB ` +
        'a patch applies.',
      { patchRef: input.patchRef },
    );
  }
  return stored;
}

async function applyHostPatch(ctx: ExecutorContext, policyPath: string): Promise<StepResult> {
  const raw = await ctx.readPayload(ctx.job.inputRef);
  const parsed = HostFilePatchInputSchema.safeParse(raw);
  if (!parsed.success) {
    return await failureWithError(ctx, validationError(parsed.error.message));
  }
  const input = parsed.data;

  try {
    const binding = requireBinding((await loadHostPolicy(policyPath)).bindings, input.bindingId);
    requireSpace(binding, ctx.spaceId);
    requireDirectory(binding);
    requireWritable(binding);

    if (!(await isGitRepository(binding.root))) {
      return await failureWithError(
        ctx,
        validationError(
          `${binding.root} is not a git repository, so there is nothing to apply a diff against.`,
        ),
      );
    }

    // The input schema admits a commit with no message only for a branch
    // published as it stands, with no diff named. It refuses a `patchRef` or
    // `patch` with no message, so a named diff never reaches this path.
    if (input.commit !== undefined && input.commit.message === undefined) {
      const commit = await branchAsItStands(
        binding.root,
        input.commit.branch,
        input.commit.baseSha,
        input.commit.pushBase === undefined
          ? undefined
          : await resolvePushBase(binding.root, input.commit.pushBase),
        input.commit.pushAreas,
      );
      return await successWithData(ctx, {
        state: 'applied',
        filesChanged: 0,
        files: [],
        conflicts: [],
        commit,
      });
    }

    const diff = await diffOf(ctx, input);
    if (typeof diff !== 'string') return await failureWithError(ctx, diff);

    const files = diff.trim() === '' ? [] : await patchPaths(binding.root, diff);
    if (files.length === 0 && input.commit?.mergeFrom === undefined) {
      return await successWithData(ctx, {
        state: 'empty',
        filesChanged: 0,
        files: [],
        conflicts: [],
      });
    }

    // Every claimed path, through the same gate a written file goes through.
    // `mustExist` is false because a diff may add files that are not there yet.
    for (const file of files) {
      await resolveWithin(binding, file, false);
    }

    if (input.commit?.message !== undefined) {
      // Measured before anything is made, so a base that cannot be read
      // leaves no commit and no branch behind.
      const pushBaseSha =
        input.commit.pushBase === undefined
          ? undefined
          : await resolvePushBase(binding.root, input.commit.pushBase);
      const { apply, commit, remedy } = await commitPatchOnBranch(
        binding.root,
        diff,
        input.mode,
        input.commit.branch,
        input.commit.message,
        {
          ...(input.commit.baseSha !== undefined ? { baseSha: input.commit.baseSha } : {}),
          ...(pushBaseSha !== undefined ? { pushBaseSha } : {}),
          ...(input.commit.pushAreas !== undefined ? { pushAreas: input.commit.pushAreas } : {}),
          ...(input.commit.mergeFrom !== undefined ? { mergeFrom: input.commit.mergeFrom } : {}),
        },
      );
      return await successWithData(ctx, {
        state: apply.state,
        // A conflict in this mode leaves nothing at all — no commit, no branch
        // moved, and an operator folder that was never a party to the apply.
        filesChanged: commit === undefined ? 0 : files.length,
        files,
        conflicts: apply.conflicts,
        ...(apply.detail !== undefined ? { detail: apply.detail } : {}),
        ...(commit !== undefined ? { commit } : {}),
        ...(remedy !== undefined ? { remedy } : {}),
      });
    }

    const outcome = await applyPatch(binding.root, diff, input.mode);
    // A three-way apply that conflicted still wrote the tree. Reporting zero
    // changed files over a modified working copy would send the operator to
    // look at a folder that is not in the state they were told it is in.
    const changed = outcome.state === 'applied' || outcome.wroteTree === true ? files.length : 0;
    return await successWithData(ctx, {
      state: outcome.state,
      filesChanged: changed,
      files,
      conflicts: outcome.conflicts,
      ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
    });
  } catch (error) {
    return await failure(ctx, error);
  }
}

export function createHostPatchHandler(policyPath: string): {
  handles: ReadonlySet<string>;
  execute: (ctx: ExecutorContext) => Promise<StepResult>;
} {
  return {
    handles: new Set(['host.file.patch']),
    execute: async (ctx: ExecutorContext): Promise<StepResult> =>
      await applyHostPatch(ctx, policyPath),
  };
}
