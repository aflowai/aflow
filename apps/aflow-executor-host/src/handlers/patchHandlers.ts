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
  isPermanentPayloadReadError,
  UnaddressablePayloadRefError,
  PayloadPermissionError,
  type PayloadDecodeError,
} from '@aflow/payload-store';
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
 * The store's own words for a failed read go to the log only. They can name a
 * filesystem path or backend detail, which the refusal an agent reads must not carry.
 */
function logStoreFailure(
  ctx: ExecutorContext,
  field: 'patch' | 'patchRef',
  ref: string,
  error: unknown,
): void {
  ctx.log.warn('stored diff read failed', {
    field,
    ref,
    errorName: error instanceof Error ? error.name : typeof error,
    error: error instanceof Error ? error.message : String(error),
  });
}

/**
 * The refusal for a stored diff the store could not read, named by the field
 * that carried it. The diff may still be there, and a retry reads the store
 * again, so this is a retryable provider failure. An agent still reads its
 * words, which a `transient` failure would replace.
 */
function storedDiffUnread(field: 'patch' | 'patchRef', ref: string): AflowError {
  return providerError(
    `The store failed to answer a read of the diff \`${field}\` names. ` +
      'Nothing was applied. Retry the call.',
    { retryable: true, details: { [field]: ref } },
  );
}

/**
 * The refusal for a reference the store cannot address, such as one naming
 * another bucket. No read of it can succeed, so a retry would repeat the same
 * refusal.
 */
function storedDiffUnaddressable(field: 'patch' | 'patchRef', ref: string): AflowError {
  return validationError(
    `The store cannot address the reference \`${field}\` carries. ` +
      'It names another bucket or is not a stored reference. ' +
      'Nothing was applied. Pass a stored reference a step reported, such as the ' +
      '`patchRef` a `host.harness.run` result reports.',
    { [field]: ref },
  );
}

/** The refusal for a stored reference in `patch` that names a payload other than a diff. */
function storedOtherInPatch(ref: string, kind: string | undefined): AflowError {
  return validationError(
    (kind === undefined || kind === 'patch'
      ? '`patch` names a stored payload whose content is not a diff. '
      : `\`patch\` names a stored \`${kind}\` payload, which is not a diff. `) +
      '`patch` takes only diff text or a stored reference to a diff, such as the ' +
      '`patchRef` a `host.harness.run` result reports.',
    { patch: ref },
  );
}

/**
 * The refusal for a stored diff the store holds but names as permanently
 * unreadable, such as bytes that do not decode or a read it may not make. A
 * retry reads the same bytes with the same access, so it would fail the same way.
 * Each kind names its own remedy. A fresh diff replaces bytes that do not
 * decode. A denied read is not one diff's fault. Access belongs to the store
 * and the executor's credential or file mode, so a fresh diff written to the
 * same store is denied again, and only the operator can grant the access.
 */
function storedDiffUnreadable(
  field: 'patch' | 'patchRef',
  ref: string,
  error: PayloadDecodeError | PayloadPermissionError,
): AflowError {
  const kindAndRemedy =
    error instanceof PayloadPermissionError
      ? 'The store was refused read access to it. ' +
        'Nothing was applied, and every read from this store fails the same way ' +
        "until the executor's credential or file mode is granted read access to it. " +
        'That change is outside your reach. Report it to the operator instead of ' +
        'retrying or commissioning the change again, since a fresh diff lands in the same store.'
      : 'Its stored bytes do not decode as JSON. ' +
        'Nothing was applied, and a later read of this reference fails the same way. ' +
        'Commission the change again for a fresh `patchRef`.';
  return validationError(
    `The store holds the diff \`${field}\` names but cannot read it. ${kindAndRemedy}`,
    { [field]: ref },
  );
}

/**
 * Why a stored diff could not be read. A failure the store names as permanent
 * is refused as such. Otherwise the store is asked without fetching the diff.
 * A diff the store no longer holds has expired. One it still holds, or a store
 * that fails to answer, is a failed read a retry can recover. A refusal of
 * another tenant's payload keeps its own words.
 */
async function unreadDiff(
  ctx: ExecutorContext,
  field: 'patch' | 'patchRef',
  ref: string,
  readError: unknown,
): Promise<AflowError> {
  if (isPermanentPayloadReadError(readError)) {
    logStoreFailure(ctx, field, ref, readError);
    return storedDiffUnreadable(field, ref, readError);
  }
  let exists: boolean;
  try {
    exists = await ctx.payloadExists(ref);
  } catch (error) {
    if (error instanceof PayloadAccessError) return error.toAflowError();
    logStoreFailure(ctx, field, ref, readError);
    logStoreFailure(ctx, field, ref, error);
    return storedDiffUnread(field, ref);
  }
  if (!exists) return storedDiffGone(field, ref);
  logStoreFailure(ctx, field, ref, readError);
  return storedDiffUnread(field, ref);
}

/**
 * The stored payload a reference names, read from the store. A refusal of
 * another tenant's payload keeps its own words. A reference the store cannot
 * address is a caller error. Any other failed read is a permanent failure the
 * store names, an expired diff or a store fault a retry can recover.
 */
async function readStoredDiff(
  ctx: ExecutorContext,
  field: 'patch' | 'patchRef',
  ref: string,
): Promise<{ readonly stored: unknown } | AflowError> {
  try {
    return { stored: await ctx.readPayload(ref) };
  } catch (error) {
    if (error instanceof PayloadAccessError) return error.toAflowError();
    if (error instanceof UnaddressablePayloadRefError) {
      logStoreFailure(ctx, field, ref, error);
      return storedDiffUnaddressable(field, ref);
    }
    return await unreadDiff(ctx, field, ref, error);
  }
}

/**
 * The diff a stored reference in `patch` names, read from the store here. A
 * flow's `$ref` leaves the reference itself when the resolver's read fails,
 * and a caller may write one by hand. The handler reads it either way, so a
 * retry after a store fault reads the store afresh. A reference whose name
 * carries another payload kind is refused without a read.
 */
async function storedDiffInPatch(ctx: ExecutorContext, ref: string): Promise<string | AflowError> {
  const parsed = parsePayloadRef(ref);
  const kind = parsed?.form === 'object' ? parsed.payloadKind : undefined;
  if (kind !== undefined && kind !== 'patch') return storedOtherInPatch(ref, kind);
  const read = await readStoredDiff(ctx, 'patch', ref);
  if (!('stored' in read)) return read;
  const { stored } = read;
  if (typeof stored !== 'string' || !UNIFIED_DIFF_START.test(stored)) {
    return storedOtherInPatch(ref, kind);
  }
  if (Buffer.byteLength(stored, 'utf8') > DIFF_CEILING_BYTES) {
    return validationError(
      `The diff \`patch\` names is over the ${String(DIFF_CEILING_BYTES / (1024 * 1024))} MB ` +
        'a patch applies.',
      { patch: ref },
    );
  }
  return stored;
}

/**
 * The diff the call names, as text: the bytes it carried, or the stored diff its
 * `patch` or `patchRef` points at. A ref is read through the job's own tenant, so one
 * naming another tenant's payload is refused before anything is fetched.
 */
async function diffOf(
  ctx: ExecutorContext,
  input: z.infer<typeof HostFilePatchInputSchema>,
): Promise<string | AflowError> {
  if (input.patchRef === undefined) {
    const patch = input.patch?.trim();
    if (patch !== undefined && STORED_REF.test(patch)) return await storedDiffInPatch(ctx, patch);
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
  const read = await readStoredDiff(ctx, 'patchRef', input.patchRef);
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
