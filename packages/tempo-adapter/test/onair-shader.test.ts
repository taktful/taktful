// On-air checkpoints with a shader (§7, "Memory"): the shader is not a node,
// and the marks judge it by its canvas, or as gone once disposed (issue 1,
// item 223), so a graphic that animates a shader keeps its rewinds. Each
// frame is compared with the build from the load (checkpoints off): the
// page, and the uniforms the canvas drew last.
import type { GraphicController } from '@taktful/core';
import { defineGraphic, gdd } from '@taktful/schema';
import {
  drawEachWrite,
  drawFailure,
  drawTarget,
  fromTo,
  loop,
  par,
  set,
} from '@taktful/tempo';
import { createGlslShader, type Shader } from '@taktful/tempo/shader';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createTempoGraphic } from '../src/tempo.ts';
import {
  fakeCanvas,
  type FakeCanvas,
} from '../../tempo/test/support/fake-gl.ts';
import { buildSteps, resetCounts } from './support/onair.ts';
import { at, counts, exportOf, log, type O } from './support/probes.ts';

vi.setConfig({ testTimeout: 120_000 });

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
const graphics: GraphicController<never, unknown>[] = [];
afterEach(async () => {
  for (const g of graphics.splice(0)) await g.dispose().catch(() => {});
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

/** The canvas of the shader made last. */
let shown: FakeCanvas | undefined;

/** A shader on a fake WebGL2 canvas in `box`, its glow at 0. */
function shaderIn(box: Element): Shader<{ glow: number }> {
  const fake = fakeCanvas();
  shown = fake;
  box.append(fake.canvas);
  return createGlslShader({
    canvas: fake.canvas,
    width: 4,
    height: 4,
    fragment: 'uniform float glow; void main() { fragColor = vec4(glow); }',
    uniforms: { glow: 0 },
    onError: () => {},
  });
}

/**
 * A glow in the box pulsed by the whileOnAir() loop; `remake`: each render
 * disposes the shader and makes a new one on a new canvas in the old one's
 * place (an update in place leaves the old shader bound in the period,
 * disposed), else one shader made with the graphic.
 */
const glow =
  (remake: boolean): O['hooks'] =>
  (box) => {
    let shader: Shader<{ glow: number }> = shaderIn(box);
    return {
      render() {
        if (!remake) return;
        const old = shader;
        shader = shaderIn(box);
        old.canvas.replaceWith(shader.canvas);
        old.dispose();
      },
      whileOnAir: () =>
        loop(
          fromTo(
            shader,
            { glow: 0 },
            { glow: 1, duration: 1000, ease: 'linear' }
          )
        ),
    };
  };

const pulse = (shader: Shader<{ glow: number }>) =>
  fromTo(shader, { glow: 0 }, { glow: 1, duration: 1000, ease: 'linear' });

/**
 * One shader, made with the graphic, animated by a loop every update keeps;
 * the render for 'C' disposes it and makes a new one, which no loop
 * animates. A history from after 'C' rewound to an update before it holds
 * the old shader disposed, where the history that took the mark had it
 * live. The loop also holds an attribute on the box, which stays in the
 * page, so the kept-loop check doesn't report it.
 */
const keptOverDisposed: O['hooks'] = (box) => {
  let shader = shaderIn(box);
  return {
    render(data) {
      if (data.text !== 'C') return;
      const old = shader;
      shader = shaderIn(box);
      old.canvas.replaceWith(shader.canvas);
      old.dispose();
    },
    whileOnAir: () =>
      loop(par(pulse(shader), set(box, { 'attr:data-loop': 'on' }))),
    update: () => ({ whileOnAir: 'keep' as const }),
  };
};

/**
 * One shader, made with the graphic, animated by a loop every update keeps;
 * the render for 'C' moves its canvas into another parent in the box. A
 * history from after 'C' rewound to an update before it has the canvas
 * where the history that took the mark did not: the shader's place is its
 * canvas's, so the rewind must miss.
 */
const keptOverMoved: O['hooks'] = (box) => {
  const shader = shaderIn(box);
  const holder = document.createElement('div');
  box.append(holder);
  return {
    render(data) {
      if (data.text === 'C') holder.append(shader.canvas);
    },
    whileOnAir: () => loop(pulse(shader)),
    update: () => ({ whileOnAir: 'keep' as const }),
  };
};

const schedule = [at(0, 'playAction')];
for (let i = 0; i < 6; i++) {
  schedule.push(
    at(1000 + i * 1000, 'updateAction', { data: { text: 'ABCD'[i % 4]! } })
  );
}
/** Back across the updates in place, then forward again. */
const seeks = [6500, 5900, 4450, 3700, 2350, 1500, 6200, 3300];

/** Each seek's page and the uniforms its canvas drew last. */
async function frames(hooks: O['hooks'], mode: 'watch' | 'load' | 'check') {
  resetCounts();
  const seek = await exportOf({ loop: true, hooks }, schedule, mode);
  const out: [string, string][] = [];
  for (const t of seeks) {
    out.push([await seek(t), JSON.stringify(shown?.gl.current ?? null)]);
  }
  return { out, counts: { ...counts() }, plan: seek.plan() };
}

describe('a shader and the on-air checkpoints (item 223)', () => {
  for (const remake of [true, false]) {
    test(`${remake ? 'a shader each render makes again' : 'one shader made with the graphic'}: the updates in place keep their marks, the seeks back rewind, and every frame is the build from the load's`, async () => {
      const load = await frames(glow(remake), 'load');
      const watch = await frames(glow(remake), 'watch');
      log(
        `shader ${remake ? 'remade' : 'kept'}: rewinds ${watch.counts.rewind ?? 0}, steps ${buildSteps(watch.counts)}; checkpoints off: steps ${buildSteps(load.counts)}`
      );
      expect(watch.out).toEqual(load.out);
      expect(watch.plan.candidates).toHaveLength(6);
      expect(watch.counts.rewind).toBeGreaterThanOrEqual(5);
      expect(watch.counts.miss).toBe(0);
      expect(buildSteps(watch.counts)).toBeLessThan(buildSteps(load.counts));
      // The test mode compares the walk's marks and places with the builds'.
      const check = await frames(glow(remake), 'check');
      expect(check.out).toEqual(load.out);
    });
  }

  test('a loop kept over a shader a later render disposes: a rewind from after the disposal to a mark before it misses, and every frame is the build from the load’s', async () => {
    const load = await frames(keptOverDisposed, 'load');
    const watch = await frames(keptOverDisposed, 'watch');
    expect(watch.out).toEqual(load.out);
    expect(watch.counts.miss).toBeGreaterThanOrEqual(1);
  });

  test('a loop kept over a render that moves the canvas: the shader stands where its canvas does, so a rewind across the move misses, and every frame is the build from the load’s', async () => {
    const load = await frames(keptOverMoved, 'load');
    const watch = await frames(keptOverMoved, 'watch');
    expect(watch.out).toEqual(load.out);
    expect(watch.counts.miss).toBeGreaterThanOrEqual(1);
    expect(watch.counts.rewind).toBeGreaterThanOrEqual(1);
  });
});

/**
 * An object of a shader's shape that isn't one: drawn after every write,
 * with a `canvas` in the box and a `drawFailure` of its own, but no brand.
 * It is a target that is not a node, so no mark is taken over it, as for
 * any other.
 */
const lookalike: O['hooks'] = (box) => {
  const canvas = document.createElement('canvas');
  box.append(canvas);
  shown = undefined;
  const target = {
    glow: 0,
    canvas,
    [drawEachWrite]: true as const,
    get [drawFailure]() {
      return undefined;
    },
    [drawTarget]() {
      canvas.dataset.glow = String(Math.round(target.glow * 100));
    },
  };
  return {
    whileOnAir: () =>
      loop(
        fromTo(target, { glow: 0 }, { glow: 1, duration: 1000, ease: 'linear' })
      ),
  };
};

describe('a shader is known by its brand (item 223)', () => {
  test('an object of a shader’s shape without its brand is a target that is not a node: no mark, and every frame is the build from the load’s', async () => {
    const load = await frames(lookalike, 'load');
    const watch = await frames(lookalike, 'watch');
    expect(watch.out).toEqual(load.out);
    expect(watch.counts.rewind ?? 0).toBe(0);
  });
});

describe('a loop kept over a shader not shown (item 223, as item 224 for a media target)', () => {
  const texted = defineGraphic({
    id: 'shader-kept',
    name: 'Shader kept',
    schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    supportsNonRealTime: true,
  });

  /**
   * A glow pulsed by a whileOnAir() loop every update keeps; the render for
   * 'B' disposes the shader, or takes its canvas out of the page.
   */
  async function keptOver(what: 'disposed' | 'out of the page') {
    const host = document.createElement('div');
    document.body.append(host);
    const graphic = createTempoGraphic(host, texted, {
      url: 'https://renderer.example/shader-kept.mjs',
      setup(g) {
        const shader = shaderIn(g.stage);
        return {
          render(data: { text: string }) {
            // A render for 'A' puts the canvas back: the plan's walk may
            // have performed the one for 'B' before a seek back.
            if (data.text !== 'B') g.stage.append(shader.canvas);
            else if (what === 'disposed') shader.dispose();
            else shader.canvas.remove();
          },
          whileOnAir: () =>
            loop(
              fromTo(
                shader,
                { glow: 0 },
                { glow: 1, duration: 1000, ease: 'linear' }
              )
            ),
          update: () => ({ whileOnAir: 'keep' as const }),
          teardown: () => shader.dispose(),
        } as never;
      },
    });
    graphics.push(graphic as never);
    await graphic.load({
      renderType: 'non-realtime',
      renderCharacteristics: { v_tempoKeptLoops: 'check' },
    } as never);
    await graphic.setActionsSchedule({
      schedule: [
        { timestamp: 10, action: { type: 'playAction', params: {} } },
        {
          timestamp: 610,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
      ],
    } as never);
    const answers: { statusCode: number; statusMessage?: string }[] = [];
    for (const timestamp of [300, 1000]) {
      answers.push(
        (await graphic.goToTime({ timestamp } as never)) as {
          statusCode: number;
          statusMessage?: string;
        }
      );
    }
    return answers;
  }

  const kept = (list: string) =>
    `tempo: at 1000 ms the whileOnAir() loop of "shader-kept" is animating ${list}, and none of its targets is shown: the update in place at 610 ms kept the loop (whileOnAir: 'keep'), and after its render() each shader it animates was disposed or its canvas out of the page. ` +
    "Leave whileOnAir out (or 'restart') to build the loop again over the new targets, or have render() keep them. " +
    'See https://taktful.github.io/taktful/#/tempo-graphics/stage-watch.';

  test('a loop kept over a shader a render disposes is reported', async () => {
    expect(await keptOver('disposed')).toEqual([
      { statusCode: 200 },
      {
        statusCode: 500,
        statusMessage: kept('the shader of canvas (disposed)'),
      },
    ]);
  });

  test('a loop kept over a shader whose canvas a render takes out of the page is reported', async () => {
    expect(await keptOver('out of the page')).toEqual([
      { statusCode: 200 },
      { statusCode: 500, statusMessage: kept('the shader of canvas') },
    ]);
  });
});
