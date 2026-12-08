import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Expect, TestType } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OGRAF_SPEC_NAME } from '@taktful/schema/spec-revision';
import {
  ografConformance,
  type ConformanceProfile,
} from '../src/conformance.ts';

/**
 * A stand-in for Playwright's test, which only records the titles, the
 * tags by title, and the describe titles.
 */
const recorder = () => {
  const titles: string[] = [];
  const tags: Record<string, string[]> = {};
  const describes: string[] = [];
  const test = Object.assign(
    (title: string, details?: { tag?: string | string[] }) => {
      titles.push(title);
      const tag = typeof details === 'object' ? details.tag : undefined;
      tags[title] = tag === undefined ? [] : [tag].flat();
    },
    {
      describe: (title: string, body: () => void) => {
        describes.push(title);
        body();
      },
    }
  ) as unknown as TestType<any, any>;
  return { test, titles, tags, describes };
};

const noExpect = (() => {}) as unknown as Expect;

describe('ografConformance', () => {
  let outDir: string;
  /** Writes a built manifest with these fields into outDir. */
  const built = (id: string, fields: object) =>
    writeFileSync(
      join(outDir, `${id}.ograf.json`),
      JSON.stringify({
        $schema:
          'https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json',
        id,
        name: id,
        main: `${id}.mjs`,
        supportsRealTime: true,
        supportsNonRealTime: false,
        ...fields,
      })
    );

  beforeEach(() => {
    outDir = mkdtempSync(join(tmpdir(), 'conformance-'));
  });
  afterEach(() => {
    rmSync(outDir, { recursive: true, force: true });
  });

  it('refuses updateDurations for a graphic without real time', () => {
    built('frames', { supportsRealTime: false, supportsNonRealTime: true });
    const { test } = recorder();
    expect(() =>
      ografConformance(test, noExpect, 'frames', {
        outDir,
        updateDurations: [{ data: { text: 'a' }, duration: 100 }],
      })
    ).toThrow(
      'ografConformance: "frames" does not support real time, so its updateDurations would never be measured'
    );
    // Without them, the suite is declared as before.
    expect(() =>
      ografConformance(test, noExpect, 'frames', { outDir })
    ).not.toThrow();
  });

  // Issue 1, item 168: the refusal a graphic without real time gives its
  // scheduled update, declared, since there is no live answer.
  describe('updateRefusal', () => {
    const refusal = { statusCode: 400, statusMessage: 'No' };
    it('is taken for a graphic without real time, with updateData', () => {
      built('frames', { supportsRealTime: false, supportsNonRealTime: true });
      const { test } = recorder();
      expect(() =>
        ografConformance(test, noExpect, 'frames', {
          outDir,
          updateData: { text: 'a' },
          updateRefusal: refusal,
        })
      ).not.toThrow();
    });

    it('is refused for a graphic with real time, where live answers', () => {
      built('both', { supportsNonRealTime: true });
      const { test } = recorder();
      expect(() =>
        ografConformance(test, noExpect, 'both', {
          outDir,
          updateData: { text: 'a' },
          updateRefusal: refusal,
        })
      ).toThrow(
        'ografConformance: "both" supports real time, so a seek may answer the refusal live gives updateData, not updateRefusal'
      );
    });

    it('is refused without updateData', () => {
      built('frames', { supportsRealTime: false, supportsNonRealTime: true });
      const { test } = recorder();
      expect(() =>
        ografConformance(test, noExpect, 'frames', {
          outDir,
          updateRefusal: refusal,
        })
      ).toThrow(
        'ografConformance: "frames" gives updateRefusal without updateData, so no update is scheduled to refuse'
      );
    });

    it('is refused with a status that is not a refusal', () => {
      built('frames', { supportsRealTime: false, supportsNonRealTime: true });
      const { test } = recorder();
      for (const statusCode of [200, 500]) {
        expect(() =>
          ografConformance(test, noExpect, 'frames', {
            outDir,
            updateData: { text: 'a' },
            updateRefusal: { statusCode },
          })
        ).toThrow(
          `ografConformance: "frames": updateRefusal's statusCode ${statusCode} is not a refusal, a status other than 200 and 500`
        );
      }
    });
  });

  // Issue 1, item 169: updateDurations times a fixed declared update in
  // place of updateData, which the graphic may refuse on air.
  it('times a fixed declared update with updateDurations when given, else with updateData', () => {
    built('live', {
      actionDurations: [{ type: 'updateAction', duration: 300 }],
    });
    const timed = (options: object) => {
      const { test, titles } = recorder();
      ografConformance(test, noExpect, 'live', {
        outDir,
        updateData: { text: 'refused' },
        ...options,
      });
      return titles.filter((t) => t.startsWith('updateAction'));
    };
    expect(timed({})).toEqual(['updateAction takes the declared 300 ms']);
    expect(
      timed({ updateDurations: [{ data: { text: 'a' }, duration: 300 }] })
    ).toEqual(['updateAction with {"text":"a"} takes 300 ms']);
  });

  it('gives two equal updateDurations entries distinct titles, and leaves a single one as it was', () => {
    built('live', {
      actionDurations: [{ type: 'updateAction', duration: -1 }],
    });
    const { test, titles } = recorder();
    ografConformance(test, noExpect, 'live', {
      outDir,
      updateDurations: [
        { data: { text: 'a' }, duration: 100 },
        { data: { text: 'b' }, duration: 100 },
        { data: { text: 'a' }, duration: 100 },
      ],
    });
    const updates = titles.filter((t) => t.startsWith('updateAction with'));
    expect(updates).toEqual([
      'updateAction with {"text":"a"} takes 100 ms (entry 1)',
      'updateAction with {"text":"b"} takes 100 ms',
      'updateAction with {"text":"a"} takes 100 ms (entry 3)',
    ]);
    expect(new Set(titles).size).toBe(titles.length);
  });

  // Issue 1, item 37: per-data takes, as updateDurations gives updates.
  describe('playDurations', () => {
    it('declares a take per entry, tagged @library, two equal entries with distinct titles', () => {
      built('live', {
        stepCount: 2,
        actionDurations: [{ type: 'playAction', duration: -1 }],
      });
      const { test, titles, tags } = recorder();
      ografConformance(test, noExpect, 'live', {
        outDir,
        playDurations: [
          { data: { text: 'a' }, duration: 100 },
          { data: { text: 'bb' }, duration: 200 },
          { data: { text: 'a' }, duration: 100 },
        ],
      });
      const plays = titles.filter((t) => t.startsWith('playAction with {'));
      expect(plays).toEqual([
        'playAction with {"text":"a"} takes 100 ms (entry 1)',
        'playAction with {"text":"bb"} takes 200 ms',
        'playAction with {"text":"a"} takes 100 ms (entry 3)',
      ]);
      for (const title of plays) expect(tags[title]).toEqual(['@library']);
      // A declared -1 is measured by nothing else.
      expect(titles.filter((t) => t.includes('takes the declared'))).toEqual(
        []
      );
    });

    it("refuses an entry that contradicts the take's fixed declared duration, as updateDurations does", () => {
      built('fixed', {
        actionDurations: [{ type: 'playAction', duration: 300 }],
      });
      const { test } = recorder();
      expect(() =>
        ografConformance(test, noExpect, 'fixed', {
          outDir,
          playDurations: [{ data: { text: 'a' }, duration: 999 }],
        })
      ).toThrow(
        'ografConformance: "fixed" declares playAction 300 ms, but playDurations gives 999 ms for {"text":"a"}'
      );
      // An entry that agrees is measured besides the declared take.
      ografConformance(test, noExpect, 'fixed', {
        outDir,
        playDurations: [{ data: { text: 'a' }, duration: 300 }],
      });
    });

    it("compares with the take's own step entry, and names the step for a graphic with steps", () => {
      // Step 0's entry is the take's; the entry without a step is not.
      built('steps', {
        stepCount: 2,
        actionDurations: [
          {
            type: 'playAction',
            duration: -1,
            steps: [{ step: 0, duration: 400 }, { duration: 100 }],
          },
        ],
      });
      const { test } = recorder();
      expect(() =>
        ografConformance(test, noExpect, 'steps', {
          outDir,
          playDurations: [{ data: {}, duration: 100 }],
        })
      ).toThrow(
        'ografConformance: "steps" declares playAction to step 0 400 ms, but playDurations gives 100 ms for {}'
      );
      // Without its own entry, the entry without a step applies to it.
      built('no-own', {
        stepCount: 2,
        actionDurations: [
          { type: 'playAction', duration: -1, steps: [{ duration: 100 }] },
        ],
      });
      expect(() =>
        ografConformance(test, noExpect, 'no-own', {
          outDir,
          playDurations: [{ data: {}, duration: 250 }],
        })
      ).toThrow('"no-own" declares playAction to step 0 100 ms');
    });

    it('refuses playDurations for a graphic without real time', () => {
      built('frames', { supportsRealTime: false, supportsNonRealTime: true });
      const { test } = recorder();
      expect(() =>
        ografConformance(test, noExpect, 'frames', {
          outDir,
          playDurations: [{ data: { text: 'a' }, duration: 100 }],
        })
      ).toThrow(
        'ografConformance: "frames" does not support real time, so its playDurations would never be measured'
      );
    });
  });

  it('names the spec revision in the describe title', () => {
    built('live', {});
    const { test, describes } = recorder();
    ografConformance(test, noExpect, 'live', { outDir });
    expect(describes).toEqual([`live: conformance to ${OGRAF_SPEC_NAME}`]);
    expect(OGRAF_SPEC_NAME).toBe('OGraf v1 at ebu/ograf@f89f789');
  });

  describe('profiles', () => {
    /** Real and non-real time, a custom action, durations to measure. */
    const both = () =>
      built('both', {
        supportsNonRealTime: true,
        stepCount: 2,
        customActions: [{ id: 'flash', name: 'Flash' }],
        actionDurations: [
          { type: 'playAction', duration: 500 },
          { type: 'stopAction', duration: 300 },
          { type: 'updateAction', duration: -1 },
          { type: 'customAction', customActionId: 'flash', duration: 200 },
        ],
      });
    const declared = (profiles?: ConformanceProfile[]) => {
      const { test, titles, tags } = recorder();
      ografConformance(test, noExpect, 'both', {
        outDir,
        updateDurations: [{ data: { text: 'a' }, duration: 100 }],
        ...(profiles && { profiles }),
      });
      return { titles, tags };
    };
    const spec = [
      'the manifest in the folder is valid against the official schema',
      'loads, plays and stops with shadow mode none',
      'playAction without goto or delta, and past the last step',
      'skipAnimation resolves at once',
      'action payloads have only the keys the spec allows',
      'overlapping calls all resolve and end where they would one by one',
      'non-real-time frames depend only on the time',
    ];
    const devtool = [
      'loads, plays and stops with shadow mode open',
      'loads, plays and stops with shadow mode closed',
      'leaves defining its element to the renderer (DevTool)',
      'has an open shadow root, so renderers do not wrap it (DevTool)',
      'a new schedule redraws the frame at the time last sought (DevTool)',
    ];
    const library = [
      'dispose() during load() wins',
      'dispose() while load() waits for fonts and images wins',
      'an unknown custom action is refused (this library)',
      'playAction to step 0 takes the declared 500 ms',
      'playAction to step 1 takes the declared 500 ms',
      'stopAction takes the declared 300 ms',
      'updateAction with {"text":"a"} takes 100 ms',
      'customAction flash takes the declared 200 ms',
      'actions are refused while rendering non-real-time (this library)',
    ];

    beforeEach(both);

    it('declares every group by default, each test tagged with its own', () => {
      const { titles, tags } = declared();
      expect([...titles].sort()).toEqual(
        [...spec, ...devtool, ...library].sort()
      );
      for (const title of spec) expect(tags[title]).toEqual(['@spec']);
      for (const title of devtool) expect(tags[title]).toEqual(['@devtool']);
      for (const title of library) expect(tags[title]).toEqual(['@library']);
    });

    it('declares only the groups given', () => {
      expect(declared(['spec']).titles.sort()).toEqual([...spec].sort());
      expect(declared(['devtool']).titles.sort()).toEqual([...devtool].sort());
      expect(declared(['library']).titles.sort()).toEqual([...library].sort());
      expect(declared(['spec', 'devtool']).titles.sort()).toEqual(
        [...spec, ...devtool].sort()
      );
    });

    it('refuses an unknown profile and an empty list', () => {
      expect(() =>
        declared(['spec', 'devtools' as ConformanceProfile])
      ).toThrow(
        'ografConformance: unknown profile "devtools"; the profiles are spec, devtool, library'
      );
      expect(() => declared([])).toThrow(
        'ografConformance: profiles is empty, so "both" would have no checks'
      );
    });
  });
});
