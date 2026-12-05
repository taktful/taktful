import { ografConformance } from 'taktful/conformance';
import { mount, ografLiveEqualsExport } from 'taktful/testing';
import { expect, test } from '@playwright/test';
import { EFFECT } from '../src/lower-third-glsl/effect.ts';

// The shader lower third (tempo's shader target, experimental, §5.11). Its
// canvas pixels are part of every frame compared (`frame()` reads each
// canvas with toDataURL(), and throws for one with an outstanding failure).
// Its text textures need Chromium 136; Playwright's Chromium has them.

/** A 4×4 PNG, two colours, as the data's image URL. */
const IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFklEQVR4nGP4X8Hwn6Hn/38YzUC6AABDbygB+YbxggAAAABJRU5ErkJggg==';

ografConformance(test, expect, 'lower-third-glsl', {
  updateData: { name: 'Sam Carter' },
  updateDurations: [
    { data: { name: 'Sam Carter' }, duration: 850 },
    { data: { glow: 1 }, duration: 600 },
    { data: { image: IMAGE }, duration: 850 },
  ],
});

// The take, the glow eased to a new value, an image loaded by its
// prepare and faded in, the text dissolved and swapped, a new accent, a
// takeout cut short by a play, and a new name off air.
ografLiveEqualsExport(test, expect, 'lower-third-glsl', {
  actions: [
    [1010, 'playAction'],
    [2010, 'updateAction', { data: { glow: 1 } }],
    [2810, 'updateAction', { data: { image: IMAGE } }],
    [3810, 'updateAction', { data: { name: 'Sam Carter', title: 'Reporter' } }],
    [4910, 'updateAction', { data: { accent: '#ff8800' } }],
    [5510, 'stopAction'],
    [5710, 'playAction'],
    [7010, 'stopAction'],
    [7610, 'updateAction', { data: { name: 'Off air', image: '' } }],
  ],
  until: 8200,
  fromLoad: true,
  timeout: 400_000,
});

test('the canvas is the same at a device pixel ratio of 2', async ({
  page,
  browser,
}) => {
  // Non-real time at 1500 ms, so the shader's time is the same in both.
  const frameAt = async (p: typeof page) => {
    const g = await mount(p, 'lower-third-glsl', {
      renderType: 'non-realtime',
      data: { image: IMAGE },
    });
    await g.schedule([
      { timestamp: 100, action: { type: 'playAction', params: {} } },
    ]);
    await g.goToTime(1500);
    return g.host((el) => {
      const canvas = el.shadowRoot!.querySelector('canvas')!;
      return {
        url: canvas.toDataURL(),
        size: [canvas.width, canvas.height],
        dpr: devicePixelRatio,
      };
    });
  };
  const one = await frameAt(page);
  const context = await browser.newContext({
    deviceScaleFactor: 2,
    baseURL: test.info().project.use.baseURL,
  });
  const two = await frameAt(await context.newPage());
  await context.close();
  expect(one.dpr).toBe(1);
  expect(two.dpr).toBe(2);
  expect(two.size).toEqual([1400, 300]);
  expect(two.url).toBe(one.url);
});

