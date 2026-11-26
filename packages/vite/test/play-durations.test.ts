import type { GraphicsManifest } from 'ograf';
import { describe, expect, it } from 'vitest';
import { playDurations } from '../src/play-durations.ts';

type Play = Extract<
  NonNullable<GraphicsManifest['actionDurations']>[number],
  { type: 'playAction' }
>;

const manifest = (
  stepCount: number | undefined,
  play?: Omit<Play, 'type'>
): GraphicsManifest =>
  ({
    id: 'g',
    name: 'G',
    main: 'graphic.mjs',
    supportsRealTime: true,
    supportsNonRealTime: false,
    ...(stepCount === undefined ? {} : { stepCount }),
    actionDurations: [
      { type: 'stopAction', duration: 400 },
      ...(play ? [{ type: 'playAction' as const, ...play }] : []),
    ],
  }) as GraphicsManifest;

describe('playDurations', () => {
  it('is empty without a playAction duration', () => {
    expect(playDurations(manifest(3))).toEqual([]);
  });

  it("gives every step the action's duration without step entries", () => {
    expect(playDurations(manifest(undefined, { duration: 500 }))).toEqual([
      { step: 0, duration: 500 },
    ]);
    expect(playDurations(manifest(2, { duration: 500 }))).toEqual([
      { step: 0, duration: 500 },
      { step: 1, duration: 500 },
    ]);
  });

  it('takes an exact step, then a step entry without a step, then the action', () => {
    // As the quiz declares.
    expect(
      playDurations(
        manifest(3, {
          duration: 500,
          steps: [
            { step: 0, duration: 500 },
            { step: 1, duration: 400 },
            { step: 2, duration: 800 },
          ],
        })
      )
    ).toEqual([
      { step: 0, duration: 500 },
      { step: 1, duration: 400 },
      { step: 2, duration: 800 },
    ]);
    expect(
      playDurations(
        manifest(4, {
          duration: 900,
          steps: [{ duration: 200 }, { step: 2, duration: 700 }],
        })
      )
    ).toEqual([
      { step: 0, duration: 200 },
      { step: 1, duration: 200 },
      { step: 2, duration: 700 },
      { step: 3, duration: 200 },
    ]);
    expect(
      playDurations(
        manifest(2, { duration: 900, steps: [{ step: 1, duration: 300 }] })
      )
    ).toEqual([
      { step: 0, duration: 900 },
      { step: 1, duration: 300 },
    ]);
  });

  it('leaves out -1, wherever it is found', () => {
    // As the sports scoreboard declares: step 1 depends on where it comes from.
    expect(
      playDurations(
        manifest(2, {
          duration: 650,
          steps: [
            { step: 0, duration: 650 },
            { step: 1, duration: -1 },
          ],
        })
      )
    ).toEqual([{ step: 0, duration: 650 }]);
    expect(
      playDurations(
        manifest(2, { duration: -1, steps: [{ step: 1, duration: 300 }] })
      )
    ).toEqual([{ step: 1, duration: 300 }]);
    expect(
      playDurations(manifest(2, { duration: 300, steps: [{ duration: -1 }] }))
    ).toEqual([]);
  });

  it("uses only the action's duration with stepCount 0, which has no target step", () => {
    expect(
      playDurations(
        manifest(0, {
          duration: 650,
          steps: [{ duration: 100 }, { step: 0, duration: 200 }],
        })
      )
    ).toEqual([{ step: undefined, duration: 650 }]);
  });

  it('leaves out a listed step past a known stepCount', () => {
    expect(
      playDurations(
        manifest(1, { duration: 500, steps: [{ step: 3, duration: 100 }] })
      )
    ).toEqual([{ step: 0, duration: 500 }]);
  });

  it('measures step 0 and the listed steps with stepCount -1', () => {
    expect(
      playDurations(
        manifest(-1, {
          duration: 500,
          steps: [
            { step: 4, duration: 100 },
            { duration: 300 },
            { step: 2, duration: 200 },
          ],
        })
      )
    ).toEqual([
      { step: 0, duration: 300 },
      { step: 2, duration: 200 },
      { step: 4, duration: 100 },
    ]);
  });
});
