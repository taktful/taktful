import { expect, test, type Page } from '@playwright/test';

// §6.21, the shader target in Chromium, whose WebGL2 here is SwiftShader
// (software), compared by hashes of readPixels: live equals export, seek
// orders, context loss and restore, the browser's context limit, a
// caller's canvas, images and SVG, and what a frame costs. The fonts are in
// shader-fonts.spec.ts. Numbers go to the test's annotations and the console.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

async function open(page: Page): Promise<void> {
  await page.goto('/shader.html');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

const times = Array.from({ length: 70 }, (_, i) => i * 40);

test('seeks in three orders on one program equal fresh programs', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await open(page);
  const result = await page.evaluate(async (times) => {
    const lab = (window as Any).lab;
    const shuffled = times
      .map((t: number, i: number) => [t, (i * 7919) % 97] as const)
      .sort((a: readonly number[], b: readonly number[]) => a[1]! - b[1]!)
      .map(([t]: readonly number[]) => t);
    const forward = await lab.seekAll(times, 960, 540);
    const backward = await lab.seekAll([...times].reverse(), 960, 540);
    const random = await lab.seekAll(shuffled, 960, 540);
    const fresh = await lab.fresh(times, 960, 540);
    return { forward, backward, random, fresh };
  }, times);
  const distinct = new Set(Object.values(result.fresh));
  expect(distinct.size).toBeGreaterThan(30);
  for (const t of times) {
    expect(result.forward.out[t], `forward at ${t}`).toBe(result.fresh[t]);
    expect(result.backward.out[t], `backward at ${t}`).toBe(result.fresh[t]);
    expect(result.random.out[t], `shuffled at ${t}`).toBe(result.fresh[t]);
  }
  // Forward, each text is rasterised once: the first and the second name.
  expect(result.forward.rasterized.nameTex).toBe(2);
});

for (const fast of [false, true]) {
  test(`frames played live on a manual clock from a nonzero origin equal export's${fast ? ' (text masks)' : ''}`, async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await open(page);
    const { live, exported } = await page.evaluate(async (fast) => {
      const lab = (window as Any).lab;
      const live: [number, string][] = await lab.live(
        2800,
        16,
        960,
        540,
        fast,
        1_000_000
      );
      const at = live.map(([t]) => t);
      const exported = await lab.seekAll(at, 960, 540, fast);
      return { live, exported: exported.out };
    }, fast);
    expect(live.length).toBeGreaterThan(150);
    for (const [t, h] of live) expect(h, `at ${t}`).toBe(exported[t]);
  });
}

test('a context lost and restored draws the current frame; a write on a lost context throws its failure', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const r = await page.evaluate(() => (window as Any).lab.loseAndRestore());
  expect(r.lostWrite).toBe('draw:true');
  expect(r.restored).toBe(1);
  expect(r.after).toBe(r.expected);
});

test('a static shader whose context is lost, with no write after, has failure set at once, on itself and its canvas', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const { shader, tempo } = (window as Any).T;
    const lost: string[] = [];
    const s = shader.createGlslShader({
      width: 64,
      height: 64,
      fragment: 'uniform float a; void main() { fragColor = vec4(a); }',
      uniforms: { a: 0.5 },
      onLost: () => lost.push('lost'),
    });
    const before = s.failure === undefined;
    const gl = s.canvas.getContext('webgl2');
    gl.getExtension('WEBGL_lose_context').loseContext();
    // No event has run yet: the failure is read from isContextLost().
    const atOnce = s.failure?.message ?? null;
    const same = s.failure === s.failure;
    const onCanvas = s.canvas[tempo.drawFailure] === s.failure;
    await new Promise((r) => setTimeout(r, 20));
    s.dispose();
    return { before, atOnce, same, onCanvas, lost };
  });
  expect(r.before).toBe(true);
  expect(r.atOnce).toMatch(/lost/);
  expect(r.same).toBe(true);
  expect(r.onCanvas).toBe(true);
  expect(r.lost).toEqual(['lost']);
});

