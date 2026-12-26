// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { callLog, valueText } from '../../src/harness/log.ts';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** Opens the entry of an update with these params, and copies it. */
async function copied(params: unknown) {
  const writeText = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValue();
  const log = callLog({ shown: () => 'a', loadData: () => {} });
  document.body.replaceChildren(log.element);
  log.call({
    graphic: 'a',
    method: 'updateAction',
    params: valueText(params),
    outcome: { done: true, result: { statusCode: 200 } },
    ms: 1,
  });
  const details = log.element.querySelector('details')!;
  details.querySelector('summary')!.click();
  const part = (name: string) =>
    details.querySelector<HTMLButtonElement>(`[data-part="${name}"]`);
  await vi.waitFor(() => expect(part('copy')).not.toBeNull());
  part('copy')!.click();
  const said = details.querySelector('[role="status"]')!;
  await vi.waitFor(() => expect(said.textContent).not.toBe(''));
  return {
    said: said.textContent,
    json: JSON.parse(writeText.mock.lastCall![0]) as unknown,
    canLoad: part('load') !== null,
  };
}

it('says that a call is copied without its params when they have no JSON', async () => {
  const cycle: Record<string, unknown> = {};
  cycle.data = cycle;
  // The text of [1n] is "1", which is JSON, but not of the params.
  for (const params of [cycle, { data: { n: 1n } }, [1n]]) {
    expect(await copied(params)).toEqual({
      said: 'Copied without the params: they have no JSON',
      json: { method: 'updateAction' },
      canLoad: false,
    });
  }
  expect(await copied({ data: { n: 1 } })).toEqual({
    said: 'Copied',
    json: { method: 'updateAction', params: { data: { n: 1 } } },
    canLoad: true,
  });
});