test('an update keeps the shader clock running from the take, and a fresh take starts a new one', async ({
  page,
}) => {
  type Entry = Parameters<Awaited<ReturnType<typeof mount>>['schedule']>[0][0];
  const play = (timestamp: number): Entry => ({
    timestamp,
    action: { type: 'playAction', params: {} },
  });
  // The canvas at 6000 ms in non-real time: reveal and glow at 1 by then in
  // every schedule below, so only the shader's time tells them apart.
  const canvasAt6000 = async (data: object, schedule: Entry[]) => {
    const g = await mount(page, 'lower-third-glsl', {
      renderType: 'non-realtime',
      data,
    });
    await g.schedule(schedule);
    await g.goToTime(6000);
    return g.host((el) => el.shadowRoot!.querySelector('canvas')!.toDataURL());
  };
  // Taken at 100, the glow updated to 1 at 2000: the clock reads 5.9 s.
  const updated = await canvasAt6000({}, [
    play(100),
    {
      timestamp: 2000,
      action: { type: 'updateAction', params: { data: { glow: 1 } } },
    },
  ]);
  const taken = await canvasAt6000({ glow: 1 }, [play(100)]);
  // Taken again at 2000 after a stop: the clock reads 4 s, as a first take
  // at 2000.
  const retaken = await canvasAt6000({ glow: 1 }, [
    play(100),
    { timestamp: 1000, action: { type: 'stopAction', params: {} } },
    play(2000),
  ]);
  const late = await canvasAt6000({ glow: 1 }, [play(2000)]);
  expect(updated).toBe(taken);
  expect(retaken).toBe(late);
  // The time shows in the frame: 5.9 s is not 4 s.
  expect(late).not.toBe(taken);
});

test('a name in latin-ext (Dvořák, Łukasz) is drawn, not refused', async ({
  page,
}) => {
  const g = await mount(page, 'lower-third-glsl');
  expect(g.loadResult).toMatchObject({ statusCode: 200 });
  await g.play({ skipAnimation: true });
  const result = (await g.update({
    name: 'Łukasz Dvořák',
    title: 'Šéf',
  })) as { statusCode: number };
  expect(result.statusCode).toBe(200);
  await g.frame();
});

test('build fails, and so the load (500, not a refusal), when a face of the family does not load', async ({
  page,
}) => {
  await page.route('**/inter-latin-wght-normal*.woff2', (route) =>
    route.abort()
  );
  const g = await mount(page, 'lower-third-glsl');
  // A failure of the load, not a refusal of the data's name (400).
  expect(g.loadResult).toMatchObject({
    statusCode: 500,
    statusMessage: expect.stringMatching(/a face did not load/),
  });
});

