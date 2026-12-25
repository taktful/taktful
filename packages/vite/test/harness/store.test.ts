// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The records are in the module, so each test takes a new one: a page load.
const pageLoad = async () => {
  vi.resetModules();
  return import('../../src/harness/store.ts');
};

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('store(id, …)', () => {
  it('keeps one record per graphic, changed key by key', async () => {
    const { store, stored } = await pageLoad();
    store('a', { data: { x: 1 }, onAir: true, step: 2 });
    store('b', { schedule: '[]' });
    store('a', { onAir: false, step: undefined });
    expect(stored('a')).toEqual({ data: { x: 1 }, onAir: false });
    expect(stored('b')).toEqual({ schedule: '[]' });
    expect(stored('c')).toEqual({});
  });

  it('is there after a page load', async () => {
    (await pageLoad()).store('a', { data: { x: 1 } });
    expect((await pageLoad()).stored('a')).toEqual({ data: { x: 1 } });
  });

  it('gives a copy: a graphic that changes its data does not change the record', async () => {
    const { store, stored } = await pageLoad();
    const data = { list: [1] };
    store('a', { data });
    data.list.push(2);
    (stored('a').data!.list as number[]).push(3);
    expect(stored('a')).toEqual({ data: { list: [1] } });
  });

  it('works without storage, blocked or full', async () => {
    const { store, stored } = await pageLoad();
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    store('full', { step: 1 });
    expect(stored('full')).toEqual({ step: 1 });
    // Blocked: reading the global throws.
    const blocked = vi
      .spyOn(globalThis, 'sessionStorage', 'get')
      .mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
    expect(stored('blocked')).toEqual({});
    store('blocked', { step: 1 });
    store('blocked', { onAir: true });
    expect(stored('blocked')).toEqual({ step: 1, onAir: true });
    blocked.mockRestore();
  });

  it('reads anything that is not a record as none', async () => {
    for (const text of ['null', '[1]', '"x"', '5', '{']) {
      sessionStorage.setItem('taktful:a', text);
      expect((await pageLoad()).stored('a')).toEqual({});
    }
  });
});

describe('storeForm(id, …)', () => {
  const record = {
    value: { x: 1 },
    pending: {},
    views: {},
    open: [],
    closed: [],
    edited: [],
  };

  it('keeps the form beside the rest, and takes it out again', async () => {
    const { store, storeForm, stored } = await pageLoad();
    storeForm('a', undefined);
    expect(sessionStorage.length).toBe(0);
    store('a', { data: { x: 0 } });
    storeForm('a', record);
    expect(stored('a')).toEqual({ data: { x: 0 }, record });
    expect((await pageLoad()).stored('a')).toEqual({ data: { x: 0 }, record });
    storeForm('a', undefined);
    expect((await pageLoad()).stored('a')).toEqual({ data: { x: 0 } });
  });

  it('forReload: false keeps it until a page load, whatever else is stored, until it is kept again', async () => {
    const { isFormInMemoryOnly, store, storeForm, stored } = await pageLoad();
    storeForm('a', { ...record, value: { x: 9 } });
    storeForm('a', record, { forReload: false });
    store('a', { onAir: true });
    expect(isFormInMemoryOnly('a')).toBe(true);
    expect(stored('a')).toEqual({ onAir: true, record });
    expect((await pageLoad()).stored('a')).toEqual({ onAir: true });

    storeForm('a', record);
    expect(isFormInMemoryOnly('a')).toBe(false);
    expect((await pageLoad()).stored('a')).toEqual({ onAir: true, record });
  });
});
