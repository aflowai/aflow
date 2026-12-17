import { describe, expect, it } from 'vitest';
import { MEMORY_READ_OPERATION_ID } from '@aflow/schemas';
import {
  CATALOG_PROMOTE_OPERATION_ID,
  PROMOTE_INSTEAD_OF_REPEAT_LINE,
  SIGNATURE_WINDOW,
  SOFT_WARNING_IDENTICAL_CONSECUTIVE,
  buildCallSignature,
  callSignatureToolIds,
  evaluateLoopTurn,
  type LoopTurnState,
  type LoopWarning,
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

describe('the first identical-call warning lists recent tools off the surface', () => {
  const start = [{ toolId: 'workflow.run.start', args: { slug: 'a|b:{c}' } }];
  const surface = ['catalog.tool.promote', 'workflow.run.detail'];

  /** One call of workflow.run.start, then the detail call repeated. */
  function substitute(repeats: number): LoopTurnVerdict[] {
    let state: LoopTurnState = { recentSignatures: [], recentReadTargets: [] };
    const verdicts: LoopTurnVerdict[] = [];
    for (const calls of [start, ...Array<SignatureCall[]>(repeats).fill(detail)]) {
      const verdict = evaluateLoopTurn(state, calls, (id) => id, true, surface);
      verdicts.push(verdict);
      state = verdict.state;
    }
    return verdicts;
  }

  it('names the tool used in the window that the surface no longer carries', () => {
    const first = substitute(SOFT_WARNING_IDENTICAL_CONSECUTIVE).at(-1)?.identicalCall?.warning;
    expect(first?.severity).toBe('warning');
    expect(first?.recentToolsOffSurface).toEqual({
      withinTurns: SIGNATURE_WINDOW,
      toolIds: ['workflow.run.start'],
    });
  });

  it('lists it at the first warning only', () => {
    const later = substitute(SOFT_WARNING_IDENTICAL_CONSECUTIVE + 1).at(-1)?.identicalCall?.warning;
    expect(later?.severity).toBe('final_warning');
    expect(later?.recentToolsOffSurface).toBeUndefined();
  });

  it('adds nothing when every recent tool is still loaded', () => {
    let state: LoopTurnState = { recentSignatures: [], recentReadTargets: [] };
    let warning: LoopWarning | undefined;
    for (let i = 0; i < SOFT_WARNING_IDENTICAL_CONSECUTIVE; i++) {
      const verdict = evaluateLoopTurn(state, detail, (id) => id, true, surface);
      warning = verdict.identicalCall?.warning;
      state = verdict.state;
    }
    expect(warning?.severity).toBe('warning');
    expect(warning?.recentToolsOffSurface).toBeUndefined();
  });

  it('reads tool ids from a signature whose arguments hold a separator', () => {
    const signature = buildCallSignature([...start, ...detail]);
    expect(callSignatureToolIds(signature).sort()).toEqual(
      ['workflow.run.detail', 'workflow.run.start'].sort(),
    );
  });
});
