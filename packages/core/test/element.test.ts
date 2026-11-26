import type { GraphicsAPI } from 'ograf';
import { describe, expect, test } from 'vitest';
import { defineGraphic, gdd } from '@taktful/schema';
import { ografElement } from '../src/create.ts';
import type { OgrafElement, OgrafGraphic } from '../src/element.ts';

describe('OgrafElement', () => {
  test('matches the spec interface, but for the optional currentStep', () => {
    type Spec = GraphicsAPI.Graphic;
    type Ours = OgrafElement;
    // Every function of the spec is there, with the same parameters...
    type Params<K extends keyof Spec & keyof Ours> = [
      Parameters<Spec[K]>,
      Parameters<NonNullable<Ours[K]>>,
    ];
    const same = <T extends [unknown, unknown]>(
      ..._: T[0] extends T[1] ? (T[1] extends T[0] ? [] : [never]) : [never]
    ) => true;
    expect(same<Params<'load'>>()).toBe(true);
    expect(same<Params<'dispose'>>()).toBe(true);
    expect(same<Params<'playAction'>>()).toBe(true);
    expect(same<Params<'stopAction'>>()).toBe(true);
    expect(same<Params<'updateAction'>>()).toBe(true);
    expect(same<Params<'customAction'>>()).toBe(true);
    expect(same<Params<'goToTime'>>()).toBe(true);
    expect(same<Params<'setActionsSchedule'>>()).toBe(true);
  });

  test('is keyed by the descriptor: the data and the non-real-time methods', () => {
    const realTime = defineGraphic({
      id: 'rt',
      name: 'RT',
      schema: gdd.object({ text: gdd.singleLine({ default: '' }) }),
    });
    const nonRealTime = defineGraphic({
      id: 'nrt',
      name: 'NRT',
      schema: gdd.object({ text: gdd.singleLine({ default: '' }) }),
      supportsNonRealTime: true,
    });
    type RealTime = OgrafGraphic<typeof realTime>;
    type NonRealTime = OgrafGraphic<typeof nonRealTime>;
    const checks = (g: RealTime, n: NonRealTime) => {
      void g.updateAction({ data: { text: 'A' } });
      // @ts-expect-error: not a field of the data
      void g.updateAction({ data: { txet: 'A' } });
      // @ts-expect-error: a real-time graphic may not have goToTime()
      void g.goToTime({ timestamp: 0 });
      void n.goToTime({ timestamp: 0 });
      // The element made for the descriptor is one.
      const Element = ografElement(nonRealTime, {
        url: 'https://x/n.mjs',
        setup: () => ({ seek() {} }),
      });
      const made: NonRealTime = new Element();
      // Every action's payload may carry a result (ebu/ograf#82).
      void made.customAction({ id: 'x', payload: null }).then((r) => r?.result);
      void made.stopAction({}).then((r) => r?.result);
      void made.updateAction({ data: {} }).then((r) => r?.result);
      void made.playAction({}).then((r) => r.result);
      // Any graphic is an OgrafElement.
      const any: OgrafElement = made;
      return any;
    };
    expect(checks).toBeTypeOf('function');
  });
});