test('a context the browser takes back is reported; a disposed shader frees its place (12 contexts, 8 disposed, 12 more: none of the 4 kept is lost)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const r = await page.evaluate(async () => {
    const { shader } = (window as Any).T;
    const make = (lost: string[], i: number) =>
      shader.createGlslShader({
        width: 16,
        height: 16,
        fragment: 'void main() { fragColor = vec4(1.0); }',
        onLost: () => lost.push(String(i)),
      });
    const settle = () => new Promise((r) => setTimeout(r, 100));
    // Disposing frees places.
    const lostA: string[] = [];
    const first = Array.from({ length: 12 }, (_, i) => make(lostA, i));
    for (const s of first.slice(0, 8)) s.dispose();
    const more = Array.from({ length: 12 }, (_, i) => make(lostA, 100 + i));
    await settle();
    const keptLost = first
      .slice(8)
      .filter((s: Any) => s.failure !== undefined).length;
    for (const s of [...first, ...more]) s.dispose();
    await settle();
    // Past the limit, the oldest is taken back and reported.
    const lostB: string[] = [];
    const many = Array.from({ length: 20 }, (_, i) => make(lostB, i));
    await settle();
    const takenBack = many.filter((s: Any) => s.failure !== undefined).length;
    for (const s of many) s.dispose();
    return { keptLost, lostA, lostB, takenBack };
  });
  expect(r.keptLost).toBe(0);
  expect(r.lostA).toEqual([]);
  expect(r.lostB.length).toBeGreaterThan(0);
  expect(r.takenBack).toBe(r.lostB.length);
});

test('no pixel has a colour channel above its alpha', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  const bad = await page.evaluate(async () => {
    const lab = (window as Any).lab;
    const { shader } = await lab.make(480, 270);
    const { createProgram } = (window as Any).T.tempo;
    const program = createProgram();
    program.place(lab.anim(shader), { at: 0 });
    let bad = 0;
    for (const t of [300, 900, 1500, 2400]) {
      program.write(t);
      const gl = shader.canvas.getContext('webgl2');
      const px = new Uint8Array(480 * 270 * 4);
      gl.readPixels(0, 0, 480, 270, gl.RGBA, gl.UNSIGNED_BYTE, px);
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3]!;
        if (px[i]! > a || px[i + 1]! > a || px[i + 2]! > a) bad++;
      }
    }
    shader.canvas.remove();
    shader.dispose();
    return bad;
  });
  expect(bad).toBe(0);
});

test("a caller's canvas with a WebGL2 context of other attributes, with a 2D context, with a lost context, or a disposed shader's, is refused with 'build'", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(() => {
    const { shader } = (window as Any).T;
    const tryMake = (canvas: HTMLCanvasElement) => {
      try {
        shader
          .createGlslShader({
            canvas,
            width: 8,
            height: 8,
            fragment: 'void main() { fragColor = vec4(1.0); }',
          })
          .dispose();
        return 'made';
      } catch (e) {
        return (e as Any).code;
      }
    };
    const other = document.createElement('canvas');
    other.getContext('webgl2', { antialias: true });
    const twoD = document.createElement('canvas');
    twoD.getContext('2d');
    const lost = document.createElement('canvas');
    lost
      .getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'default',
        preserveDrawingBuffer: true,
      })!
      .getExtension('WEBGL_lose_context')!
      .loseContext();
    const s = shader.createGlslShader({
      width: 8,
      height: 8,
      fragment: 'void main() { fragColor = vec4(1.0); }',
    });
    s.dispose();
    const fresh = document.createElement('canvas');
    return {
      other: tryMake(other),
      twoD: tryMake(twoD),
      lost: tryMake(lost),
      disposed: tryMake(s.canvas),
      fresh: tryMake(fresh),
    };
  });
  expect(r).toEqual({
    other: 'build',
    twoD: 'build',
    lost: 'build',
    disposed: 'build',
    fresh: 'made',
  });
});

test("a compile error's log gives the line in the author's fragment, not counting the header (Fable)", async ({
  page,
}) => {
  await open(page);
  const message = await page.evaluate(() => {
    const { shader } = (window as Any).T;
    try {
      shader.createGlslShader({
        width: 8,
        height: 8,
        fragment: 'void main() {\n  fragColor = vec4(1.0);\n  oops;\n}\n',
      });
      return 'made';
    } catch (e) {
      return (e as Error).message;
    }
  });
  expect(message).toMatch(/does not compile/);
  expect(message).toMatch(/\b0:3\b/);
});

