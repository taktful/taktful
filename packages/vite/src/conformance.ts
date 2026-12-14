import { createDefault, type JsonSchema } from '@taktful/core/check';
import type { Expect, Page, TestType } from '@playwright/test';
import { OGRAF_SPEC_NAME } from '@taktful/schema/spec-revision';
import { validateManifest } from '@taktful/schema/validate';
import { payloadProblems } from './payload.ts';
import { playDurations as declaredPlays } from './play-durations.ts';
import { beginAndWait } from './prepare-wait.ts';
import {
  disposeDuringLoad,
  frameOf,
  isRefusal,
  liveRefusal,
  mount,
  readManifest,
  type LiveRefusal,
} from './testing.ts';
import { describeTimings, measure } from './timing.ts';

export interface ConformanceOptions {
  /**
   * The output folder of `vite build`, relative to the working directory.
   * Default `dist` in the `root` given to `playwrightConfig()`, or in the
   * working directory without one.
   */
  outDir?: string;
  /** Timeout per test in ms. By default Playwright's configured timeout. */
  timeout?: number;
  /**
   * Real ms to wait for each action's prepares before moving the manual
   * clock in the scheduled update checks. Defaults to half the test
   * timeout, up to 30 000 ms, or 30 000 ms with no test timeout.
   */
  prepareWait?: number;
  /** Data for `load()`. Defaults to the schema defaults. */
  data?: unknown;
  /**
   * How far a measured animation may be from `actionDurations`, in ms.
   * Default 250. A measurement that misses while the page stalled (frames
   * more than 50 ms apart) is taken again on a fresh mount, up to three
   * times; one that misses while frames kept coming fails at once.
   */
  durationTolerance?: number;
  /**
   * Data for an `updateAction()` that changes what is on screen. With it,
   * a fixed declared `updateAction` duration is measured too (with the
   * data in `updateDurations` instead, when given), and the
   * non-real-time checks schedule the update at 1000 ms. A seek from then
   * on may answer exactly the refusal live gave that update (a status
   * other than 200 and 500; a 500 is never taken), learned by playing the
   * schedule's actions before it live at their times: on a manual clock
   * for a graphic that runs on the clock the renderer gives (tempo's), so the
   * update meets the state at exactly 1000 ms; in real time otherwise, as
   * close to that state as real time allows. A graphic without real time
   * has no live answer, so all its seeks must succeed, unless
   * `updateRefusal` declares the refusal.
   */
  updateData?: unknown;
  /**
   * For a graphic without real time, the refusal it gives `updateData`:
   * a seek at or after the update's time (1000 ms) may answer exactly it,
   * compared whole (status, message and result; a field left out must be
   * missing from the answer too). The status must be a refusal's, other
   * than 200 and 500. Refused for a graphic with real time, where live's
   * answer is the one taken, and without `updateData`.
   */
  updateRefusal?: {
    statusCode: number;
    statusMessage?: string;
    result?: unknown;
  };
  /**
   * Payloads for custom actions, by id, where the defaults of the action's
   * schema are not a good one. Default: those defaults, or `null` for an
   * action without a schema. Used for every call the suite makes, and to
   * measure a custom action's declared duration.
   */
  customPayloads?: Record<string, unknown>;
  /**
   * Updates and how long each takes, in ms, measured on air. For a graphic
   * whose update takes different times for different data (declared `-1`,
   * unknown), where the manifest gives the suite nothing to check against.
   * An entry must agree with a fixed declared duration; with one, the
   * entries time it in place of `updateData`, for a graphic that refuses
   * `updateData` on air (which the non-real-time checks then cover).
   * Refused for a graphic without real time, where nothing is measured on
   * air.
   */
  updateDurations?: { data: unknown; duration: number }[];
  /**
   * Takes and how long each takes, in ms, measured on air: each entry's
   * data is loaded and played, and the take timed. For a graphic whose
   * take takes different times for different data (declared `-1`,
   * unknown), where the manifest gives the suite nothing to check against.
   * An entry must agree with a fixed declared duration of the take. Refused
   * for a graphic without real time, where nothing is measured on air.
   */
  playDurations?: { data: unknown; duration: number }[];
  /**
   * The groups of checks to declare, by where their expectations come from
   * (see ConformanceProfile). Default all of them. Each test is tagged with
   * its group, as `@spec`, `@devtool` or `@library`.
   */
  profiles?: readonly ConformanceProfile[];
}