test('the loop is seamless: mid-wipe, the shader draws the same at time 10 as at time 0, and nearly the same just before 10', async ({
  page,
}) => {
  await page.goto('/');
  // The fragment behind tempo's header (§5.11.2), drawn with raw WebGL2: the
  // samplers unbound, reveal at 0.5 so the noisy edge is on the canvas.
  const pixels = await page.evaluate(
    ({ effect, times }) => {
      const header = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 uv;
out vec4 fragColor;
uniform vec2 resolution;
`;
      const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;
      const canvas = document.createElement('canvas');
      canvas.width = 350;
      canvas.height = 75;
      const gl = canvas.getContext('webgl2')!;
      const program = gl.createProgram()!;
      for (const [type, source] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, header + effect],
      ] as const) {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, source);
        gl.compileShader(sh);
        gl.attachShader(program, sh);
      }
      gl.linkProgram(program);
      gl.useProgram(program);
      const u = (n: string) => gl.getUniformLocation(program, n);
      gl.uniform2f(u('resolution'), 350, 75);
      gl.uniform1f(u('reveal'), 0.5);
      gl.uniform1f(u('glow'), 0.6);
      gl.uniform1f(u('photo'), 1);
      gl.uniform3f(u('accent'), 1, 0.5, 0);
      return times.map((t) => {
        gl.uniform1f(u('time'), t);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const out = new Uint8Array(350 * 75 * 4);
        gl.readPixels(0, 0, 350, 75, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return Array.from(out);
      });
    },
    { effect: EFFECT, times: [0, 10, 9.999, 5] }
  );
  const differing = (a: number[], b: number[]) =>
    a.filter((v, i) => Math.abs(v - b[i]!) > 16).length;
  const [at0, at10, before10, at5] = pixels as [
    number[],
    number[],
    number[],
    number[],
  ];
  // The edge is on the canvas and moves with time.
  expect(differing(at0, at5)).toBeGreaterThan(100);
  expect(at10).toEqual(at0);
  expect(differing(before10, at0)).toBeLessThan(20);
});

test('a render whose set() draw fails is not a refusal, and frame() then throws', async ({
  page,
}) => {
  const g = await mount(page, 'lower-third-glsl');
  await g.play({ skipAnimation: true });
  // Rasterising a text fails from here on: a draw error, not a value the
  // shader refuses.
  await page.evaluate(() => {
    CanvasRenderingContext2D.prototype.fillText = () => {
      throw new Error('fillText failed on purpose');
    };
  });
  const result = (await g.update({ name: 'Sam Carter' })) as {
    statusCode: number;
  };
  expect(result.statusCode).toBe(200);
  await expect(g.frame()).rejects.toThrow(/fillText failed on purpose/);
});

test('a static shader whose context is lost makes frame() throw with no write, and the seek fail with 500', async ({
  page,
}) => {
  const g = await mount(page, 'lower-third-glsl', {
    renderType: 'non-realtime',
  });
  await g.schedule([
    { timestamp: 0, action: { type: 'updateAction', params: { data: {} } } },
  ]);
  expect(await g.goToTime(500)).toMatchObject({ statusCode: 200 });
  await g.frame();
  await g.host((el) => {
    el.shadowRoot!.querySelector('canvas')!
      .getContext('webgl2')!
      .getExtension('WEBGL_lose_context')!
      .loseContext();
  });
  await expect(g.frame()).rejects.toThrow(/lost/);
  const seek = (await g.goToTime(500)) as {
    statusCode: number;
    statusMessage: string;
  };
  expect(seek.statusCode).toBe(500);
  expect(seek.statusMessage).toMatch(/lost/);
});

test('a canvas in the stage with an outstanding failure makes frame() throw, the failure as cause', async ({
  page,
}) => {
  const g = await mount(page, 'lower-third-glsl');
  await g.frame();
  const cause = await g.host((el) => {
    const canvas = document.createElement('canvas');
    const failure = new Error('a source waiting at creation');
    Object.defineProperty(canvas, Symbol.for('tempo.drawFailure'), {
      get: () => failure,
    });
    el.shadowRoot!.querySelector('.ograf-stage')!.append(canvas);
    return failure.message;
  });
  await expect(g.frame()).rejects.toThrow(cause);
});

test('a picture, for the report', async ({ page }) => {
  const g = await mount(page, 'lower-third-glsl', {
    data: { glow: 1, image: IMAGE },
  });
  await page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });
  await g.play({ skipAnimation: true });
  await page.screenshot({ path: '/tmp/glsl-impl/on-air.png' });
  expect(await g.host((el) => !!el.shadowRoot!.querySelector('canvas'))).toBe(
    true
  );
});

test('frame costs at the example size (reported, not asserted)', async ({
  page,
}, info) => {
  test.setTimeout(300_000);
  const g = await mount(page, 'lower-third-glsl', {
    renderType: 'non-realtime',
    data: { glow: 1, image: IMAGE },
  });
  await g.schedule([
    { timestamp: 0, action: { type: 'playAction', params: {} } },
    {
      timestamp: 3000,
      action: {
        type: 'updateAction',
        params: { data: { name: 'Sam Carter', title: 'Reporter' } },
      },
    },
  ]);
  await g.goToTime(1000);
  // A forward seek of 20 ms is one write and one draw (the time loop's),
  // with the protocol's round trip; the draw alone is in tempo's
  // e2e/shader.spec.ts (the example's setup at 1400×300).
  const frame: number[] = [];
  for (let t = 1020; t <= 2500; t += 20) {
    const t0 = Date.now();
    await g.goToTime(t);
    frame.push(Date.now() - t0);
  }
  const stats = (ms: number[]) => {
    const s = [...ms].sort((a, b) => a - b);
    const at = (q: number) =>
      s[Math.min(s.length - 1, Math.floor(q * s.length))];
    return { median: at(0.5), p95: at(0.95), n: s.length };
  };
  const line = JSON.stringify({ seek20ms: stats(frame) });
  info.annotations.push({ type: 'costs', description: line });
  console.log(`lower-third-glsl costs: ${line}`);
});