test.describe('images and SVG', () => {
  test('an animated GIF rasterises to its first frame at every time, with the same GIF in the page', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const { textures } = (window as Any).T;
      // A 1×1 GIF of two frames, red then blue, 100 ms each, looping (the
      // reviewers' probe, /tmp/glsl-spec-fix-r1/probe-visible.mjs).
      // prettier-ignore
      const gif = new Uint8Array([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0,
        0xff, 0, 0, 0, 0, 0xff,
        0x21, 0xff, 0x0b, ...[...'NETSCAPE2.0'].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0,
        0x21, 0xf9, 4, 0, 10, 0, 0, 0,
        0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0,
        0x21, 0xf9, 4, 0, 10, 0, 0, 0,
        0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0,
        0x3b,
      ]);
      const url = URL.createObjectURL(new Blob([gif], { type: 'image/gif' }));
      const img = document.createElement('img');
      img.src = url;
      await img.decode();
      img.style.cssText = 'width:40px;height:40px';
      document.body.append(img);
      const tex = textures.imageTexture({ width: 2, height: 2 });
      await tex.load(url);
      const px = () => {
        const c = tex.rasterize(url) as HTMLCanvasElement;
        return Array.from(
          c.getContext('2d')!.getImageData(0, 0, 1, 1).data
        ).join(',');
      };
      const out: string[] = [px()];
      const frame = () =>
        new Promise((r) => requestAnimationFrame(() => setTimeout(r, 70)));
      for (let i = 0; i < 4; i++) {
        await frame();
        out.push(px());
      }
      img.remove();
      return { out };
    });
    expect(new Set(r.out).size).toBe(1);
    expect(r.out[0]).toBe('255,0,0,255');
    // Whether the page's copy animates is not asserted: headless Chromium
    // gives its first frame to drawImage too (the reviewers' probe,
    // /tmp/glsl-spec-fix-r1/probe-visible.mjs, reads the same).
  });

  test('SVG that animates, references content or loads a stylesheet is refused by load()', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const { textures } = (window as Any).T;
      const svg = (body: string, head = '') =>
        `${head}<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml" width="10" height="10">${body}</svg>`;
      const css = 'data:text/css,rect%7Banimation%3Aspin%201s%20infinite%7D';
      const cases: Record<string, string> = {
        animate: svg(
          '<rect width="10" height="10"><animate attributeName="x" from="0" to="5" dur="1s"/></rect>'
        ),
        cssAnimation: svg(
          '<style>@keyframes k{to{opacity:0}} rect{animation:k 1s infinite}</style><rect width="10" height="10"/>'
        ),
        escaped: svg(
          '<rect width="10" height="10" style="anim\\61tion: k 1s infinite"/>'
        ),
        // A comment's opener inside a string (Fable, measured: Chromium
        // reads the animation).
        commentInString: svg(
          '<style>rect{font-family:"/*"; animation:k 1s infinite; quotes:"*/"}</style><rect width="10" height="10"/>'
        ),
        foreignObject: svg(
          '<foreignObject width="10" height="10"><h:div>x</h:div></foreignObject>'
        ),
        importCss: svg(
          `<style>@import url("${css}");</style><rect width="10" height="10"/>`
        ),
        xmlStylesheet: svg(
          '<rect width="10" height="10"/>',
          `<?xml-stylesheet href="${css}" type="text/css"?>`
        ),
        xhtmlLink: svg(
          `<h:link rel="stylesheet" href="${css}"/><rect width="10" height="10"/>`
        ),
        xhtmlStyle: svg(
          '<h:style>rect{transition:opacity 1s}</h:style><rect width="10" height="10"/>'
        ),
        parseError: '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>',
      };
      const out: Record<string, string> = {};
      for (const [k, markup] of Object.entries(cases)) {
        const tex = textures.svgTexture({ width: 10, height: 10 });
        out[k] = await tex.load(markup).then(
          () => 'loaded',
          (e: Error) => e.message
        );
      }
      // Served as image/svg+xml from a URL with no .svg: the SVG check.
      const blobUrl = URL.createObjectURL(
        new Blob([cases.animate!], { type: 'image/svg+xml' })
      );
      const img = textures.imageTexture({ width: 10, height: 10 });
      out.servedAsSvg = await img.load(blobUrl).then(
        () => 'loaded',
        (e: Error) => e.message
      );
      const ok = textures.svgTexture({ width: 10, height: 10 });
      out.plain = await ok
        .load(svg('<rect width="10" height="10" fill="red"/>'))
        .then(
          () => 'loaded',
          (e: Error) => e.message
        );
      return out;
    });
    for (const k of [
      'animate',
      'cssAnimation',
      'escaped',
      'commentInString',
      'foreignObject',
      'importCss',
      'xmlStylesheet',
      'xhtmlLink',
      'xhtmlStyle',
      'parseError',
      'servedAsSvg',
    ]) {
      expect(r[k], k).not.toBe('loaded');
      expect(r[k], k).toMatch(/SVG/);
    }
    expect(r.plain).toBe('loaded');
  });

  test('an SVG with an embedded data: font hashes the same at decode() and 500 ms later; a 24×24 and a viewBox-only SVG in a 480×480 texture rasterise as the element drawn at 480×480', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const { textures, interUrl } = (window as Any).T;
      const hash = (c: HTMLCanvasElement) => {
        let x = 0x811c9dc5;
        for (const b of c
          .getContext('2d')!
          .getImageData(0, 0, c.width, c.height).data) {
          x ^= b;
          x = Math.imul(x, 0x01000193);
        }
        return (x >>> 0).toString(16);
      };
      const font = await fetch(interUrl).then((r) => r.arrayBuffer());
      let bin = '';
      for (const b of new Uint8Array(font)) bin += String.fromCharCode(b);
      const withFont = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><style>@font-face{font-family:E;src:url(data:font/woff2;base64,${btoa(bin)})} text{font-family:E;font-size:40px}</style><text x="5" y="45">Hamburg</text></svg>`;
      const t1 = textures.svgTexture({ width: 200, height: 60 });
      await t1.load(withFont);
      const atDecode = hash(t1.rasterize(withFont) as HTMLCanvasElement);
      await new Promise((r) => setTimeout(r, 500));
      const t2 = textures.svgTexture({ width: 200, height: 60 });
      await t2.load(withFont);
      const later = hash(t2.rasterize(withFont) as HTMLCanvasElement);
      // The element drawn at 480×480, against the texture.
      const shapes = {
        small:
          '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="#f80"/></svg>',
        viewBox:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#08f"/></svg>',
      };
      const same: Record<string, boolean> = {};
      for (const [k, markup] of Object.entries(shapes)) {
        const tex = textures.svgTexture({ width: 480, height: 480 });
        await tex.load(markup);
        const got = hash(tex.rasterize(markup) as HTMLCanvasElement);
        const url = URL.createObjectURL(
          new Blob([markup], { type: 'image/svg+xml' })
        );
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = c.height = 480;
        const ctx = c.getContext('2d', {
          willReadFrequently: true,
          colorSpace: 'srgb',
        })!;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, 480, 480);
        same[k] = got === hash(c);
      }
      return { atDecode, later, same };
    });
    expect(r.later).toBe(r.atDecode);
    expect(r.same).toEqual({ small: true, viewBox: true });
  });
});

test('frame costs at 1920×1080 and at the example size (reported, not asserted)', async ({
  page,
}, info) => {
  test.setTimeout(600_000);
  await open(page);
  const r = await page.evaluate(async () => {
    const lab = (window as Any).lab;
    return {
      floor1080: await lab.baseCost(1920, 1080, 40),
      floor300: await lab.baseCost(1400, 300, 60),
      mask1080: await lab.drawCost(1920, 1080, 30, true, true),
      mask300: await lab.drawCost(1400, 300, 60, true, true),
    };
  });
  const line = JSON.stringify(r);
  info.annotations.push({ type: 'costs', description: line });
  console.log(`shader costs: ${line}`);
});