/**
 * Where a check's expectation comes from: `spec`, the OGraf spec at the
 * revision the suite names; `devtool`, what OGraf DevTool needs beyond the
 * spec; `library`, this library's own rules and measurements (declared
 * durations measured, refusals with its status codes, its stage emptied).
 */
export type ConformanceProfile = 'spec' | 'devtool' | 'library';

/** Every profile, the default. */
export const conformanceProfiles: readonly ConformanceProfile[] = [
  'spec',
  'devtool',
  'library',
];

type Test = TestType<any, any>;

/**
 * How live answered a case's scheduled update, and how it was asked; or,
 * for a graphic without real time, the refusal `updateRefusal` declares.
 */
type LiveUpdate = {
  /** What live answered, as `begin()` gives it (answerForm()). */
  answer: unknown;
  refusal: LiveRefusal | undefined;
  how: 'on the clock' | 'in real time' | 'declared';
};

/**
 * What the `n`th call started with `begin()` on graphic `index` resolved to,
 * waiting for that call only.
 */
const begunAnswer = (page: Page, index: number, n: number) =>
  page.evaluate(
    ([i, at]) =>
      (window as unknown as { __begun: Record<number, Promise<unknown>[]> })
        .__begun[i]![at],
    [index, n] as const
  );

/**
 * The titles of a list of entries, each with its place in the list when
 * another entry has the same title, so the titles differ.
 */
function entryTitles(titles: string[]): string[] {
  return titles.map((title, i) =>
    titles.indexOf(title) !== titles.lastIndexOf(title)
      ? `${title} (entry ${i + 1})`
      : title
  );
}

/**
 * A successful result: `undefined`, which the spec allows from the actions,
 * `load`, `goToTime` and `setActionsSchedule`, or a payload with a 2xx
 * `statusCode` and any allowed keys besides. `dispose` is held to a payload
 * (see expectDisposed), as the spec text types it.
 */
