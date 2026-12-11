import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PayloadKind, PayloadRef, SessionId, StepExecutionId, TenantId } from '@aflow/schemas';
import {
  createPayloadStore,
  isPermanentPayloadReadError,
  PayloadPermissionError,
  type PayloadStore,
} from '../store.js';

const gcs = vi.hoisted(() => ({ downloadError: undefined as unknown }));

vi.mock('@google-cloud/storage', () => {
  class Storage {
    bucket(): { file: () => { download: () => Promise<[Buffer]> } } {
      return {
        file() {
          return {
            download(): Promise<[Buffer]> {
              return Promise.reject(gcs.downloadError);
            },
          };
        },
      };
    }
  }
  return { Storage };
});

/** The shape the GCS client rejects with: an `Error` carrying the HTTP status as `code`. */
function apiError(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

const BUCKET = 'payload-bucket';

describe('GCS retrieve failure classification', () => {
  let store: PayloadStore;
  let ref: PayloadRef;

  beforeEach(() => {
    store = createPayloadStore({ bucketName: BUCKET });
    ref = store.buildRef({
      tenantId: '00000000-0000-4000-8000-000000000001' as TenantId,
      runId: '11111111-1111-4111-8111-111111111111' as SessionId,
      stepExecutionId: '22222222-2222-4222-8222-222222222222' as StepExecutionId,
      attempt: 1,
      kind: 'output' as PayloadKind,
    });
  });

  it('names an HTTP 403 as a permanent permission error', async () => {
    const denied = apiError(403, 'caller does not have storage.objects.get access');
    gcs.downloadError = denied;
    const read = store.retrieve(ref);
    await expect(read).rejects.toBeInstanceOf(PayloadPermissionError);
    await expect(read).rejects.toSatisfy(isPermanentPayloadReadError);
    await expect(read).rejects.toHaveProperty('cause', denied);
  });

  it.each([
    [404, 'No such object'],
    [429, 'Rate limit exceeded'],
    [503, 'Service unavailable'],
  ])('passes an HTTP %i through unclassified', async (code, message) => {
    const failure = apiError(code, message);
    gcs.downloadError = failure;
    const read = store.retrieve(ref);
    await expect(read).rejects.toBe(failure);
    await expect(read).rejects.not.toSatisfy(isPermanentPayloadReadError);
  });

  it('does not read the status from the message text', async () => {
    const failure = new Error('upstream answered 403');
    gcs.downloadError = failure;
    await expect(store.retrieve(ref)).rejects.toBe(failure);
  });
});
