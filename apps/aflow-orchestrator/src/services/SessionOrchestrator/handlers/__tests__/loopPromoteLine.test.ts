import { describe, expect, it } from 'vitest';
import { MEMORY_READ_OPERATION_ID } from '@aflow/schemas';
import {
  CATALOG_PROMOTE_OPERATION_ID,
  PROMOTE_INSTEAD_OF_REPEAT_LINE,
  SOFT_WARNING_IDENTICAL_CONSECUTIVE,
  evaluateLoopTurn,
  type LoopTurnState,
  type LoopTurnVerdict,
  type SignatureCall,
} from '../callSignature.js';

/**
 * A model whose intended tool is not loaded calls the nearest loaded one and
 * repeats it. The identical-call warning names promotion when the turn's
 * surface carries it.
 */
function repeat(calls: SignatureCall[], canPromote: boolean): LoopTurnVerdict {
  let state: LoopTurnState = { recentSignatures: [], recentReadTargets: [] };
  let verdict: LoopTurnVerdict | undefined;
  for (let i = 0; i < SOFT_WARNING_IDENTICAL_CONSECUTIVE; i++) {
    verdict = evaluateLoopTurn(state, calls, (id) => id, canPromote);
    state = verdict.state;
  }
  return verdict!;
}

const detail: SignatureCall[] = [{ toolId: 'workflow.run.detail', args: { runId: 'r1' } }];

describe('the identical-call warning names promotion', () => {
  it('adds the promotion line when the surface carries catalog.tool.promote', () => {
    const message = repeat(detail, true).identicalCall?.warning.message;
    expect(message).toContain(PROMOTE_INSTEAD_OF_REPEAT_LINE);
  });

  it('leaves it out when the surface does not carry catalog.tool.promote', () => {
    const message = repeat(detail, false).identicalCall?.warning.message;
    expect(message).toBeDefined();
    expect(message).not.toContain('catalog.tool.promote');
  });

  it('leaves it out of a repeated promotion', () => {
    const promote = [{ toolId: CATALOG_PROMOTE_OPERATION_ID, args: { toolIds: ['x.y.z'] } }];
    const message = repeat(promote, true).identicalCall?.warning.message;
    expect(message).toBeDefined();
    expect(message).not.toContain(PROMOTE_INSTEAD_OF_REPEAT_LINE);
  });

  it('leaves it out of a repeated read of a stored target', () => {
    const read = [{ toolId: MEMORY_READ_OPERATION_ID, args: { target: { path: '/a/b' } } }];
    const message = repeat(read, true).identicalCall?.warning.message;
    expect(message).toBeDefined();
    expect(message).not.toContain(PROMOTE_INSTEAD_OF_REPEAT_LINE);
  });
});