const succeeded = (result: unknown) => {
  if (result === undefined) return true;
  const code = (result as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' && code >= 200 && code < 300;
};

/**
 * Playwright tests that check a built graphic against the OGraf spec, the
 * way DevTool loads it, and against what DevTool and this library ask
 * beyond it (see `profiles`). Call inside a test file, once per manifest:
 *
 *   ografConformance(test, expect, 'chat-message');
 */
export function ografConformance(
  test: Test,
  expect: Expect,
  id: string,
  {
    outDir,
    data,
    timeout,
    prepareWait,
    durationTolerance = 250,
    updateData,
    updateRefusal,
    customPayloads = {},
    updateDurations = [],
    playDurations = [],
    profiles = conformanceProfiles,
  }: ConformanceOptions = {}
): void {
  for (const profile of profiles) {
    if (!conformanceProfiles.includes(profile)) {
      throw new Error(
        `ografConformance: unknown profile "${profile}"; the profiles are ${conformanceProfiles.join(', ')}`
      );
    }
  }
  if (profiles.length === 0) {
    throw new Error(
      `ografConformance: profiles is empty, so "${id}" would have no checks`
    );
  }
  /**
   * Declares a test of one profile, tagged with it, when that profile is
   * selected.
   */
  const declare =
    (profile: ConformanceProfile) =>
    (
      title: string,
      body: (fixtures: { page: Page }) => Promise<void> | void
    ) => {
      if (profiles.includes(profile)) {
        test(title, { tag: `@${profile}` }, body);
      }
    };
  const spec = declare('spec');
  const devtool = declare('devtool');
  const library = declare('library');
  const manifest = readManifest(id, outDir);
  const { stepCount = 1 } = manifest;
  /**
   * Within the tolerance of `expected`; for 0, at once (under 100 ms, as
   * skipAnimation), since a tolerance would pass a short animation.
   */
  const near = (expected: number) => (ms: number) =>
    expected === 0 ? ms < 100 : Math.abs(ms - expected) < durationTolerance;
  // Before any test is declared, so a mistake throws where it is written.
  const declaredUpdate = manifest.actionDurations?.find(
    (d) => d.type === 'updateAction'
  )?.duration;
  // Live's refusal is the truth for a graphic with real time; without
  // updateData no update is scheduled to refuse.
  if (updateRefusal !== undefined) {
    if (manifest.supportsRealTime) {
      throw new Error(
        `ografConformance: "${id}" supports real time, so a seek may answer the refusal live gives updateData, not updateRefusal`
      );
    }
    if (updateData === undefined) {
      throw new Error(
        `ografConformance: "${id}" gives updateRefusal without updateData, so no update is scheduled to refuse`
      );
    }
    const code = updateRefusal.statusCode;
    if (typeof code !== 'number' || code === 200 || code === 500) {
      throw new Error(
        `ografConformance: "${id}": updateRefusal's statusCode ${JSON.stringify(code)} is not a refusal, a status other than 200 and 500`
      );
    }
  }
  // The updates are timed on air, which a graphic without real time does
  // not have, so they would never run.
  if (updateDurations.length > 0 && !manifest.supportsRealTime) {
    throw new Error(
      `ografConformance: "${id}" does not support real time, so its updateDurations would never be measured`
    );
  }
  for (const { data, duration } of updateDurations) {
    if (
      declaredUpdate !== undefined &&
      declaredUpdate >= 0 &&
      duration !== declaredUpdate
    ) {
      throw new Error(
        `ografConformance: "${id}" declares updateAction ${declaredUpdate} ms, but updateDurations gives ${duration} ms for ${JSON.stringify(data)}`
      );
    }
  }
  // The takes, likewise: the play to the first step (none with stepCount
  // 0), declared as playDurations() reads the manifest.
  const firstStep = stepCount === 0 ? undefined : 0;
  /** In a title or message, for a graphic with more than one step. */
  const toStep = (step: number | undefined) =>
    stepCount === 0 || stepCount === 1 ? '' : ` to step ${step}`;
  const declaredTake = declaredPlays(manifest).find(
    (p) => p.step === firstStep
  )?.duration;
  if (playDurations.length > 0 && !manifest.supportsRealTime) {
    throw new Error(
      `ografConformance: "${id}" does not support real time, so its playDurations would never be measured`
    );
  }
  for (const { data, duration } of playDurations) {
    if (declaredTake !== undefined && duration !== declaredTake) {
      throw new Error(
        `ografConformance: "${id}" declares playAction${toStep(firstStep)} ${declaredTake} ms, but playDurations gives ${duration} ms for ${JSON.stringify(data)}`
      );
    }
  }
  /**
   * A custom action's payload: the one given, or its schema's defaults. Not
   * `null` for an action with a schema: that a missing payload gets the
   * defaults is this library's rule, not the spec's.
   */
  const payloadOf = (id: string): unknown => {
    if (Object.hasOwn(customPayloads, id)) return customPayloads[id];
    const schema = manifest.customActions?.find((a) => a.id === id)?.schema;
    return schema ? createDefault(schema as JsonSchema) : null;
  };
  const open = (page: Page, options: Parameters<typeof mount>[2] = {}) =>
    mount(page, id, { outDir, data, ...options });
  /** The types in a result, whatever its status: see payloadProblems(). */
  const expectTypes = (result: unknown, what: string) =>
    expect(payloadProblems(result, { stepCount }), `${what} types`).toEqual([]);
  /**
   * A play's result: a success, with `currentStep` at `step`. The spec's
   * general rule lets every action resolve `undefined`; its `playAction()`
   * section says it "MUST resolve to a ReturnPayload object with an
   * additional currentStep field", and the types agree, so this suite
   * takes the specific rule. With `keys` (read in the page, where an
   * undefined value is not dropped), the key must be there too.
   */
  const expectPlay = (
    result: unknown,
    step: number | undefined,
    keys?: string[]
  ) => {
    expectTypes(result, 'playAction');
    expect(succeeded(result), JSON.stringify(result)).toBe(true);
    expect(typeof result, 'playAction resolves to an object').toBe('object');
    expect((result as { currentStep?: number }).currentStep).toBe(step);
    if (keys) expect(keys, 'playAction result keys').toContain('currentStep');
  };
  const expectFirstPlay = (result: unknown, keys?: string[]) =>
    expectPlay(result, stepCount === 0 ? undefined : 0, keys);
  /**
   * `setActionsSchedule()`'s result: the spec's empty payload, `undefined`
   * or an object with vendor keys only.
   */
  const expectEmpty = (result: unknown) =>
    expect(
      result === undefined ||
        (typeof result === 'object' &&
          result !== null &&
          Object.keys(result).every((key) => key.startsWith('v_'))),
      `setActionsSchedule ${JSON.stringify(result)}`
    ).toBe(true);
  const expectOk = (result: unknown, what = '') => {
    expectTypes(result, what);
    expect(succeeded(result), `${what} ${JSON.stringify(result)}`).toBe(true);
  };
  /** `dispose()` resolves a ReturnPayload, never `undefined`. */
  const expectDisposed = (result: unknown) => {
    expect(typeof result, 'dispose resolves to a payload').toBe('object');
    expectOk(result, 'dispose');
  };

  // Named with the spec revision its expectations follow.
  test.describe(`${id}: conformance to ${OGRAF_SPEC_NAME}`, () => {
    if (timeout !== undefined) test.describe.configure({ timeout });
    // As built, or as edited by hand since: the build validates its own.
    spec(
      'the manifest in the folder is valid against the official schema',
      () => {
        expect(validateManifest(manifest)).toEqual([]);
      }
    );

    if (manifest.supportsRealTime) {
      // The spec says nothing of where a renderer mounts the element: shadow
      // mode none is a plain page, open and closed are DevTool's layers.
      for (const shadowMode of ['none', 'open', 'closed'] as const) {
        const check = shadowMode === 'none' ? spec : devtool;
        check(
          `loads, plays and stops with shadow mode ${shadowMode}`,
          async ({ page }) => {
            const errors: string[] = [];
            page.on('pageerror', (e: Error) => errors.push(e.message));
            const g = await open(page, { shadowMode });
            expectOk(g.loadResult, 'load');
            expectFirstPlay(await g.play());
            expectOk(await g.stop(), 'stop');
            expectDisposed(await g.dispose());
            expect(errors).toEqual([]);
          }
        );
      }

      devtool(
        'leaves defining its element to the renderer (DevTool)',
        async ({ page }) => {
          // DevTool defines the class under a tag of its own; the spec only
          // asks for a default export.
          const g = await open(page);
          expect(g.selfDefined).toEqual([]);
        }
      );

      devtool(
        'has an open shadow root, so renderers do not wrap it (DevTool)',
        async ({ page }) => {
          const g = await open(page);
          // Read on the element, so any graphic passes, not only this
          // library's (whose stage is .ograf-stage).
          expect(await g.host((el) => el.shadowRoot?.mode)).toBe('open');
        }
      );

      spec(
        'playAction without goto or delta, and past the last step',
        async ({ page }) => {
          const g = await open(page);
          const first = await g.keys('playAction', { skipAnimation: true });
          expectFirstPlay(first.result, first.keys);
          if (stepCount > 0) {
            // At the end there is no step: currentStep is undefined, and there.
            const end = await g.keys('playAction', { goto: stepCount });
            expectPlay(end.result, undefined, end.keys);
          }
        }
      );

      spec('skipAnimation resolves at once', async ({ page }) => {
        // Measured again on a fresh mount after a miss during a stall, see
        // measure().
        const atOnce = (ms: number) => ms < 100;
        const play = await measure(async () => {
          const g = await open(page);
          const timed = await g.timed('playAction', { skipAnimation: true });
          expectOk(timed.result, 'play');
          return timed;
        }, atOnce);
        expect(play.passed, describeTimings(play.timings)).toBe(true);
        const stop = await measure(async () => {
          const g = await open(page);
          await g.play({ skipAnimation: true });
          const timed = await g.timed('stopAction', { skipAnimation: true });
          expectOk(timed.result, 'stop');
          return timed;
        }, atOnce);
        expect(stop.passed, describeTimings(stop.timings)).toBe(true);
      });

      spec(
        'action payloads have only the keys the spec allows',
        async ({ page }) => {
          // statusCode, statusMessage, result, currentStep from a play only,
          // and vendor keys; a result survives JSON, as a renderer passes it
          // on.
          const g = await open(page);
          const calls: [string, unknown][] = [
            ['playAction', { skipAnimation: true }],
            ['updateAction', { data: updateData ?? {}, skipAnimation: true }],
            ...(manifest.customActions ?? []).map((a): [string, unknown] => [
              'customAction',
              { id: a.id, payload: payloadOf(a.id), skipAnimation: true },
            ]),
            ['stopAction', { skipAnimation: true }],
          ];
          for (const [method, params] of calls) {
            const allowed = ['statusCode', 'statusMessage', 'result'];
            if (method === 'playAction') allowed.push('currentStep');
            const { result, keys } = await g.keys(method, params);
            expectTypes(result, method);
            if (result === undefined) continue;
            expect(
              keys.filter((k) => !allowed.includes(k) && !k.startsWith('v_')),
              method
            ).toEqual([]);
            const value = (result as { result?: unknown }).result;
            if (value !== undefined) {
              expect(
                JSON.parse(JSON.stringify(value)),
                `${method} result`
              ).toEqual(value);
            }
          }
        }
      );

      spec(
        'overlapping calls all resolve and end where they would one by one',
        async ({ page }) => {
          // A frame first: frame() waits for each media target's verdict,
          // its first seek once its data is there, so each clip is ready to
          // play at the take, as on a graphic loaded well before it (issue
          // 1, item 225).
          const reference = await open(page);
          await reference.frame();
          // Then, in one call into the page, so no round trip times it: the
          // play; frames until each clip a media target drives plays, at
          // most 10; the stop; and the frame, read as the stop answers. A
          // stop that leaves a clip playing shows then, also on a graphic
          // whose next frame pauses the clip again (a rest animation that
          // binds it), which a frame read a round trip later can miss.
          const expected = await page.evaluate(
            async ([i, body]) => {
              const graphic = (
                window as unknown as {
                  __graphics: Record<string, (p: unknown) => unknown>[];
                }
              ).__graphics[i]!;
              await graphic.playAction!({ skipAnimation: true });
              const root = (graphic as unknown as HTMLElement).shadowRoot;
              const verdict = Symbol.for('tempo.drawVerdict');
              const clips = [
                ...(root?.querySelectorAll('video, audio') ?? []),
              ].filter(
                (el) =>
                  typeof (el as unknown as Record<symbol, unknown>)[verdict] ===
                  'function'
              ) as HTMLMediaElement[];
              for (let n = 0; n < 10 && clips.some((c) => c.paused); n++) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
              }
              await graphic.stopAction!({ skipAnimation: true });
              return new Function('g', `return (${body})(g)`)(graphic) as
                string | Promise<string>;
            },
            [reference.index, frameOf.toString()] as const
          );

          const g = await open(page);
          await g.frame();
          const results = await g.together([
            ['playAction'],
            ['updateAction', { data: {} }],
            ['stopAction'],
            ['playAction'],
            ['stopAction'],
          ]);
          for (const result of results) expectOk(result, 'overlapping call');
          expect(await g.frame()).toBe(expected);
        }
      );

      // Disposing while load() runs, a renderer the spec does not describe,
      // and the checks after it are this library's.
      library('dispose() during load() wins', async ({ page }) => {
        const result = await disposeDuringLoad(page, id, outDir);
        expectDisposed(result.disposeResult);
        expectTypes(result.playResult, 'play after dispose');
        // Disposed: a play does nothing. (The status is this library's.)
        expect(
          succeeded(result.playResult) && result.playResult !== undefined
        ).toBe(false);
        expect(
          result.stageChildren,
          'the stage (.ograf-stage) is emptied (this library)'
        ).toBe(0);
      });

      library(
        'dispose() while load() waits for fonts and images wins',
        async ({ page }) => {
          const result = await disposeDuringLoad(page, id, outDir, 500);
          expectDisposed(result.disposeResult);
          expectTypes(result.playResult, 'play after dispose');
          // Disposed: a play does nothing. (The status is this library's.)
          expect(
            succeeded(result.playResult) && result.playResult !== undefined
          ).toBe(false);
          expect(
            result.stageChildren,
            'the stage (.ograf-stage) is emptied (this library)'
          ).toBe(0);
        }
      );

      library(
        'an unknown custom action is refused (this library)',
        async ({ page }) => {
          // The spec puts the MUST on the caller; refusing with a 4xx is this
          // library's answer.
          const g = await open(page);
          const result = (await g.custom('no-such-action')) as
            { statusCode?: number } | undefined;
          expectTypes(result, 'refused customAction');
          expect(result?.statusCode).toBeGreaterThanOrEqual(400);
          expect(result?.statusCode).toBeLessThan(500);
        }
      );

      // The declared durations measured: the spec has actionDurations
      // predict how long an action takes, and measuring them, within a
      // tolerance, is this library's.
      const durations = manifest.actionDurations ?? [];
      // Each play with a declared duration, by target step (see
      // playDurations()): to step n from step n - 1, reached with
      // skipAnimation. The step is in the title when there is more than one.
      for (const { step, duration: declared } of declaredPlays(manifest)) {
        const to = toStep(step);
        library(
          `playAction${to} takes the declared ${declared} ms`,
          async ({ page }) => {
            const { passed, timings } = await measure(async () => {
              const g = await open(page);
              if (step) {
                expectPlay(
                  await g.play({ goto: step - 1, skipAnimation: true }),
                  step - 1
                );
              }
              const timed = await g.timed('playAction');
              expectPlay(timed.result, step);
              return timed;
            }, near(declared));
            expect(
              passed,
              `declared ${declared} ms, ±${durationTolerance}: ${describeTimings(timings)}`
            ).toBe(true);
          }
        );
      }

      for (const type of ['stopAction', 'updateAction'] as const) {
        const declared = durations.find((d) => d.type === type)?.duration;
        if (declared === undefined || declared < 0) continue;
        // Timed with updateData, unless updateDurations gives data of its
        // own, whose entries agree with the declared duration and are timed
        // below: for a graphic that refuses updateData on air.
        if (
          type === 'updateAction' &&
          (updateData === undefined || updateDurations.length > 0)
        ) {
          continue;
        }
        library(
          `${type} takes the declared ${declared} ms`,
          async ({ page }) => {
            const params = type === 'updateAction' ? { data: updateData } : {};
            const { passed, timings } = await measure(async () => {
              const g = await open(page);
              await g.play({ skipAnimation: true });
              const timed = await g.timed(type, params);
              expectTypes(timed.result, type);
              expect(
                succeeded(timed.result),
                type === 'updateAction'
                  ? `updateAction with updateData answered ${JSON.stringify(timed.result)}; to time the declared ${declared} ms with data the graphic takes on air, give it in updateDurations`
                  : `${type} ${JSON.stringify(timed.result)}`
              ).toBe(true);
              return timed;
            }, near(declared));
            expect(
              passed,
              `declared ${declared} ms, ±${durationTolerance}: ${describeTimings(timings)}`
            ).toBe(true);
          }
        );
      }

      // Takes with the durations the test gives, for one declared -1, each
      // with its data loaded. Titled as the updates below.
      const playTitles = entryTitles(
        playDurations.map(
          ({ data, duration }) =>
            `playAction with ${JSON.stringify(data)} takes ${duration} ms`
        )
      );
      for (const [i, { data, duration }] of playDurations.entries()) {
        library(playTitles[i]!, async ({ page }) => {
          const { passed, timings } = await measure(async () => {
            const g = await open(page, { data });
            const timed = await g.timed('playAction');
            expectPlay(timed.result, firstStep);
            return timed;
          }, near(duration));
          expect(
            passed,
            `expected ${duration} ms, ±${durationTolerance}: ${describeTimings(timings)}`
          ).toBe(true);
        });
      }

      // Updates with the durations the test gives, for one declared -1.
      const updateTitles = entryTitles(
        updateDurations.map(
          ({ data, duration }) =>
            `updateAction with ${JSON.stringify(data)} takes ${duration} ms`
        )
      );
      for (const [i, { data, duration }] of updateDurations.entries()) {
        library(updateTitles[i]!, async ({ page }) => {
          const { passed, timings } = await measure(async () => {
            const g = await open(page);
            await g.play({ skipAnimation: true });
            const timed = await g.timed('updateAction', { data });
            expectOk(timed.result, 'update');
            return timed;
          }, near(duration));
          expect(
            passed,
            `expected ${duration} ms, ±${durationTolerance}: ${describeTimings(timings)}`
          ).toBe(true);
        });
      }

      // Each custom action with a declared duration, from on air.
      for (const entry of durations) {
        if (!('customActionId' in entry) || entry.duration < 0) continue;
        const { customActionId: actionId, duration: declared } = entry;
        library(
          `customAction ${actionId} takes the declared ${declared} ms`,
          async ({ page }) => {
            const { passed, timings } = await measure(async () => {
              const g = await open(page);
              await g.play({ skipAnimation: true });
              const timed = await g.timed('customAction', {
                id: actionId,
                payload: payloadOf(actionId),
              });
              expectOk(timed.result, `customAction ${actionId}`);
              return timed;
            }, near(declared));
            expect(
              passed,
              `declared ${declared} ms, ±${durationTolerance}: ${describeTimings(timings)}`
            ).toBe(true);
          }
        );
      }
    }

    if (manifest.supportsNonRealTime) {
      const action = (type: string, params = {}) => ({ type, params });
      const play = action('playAction');
      const skip = { skipAnimation: true };
      // A take, actions during other actions' animations, a second take
      // after a takeout, and skipped animations.
      const schedule =
        stepCount === 0
          ? [
              { timestamp: 200, action: play },
              { timestamp: 300, action: play },
              { timestamp: 30_000, action: play },
              { timestamp: 40_000, action: action('playAction', skip) },
            ]
          : [
              { timestamp: 200, action: play },
              { timestamp: 2000, action: action('stopAction') },
              { timestamp: 2100, action: play },
              { timestamp: 5000, action: action('stopAction', skip) },
              { timestamp: 6000, action: action('playAction', skip) },
              { timestamp: 8000, action: action('stopAction') },
            ];
      // An update on air, which animates as in real time.
      const updateAt = 1000;
      if (updateData !== undefined) {
        schedule.push({
          timestamp: updateAt,
          action: action('updateAction', { data: updateData }),
        });
      }
      /** The schedule's actions before the update, in time order. */
      const beforeUpdate = schedule
        .filter((entry) => entry.timestamp < updateAt)
        .sort((a, b) => a.timestamp - b.timestamp);
      /**
       * Live's answer to the scheduled update, on a manual clock: the
       * actions before it begun at their times, as in the schedule, and the
       * update at its own, so it meets the state at exactly that time. Only
       * for a graphic that runs on the clock the renderer gives (tempo's):
       * undefined when the graphic scheduled nothing on it (`frame`,
       * `timeout`, `afterFrame`) by the update's time. Reading `now` alone
       * doesn't count: an animator with its own clock may read it.
       */
      const updateOnClock = async (
        page: Page
      ): Promise<{ answer: unknown } | undefined> => {
        const live = await open(page, { clock: 'manual' });
        type Clocks = Record<number, Record<string, unknown>>;
        // The clock's scheduling methods, each marking the clock touched
        // when called.
        await page.evaluate((i) => {
          const clock = (window as unknown as { __clocks: Clocks }).__clocks[
            i
          ]!;
          for (const key of ['frame', 'timeout', 'afterFrame']) {
            const method = clock[key] as (...args: unknown[]) => unknown;
            clock[key] = (...args: unknown[]) => {
              clock.touched = true;
              return method(...args);
            };
          }
        }, live.index);
        // Leave time for the other actions and for reporting a stuck prepare.
        // Playwright's effective timeout includes this suite's override.
        const budget = test.info().timeout;
        const wait =
          prepareWait ??
          (budget ? Math.min(30_000, Math.floor(budget / 2)) : 30_000);
        const begin = (at: number, type: string, params: unknown) =>
          beginAndWait(page, live, 'ografConformance', at, type, params, wait);
        for (const { timestamp, action } of beforeUpdate) {
          await live.advance(timestamp, { holdFrame: true });
          await begin(timestamp, action.type, action.params);
        }
        await live.advance(updateAt, { holdFrame: true });
        const touched = await page.evaluate(
          (i) =>
            (window as unknown as { __clocks: Clocks }).__clocks[i]!.touched ===
            true,
          live.index
        );
        if (!touched) return undefined;
        await begin(updateAt, 'updateAction', { data: updateData });
        // The update answers once the clock has moved past its animations;
        // the calls before it may still be running.
        const update = beforeUpdate.length;
        const until = updateAt + 60_000;
        for (let to = updateAt; (await live.pending(20)).includes(update);) {
          if (to >= until) {
            throw new Error(
              `ografConformance: "${id}": live's update at ${updateAt} ms had not answered at ${until} ms on the clock`
            );
          }
          to += 500;
          await live.advance(to);
        }
        return { answer: await begunAnswer(page, live.index, update) };
      };
      /**
       * Live's answer to the scheduled update in real time: the actions
       * before it called at their times after the load, and the update at
       * its own, so the state it meets is as close to the schedule's as
       * real time allows.
       */
      const updateInRealTime = async (page: Page): Promise<unknown> => {
        const live = await open(page);
        const start = Date.now();
        const waitFor = (at: number) =>
          page.waitForTimeout(Math.max(0, at - (Date.now() - start)));
        for (const { timestamp, action } of beforeUpdate) {
          await waitFor(timestamp);
          await live.begin(action.type, action.params);
        }
        await waitFor(updateAt);
        await live.begin('updateAction', { data: updateData });
        return begunAnswer(page, live.index, beforeUpdate.length);
      };
      /**
       * How live answered the scheduled update: its refusal, if it refused
       * (a status other than 200 and 500, issue 1, item 82), which a seek
       * at or after the update's time may answer, whole; and whether it was
       * asked on a manual clock (a graphic that runs on it) or in real
       * time. A graphic without real time has no live answer: the refusal
       * `updateRefusal` declares, or none.
       */
      const updateAnswer = async (
        page: Page
      ): Promise<LiveUpdate | undefined> => {
        if (updateData === undefined) return undefined;
        if (!manifest.supportsRealTime) {
          if (updateRefusal === undefined) return undefined;
          const { statusCode, statusMessage, result } = updateRefusal;
          return {
            answer: updateRefusal,
            refusal: { at: updateAt, statusCode, statusMessage, result },
            how: 'declared',
          };
        }
        const onClock = await updateOnClock(page);
        const answer = onClock ? onClock.answer : await updateInRealTime(page);
        return {
          answer,
          refusal: liveRefusal([[updateAt]], [answer]),
          how: onClock ? 'on the clock' : 'in real time',
        };
      };
      /**
       * For a failed seek's message: the refusal the seek may answer, as
       * live gave it or `updateRefusal` declares it; else, for a seek from
       * the update's time on, what live answered, or that a graphic without
       * real time has none and no refusal is declared.
       */
      const seekNote = (timestamp: number, live: LiveUpdate | undefined) => {
        if (live?.how === 'declared') {
          return `; updateRefusal declares the update at ${updateAt} ms refused with ${JSON.stringify(live.answer)}`;
        }
        if (live?.refusal) {
          const { refusal, how } = live;
          return `; live refused the update at ${refusal.at} ms (${how}) with ${JSON.stringify(refusal)}`;
        }
        if (updateData === undefined || timestamp < updateAt) return '';
        if (!live) {
          return `; "${id}" has no real time, so no live answer to the update at ${updateAt} ms, and updateRefusal declares no refusal`;
        }
        return succeeded(live.answer)
          ? `; live accepted the update at ${updateAt} ms (${live.how}), so no refusal is taken from then on`
          : `; live answered the update at ${updateAt} ms (${live.how}) with ${JSON.stringify(live.answer)}, which is not a refusal a seek may answer`;
      };
      /**
       * A seek's answer: a success, or at or after the update live refused
       * (or `updateRefusal` declares refused), that refusal.
       */
      const expectSeek = (
        result: unknown,
        timestamp: number,
        live: LiveUpdate | undefined
      ) => {
        expectTypes(result, 'goToTime');
        expect(
          succeeded(result) || isRefusal(result, timestamp, live?.refusal),
          `goToTime(${timestamp}) ${JSON.stringify(result)}${seekNote(timestamp, live)}`
        ).toBe(true);
      };

      spec('non-real-time frames depend only on the time', async ({ page }) => {
        const live = await updateAnswer(page);
        const g = await open(page, { renderType: 'non-realtime' });
        expectOk(g.loadResult, 'load');
        expectEmpty(await g.schedule(schedule));
        const frame = async (timestamp: number) => {
          expectSeek(await g.goToTime(timestamp), timestamp, live);
          return g.frame();
        };
        const times =
          stepCount === 0
            ? [
                0, 250, 400, 1500, 25_000, 30_300, 35_000, 40_000, 40_010,
                60_000,
              ]
            : [
                0, 300, 1500, 2050, 2300, 2700, 4000, 5010, 5500, 6010, 8100,
                20_000,
              ];
        const forward: string[] = [];
        for (const t of times) forward.push(await frame(t));
        // On screen after the take (1500 ms), not at 0, for a graphic with
        // steps, which nothing takes out by itself. A stepCount 0 graphic's
        // take and hold may be over between any two sampled times.
        if (stepCount !== 0) {
          expect(forward[times.indexOf(1500)]).not.toBe(forward[0]);
        }
        for (const [i, t] of [...times.entries()].reverse()) {
          expect(await frame(t), `frame at ${t} ms sought backwards`).toBe(
            forward[i]
          );
        }
        const shuffled = [...times.keys()].sort(
          (a, b) => ((a * 7919) % 13) - ((b * 7919) % 13)
        );
        for (const i of shuffled) {
          expect(
            await frame(times[i]!),
            `frame at ${times[i]} ms shuffled`
          ).toBe(forward[i]);
        }
      });

      devtool(
        'a new schedule redraws the frame at the time last sought (DevTool)',
        async ({ page }) => {
          // DevTool does not seek to the time it last sought again, so the
          // frame must change with the schedule. The spec only asks
          // goToTime() to render.
          const live = await updateAnswer(page);
          const g = await open(page, { renderType: 'non-realtime' });
          expectOk(g.loadResult, 'load');
          expectEmpty(await g.schedule(schedule));
          expectSeek(await g.goToTime(0), 0, live);
          const before = await g.frame();
          expectSeek(await g.goToTime(1500), 1500, live);
          expectEmpty(await g.schedule([]));
          expect(await g.frame()).toBe(before);
        }
      );

      library(
        'actions are refused while rendering non-real-time (this library)',
        async ({ page }) => {
          const g = await open(page, { renderType: 'non-realtime' });
          const refused = await g.play();
          expectTypes(refused, 'refused playAction');
          expect(refused).toMatchObject({ statusCode: 409 });
        }
      );
    }
  });
}
