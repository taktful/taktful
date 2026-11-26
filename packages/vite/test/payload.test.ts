import { describe, expect, it } from 'vitest';
import { payloadProblems } from '../src/payload.ts';

describe('payloadProblems', () => {
  it.each([
    ['nothing', undefined],
    ['a success', { statusCode: 200 }],
    ['a message', { statusCode: 200, statusMessage: 'ok' }],
    ['a refusal', { statusCode: 409, statusMessage: 'busy' }],
    ['a step', { statusCode: 200, currentStep: 0 }],
    ['the end, no step', { statusCode: 200, currentStep: undefined }],
    ['a result and a vendor key', { statusCode: 200, result: [1], v_x: 'y' }],
  ])('%s is fine', (_, result) => {
    expect(payloadProblems(result, { stepCount: 2 })).toEqual([]);
  });

  it.each([
    ['null', null, 'null is not an object'],
    ['a string', 'ok', '"ok" is not an object'],
    ['an array', [], '[] is not an object'],
    ['no status', {}, 'statusCode undefined is not an HTTP status'],
    [
      'a fraction',
      { statusCode: 200.5 },
      'statusCode 200.5 is not an HTTP status',
    ],
    [
      'a status as text',
      { statusCode: '200' },
      'statusCode "200" is not an HTTP status',
    ],
    [
      'no such status',
      { statusCode: 99 },
      'statusCode 99 is not an HTTP status',
    ],
    [
      'a message that is not text',
      { statusCode: 200, statusMessage: 42 },
      'statusMessage 42 is not a string',
    ],
    [
      'a negative step',
      { statusCode: 200, currentStep: -1 },
      'currentStep -1 is not a step',
    ],
    [
      'a step past the last',
      { statusCode: 200, currentStep: 2 },
      'currentStep 2 is past the last of 2 steps',
    ],
  ])('%s is a problem', (_, result, problem) => {
    const problems = payloadProblems(result, { stepCount: 2 });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(problem);
  });

  it('allows any step when the number of steps is unknown', () => {
    expect(
      payloadProblems({ statusCode: 200, currentStep: 7 }, { stepCount: -1 })
    ).toEqual([]);
  });
});
