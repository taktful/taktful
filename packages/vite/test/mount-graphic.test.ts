// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { mountGraphic } from '../src/renderer.ts';

it('a load that fails leaves nothing behind, and rejects with its error', async () => {
  const error = new Error('no data');
  const disposed = vi.fn(() => Promise.reject(new Error('nor this')));
  class Failing extends HTMLElement {
    load = () => Promise.reject(error);
    dispose = disposed;
  }
  const container = document.createElement('div');
  document.body.append(container);
  await expect(mountGraphic(Failing, { container })).rejects.toBe(error);
  expect(container.childElementCount).toBe(0);
  expect(disposed).toHaveBeenCalledOnce();
});

it('nor does an element that is no graphic', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  await expect(
    mountGraphic(class extends HTMLElement {}, { container })
  ).rejects.toThrow(TypeError);
  expect(container.childElementCount).toBe(0);
});
