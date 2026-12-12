import { describe, expect, it } from 'vitest';
import {
  lastMatchingResult,
  loopFindingForModel,
  loopFindingFromDetails,
  loopFindingQuestion,
  type LoopFinding,
} from '../loopFinding.js';
import { applyLoopTurn, restartLoopWindows } from '../loopTurnState.js';
import { loopVarKeys } from '../callSignature.js';

const TARGET = 'memory.store.get:{"path":"/run/outputs/0537_0"}';
const KEYS = loopVarKeys('chat');

function envelope(toolName: string, status: 'SUCCEEDED' | 'FAILED', summary: string) {
  return {
    kind: 'tool_result',
    toolCallId: `${toolName}-${summary.length}`,
    toolName,
    operationId: toolName,
    status,
    ...(status === 'FAILED'
      ? { error: { error: 'validation', message: summary, retry: false } }
      : { summary }),
  };
}

describe('lastMatchingResult', () => {
  it('names the newest matching result with its status', () => {
    const turnInput = {
      newToolResults: [
        envelope('memory.store.get', 'SUCCEEDED', 'older read'),
        envelope('memory.store.get', 'SUCCEEDED', '{"stat":{"sizeBytes":22582}}'),
        envelope('api.http.call', 'SUCCEEDED', 'unrelated'),
      ],
    };
    expect(lastMatchingResult(turnInput, (e) => e.operationId === 'memory.store.get')).toBe(
      'SUCCEEDED: {"stat":{"sizeBytes":22582}}',
    );
  });

  it('reads a failure from its error message', () => {
    const turnInput = { newToolResults: [envelope('memory.store.get', 'FAILED', 'Not found')] };
    expect(lastMatchingResult(turnInput, () => true)).toBe('FAILED: Not found');
  });

  it('returns nothing when the input holds no matching result', () => {
    expect(lastMatchingResult({}, () => true)).toBeUndefined();
    expect(lastMatchingResult({ newToolResults: [] }, () => true)).toBeUndefined();
  });
});

describe('the loop finding', () => {
  const finding: LoopFinding = {
    rule: 'same_target',
    call: TARGET,
    count: 12,
    lastResult: 'SUCCEEDED: {"stat":{"sizeBytes":22582}}',
  };

  it('asks the person which call, how many times and what came back', () => {
    expect(loopFindingQuestion(finding)).toBe(
      'The loop guard stopped me before another repeat. ' +
        'I called memory.store.get on {"path":"/run/outputs/0537_0"} 12 times in the last 16 turns. ' +
        'The last one returned SUCCEEDED: {"stat":{"sizeBytes":22582}}. ' +
        'Tell me what to do next, and I will go on from here.',
    );
  });

  it('tells the model after a retry that its count has restarted', () => {
    const text = loopFindingForModel(finding, 'retry');
    expect(text).toContain('The loop guard failed the previous attempt');
    expect(text).toContain('12 times in the last 16 turns');
    expect(text).toContain('its count has restarted');
  });

  it('names an identical call and says when its result is gone', () => {
    const question = loopFindingQuestion({ rule: 'identical_call', call: 'x:{}', count: 5 });
    expect(question).toContain('I sent the same call 5 times in a row: x:{}.');
    expect(question).toContain('What the last one returned is no longer at hand.');
  });

  it('round-trips through the error details a loop failure stores', () => {
    expect(loopFindingFromDetails({ ...finding })).toEqual(finding);
    expect(loopFindingFromDetails({ rule: 'same_target', count: 12 })).toBeUndefined();
    expect(loopFindingFromDetails(null)).toBeUndefined();
  });
});

describe('restarting the loop windows', () => {
  const meta = { nowMs: 1, stepExecutionId: 'sex-1' };
  const filled = {
    [KEYS.recentSignatures]: { ref: { kind: 'inline', value: ['a'] } },
    [KEYS.recentReadTargets]: { ref: { kind: 'inline', value: [[TARGET]] } },
    [KEYS.identicalCallWarning]: { ref: { kind: 'inline', value: {} } },
    [KEYS.sameTargetWarning]: { ref: { kind: 'inline', value: {} } },
    unrelated: { ref: { kind: 'inline', value: 1 } },
  };

  it('clears both windows and warnings, keeps other variables, and writes the finding', () => {
    const restarted = restartLoopWindows(filled, 'chat', 'the finding', meta);
    expect(Object.keys(restarted).sort()).toEqual([KEYS.finding, 'unrelated'].sort());
    expect(restarted[KEYS.finding]).toMatchObject({
      ref: { kind: 'inline', value: 'the finding' },
    });
  });

  it('writes no finding when none is given', () => {
    const restarted = restartLoopWindows(filled, 'chat', undefined, meta);
    expect(Object.keys(restarted)).toEqual(['unrelated']);
  });

  it('drops the finding once the model has acted on it', () => {
    const withFinding = restartLoopWindows(filled, 'chat', 'the finding', meta);
    const { variables } = applyLoopTurn(
      { schemaVersion: 1, variables: withFinding, version: 1, updatedAtMs: 1 },
      'chat',
      [{ toolId: 'memory.store.get', args: { path: '/notes/a.md' } }],
      (toolId) => toolId,
      meta,
    );
    expect(variables[KEYS.finding]).toBeUndefined();
  });
});
