import { describe, expect, it } from 'vitest';
import {
  callElement,
  messageOf,
  succeeded,
  type CallOutcome,
} from '../../src/harness/call.ts';

describe('callElement()', () => {
  it('gives the result, with the element as this', async () => {
    const element = {
      name: 'board',
      async load(params: unknown) {
        return { from: this.name, params };
      },
    };
    expect(await callElement(element, 'load', 1)).toEqual({
      done: true,
      result: { from: 'board', params: 1 },
    });
  });

  it('says a method threw, was rejected or is missing', async () => {
    const error = new Error('no');
    const element = {
      throws() {
        throw error;
      },
      rejects: () => Promise.reject(error),
      text: 'not a method',
    };
    for (const method of ['throws', 'rejects']) {
      expect(await callElement(element, method)).toEqual({
        done: false,
        kind: 'threw',
        error,
      });
    }
    for (const method of ['text', 'other']) {
      expect(await callElement(element, method)).toMatchObject({
        done: false,
        kind: 'missing',
        error: new Error(`The graphic has no ${method}()`),
      });
    }
  });
});

describe('succeeded()', () => {
  const done = (result: unknown): CallOutcome => ({ done: true, result });

  it('is a done call without a status, or with one below 300', () => {
    for (const result of [undefined, null, {}, 'x', { statusCode: 200 }]) {
      expect(succeeded(done(result)), JSON.stringify(result)).toBe(true);
    }
  });

  it('is not a resolved refusal, nor a call that is not done', () => {
    for (const statusCode of [300, 400, 409, 500]) {
      expect(succeeded(done({ statusCode }))).toBe(false);
    }
    for (const kind of ['threw', 'missing', 'not-mounted'] as const) {
      expect(succeeded({ done: false, kind, error: undefined })).toBe(false);
    }
  });
});

describe('messageOf()', () => {
  it('is the statusMessage of a result, when there is something in it', () => {
    const of = (result: unknown) => messageOf({ done: true, result });
    expect(of({ statusCode: 200, statusMessage: 'late' })).toBe('late');
    expect(of({ statusMessage: 'late' })).toBe('late');
    for (const result of [undefined, null, 'x', {}]) {
      expect(of(result)).toBeUndefined();
    }
    for (const statusMessage of ['', 4, null]) {
      expect(of({ statusMessage })).toBeUndefined();
    }
    const error = Object.assign(new Error('no'), { statusMessage: 'no' });
    expect(messageOf({ done: false, kind: 'threw', error })).toBeUndefined();
  });
});
