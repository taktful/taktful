import { expect, test, type Page } from '@playwright/test';

// §6.21, a text texture's face rule in Chromium (§5.11): the cases the
// reviewers measured, with system faces under families of the test's own
// (local("DejaVu Sans"), local("DejaVu Serif"), local("Nimbus Sans Narrow
// Bold")). Each case says whether the texture accepts the text, and where
// the rule refuses what document.fonts.check() passes, shows that the
// browser would draw something else (a width from measureText).

async function open(page: Page): Promise<void> {
  await page.goto('/shader.html');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

/** Runs `body` in the page with the helpers below; returns its result. */
async function run<T>(page: Page, body: string): Promise<T> {
  return page.evaluate(async (body) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const T = (window as any).T;
    let n = 0;
    const fam = (name = 'Case') => `${name} ${n++} ${Math.random()}`;
    const face = async (
      family: string,
      src: string,
      desc: FontFaceDescriptors = {},
      load = true
    ) => {
      const f = new FontFace(family, `local("${src}")`, desc);
      document.fonts.add(f);
      if (load) await f.load().catch(() => {});
      return f;
    };
    const tex = (
      family: string,
      weight = 400,
      style: 'normal' | 'italic' = 'normal'
    ) =>
      T.textures.textTexture({
        width: 600,
        height: 100,
        family,
        weight,
        style,
        size: 40,
        x: 10,
      });
    const accepts = (t: { check(s: string): void }, text: string) => {
      try {
        t.check(text);
        return true;
      } catch {
        return false;
      }
    };
    const probe = document.createElement('canvas').getContext('2d')!;
    const font = (family: string, weight = 400, style = 'normal') =>
      `${style} ${weight} 40px "${family}"`;
    const width = (
      family: string,
      text: string,
      weight = 400,
      style = 'normal'
    ) => {
      probe.font = font(family, weight, style);
      probe.fontStretch = 'normal';
      return Math.round(probe.measureText(text).width);
    };
    const check = (
      family: string,
      text: string,
      weight = 400,
      style = 'normal'
    ) => document.fonts.check(font(family, weight, style), text);
    const hashCanvas = (c: HTMLCanvasElement | OffscreenCanvas) => {
      const ctx = c.getContext('2d') as CanvasRenderingContext2D;
      let x = 0x811c9dc5;
      for (const b of ctx.getImageData(0, 0, c.width, c.height).data) {
        x ^= b;
        x = Math.imul(x, 0x01000193);
      }
      return (x >>> 0).toString(16);
    };
    const hashText = (
      t: { rasterize(s: string): HTMLCanvasElement },
      text: string
    ) => hashCanvas(t.rasterize(text));
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const helpers = {
      T,
      fam,
      face,
      tex,
      accepts,
      width,
      check,
      hashCanvas,
      hashText,
      sleep,
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const fn = new Function(
      ...Object.keys(helpers),
      `return (async () => {${body}})();`
    );
    return fn(...Object.values(helpers));
  }, body) as Promise<T>;
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test('a family with no face is refused; a face added but not loaded is refused, where check() is false', async ({
  page,
}) => {
  const r = await run<Record<string, boolean>>(
    page,
    `
    const none = fam();
    const a = fam();
    await face(a, 'DejaVu Sans', {}, false);
    return {
      noFace: accepts(tex(none), 'Sam'),
      noFaceCheck: check(none, 'Sam'),
      notLoaded: accepts(tex(a), 'Sam'),
      notLoadedCheck: check(a, 'Sam'),
    };`
  );
  expect(r).toEqual({
    noFace: false,
    noFaceCheck: true,
    notLoaded: false,
    notLoadedCheck: false,
  });
});

test("a loaded Latin-only face refuses 'Sam Иван', and a request for 700 with only a 400 face is refused, although check() holds for both", async ({
  page,
}) => {
  const r = await run<Record<string, boolean>>(
    page,
    `
    const a = fam();
    await face(a, 'DejaVu Sans', { unicodeRange: 'U+0000-00FF' });
    return {
      latin: accepts(tex(a), 'Sam'),
      cyrillic: accepts(tex(a), 'Sam Иван'),
      cyrillicCheck: check(a, 'Sam Иван'),
      bold: accepts(tex(a, 700), 'Sam'),
      boldCheck: check(a, 'Sam', 700),
    };`
  );
  expect(r).toEqual({
    latin: true,
    cyrillic: false,
    cyrillicCheck: true,
    bold: false,
    boldCheck: true,
  });
});

test('a loaded face with a second face of the same family, range, weight and style added and not loaded is refused until load() loads both, after which the text hashes the same at once and 800 ms later', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const r = await run<Record<string, unknown>>(
    page,
    `
    const a = fam();
    await face(a, 'DejaVu Sans');
    const t = tex(a);
    const before = accepts(t, 'Hamburg');
    await face(a, 'DejaVu Serif', {}, false);
    const added = accepts(t, 'Hamburg');
    await t.load('Hamburg');
    const loaded = accepts(t, 'Hamburg');
    const h1 = hashText(t, 'Hamburg');
    await sleep(800);
    const h2 = hashText(t, 'Hamburg');
    return { before, added, loaded, same: h1 === h2 };`
  );
  expect(r).toEqual({ before: true, added: false, loaded: true, same: true });
});

test('a text at 700 with only a loaded condensed 700 face is refused, where the browser draws it from that face and from a normal-width 400 face once one is added, check() true throughout', async ({
  page,
}) => {
  const r = await run<Record<string, unknown>>(
    page,
    `
    const a = fam();
    await face(a, 'Nimbus Sans Narrow Bold', { weight: '700', stretch: 'condensed' });
    const t = tex(a, 700);
    const w1 = width(a, 'Hamburg Ostsee', 700);
    const refused = !accepts(t, 'Hamburg Ostsee');
    await face(a, 'DejaVu Serif', { weight: '400' });
    const w2 = width(a, 'Hamburg Ostsee', 700);
    return { refused, moved: w1 !== w2, check: check(a, 'Hamburg Ostsee', 700) };`
  );
  expect(r).toEqual({ refused: true, moved: true, check: true });
});

test("a loaded '100 900' face for Latin beside a loaded exact '700' face for Cyrillic only refuses Latin text at 700, which the browser draws in the fallback", async ({
  page,
}) => {
  const r = await run<Record<string, unknown>>(
    page,
    `
    const a = fam();
    const solo = fam();
    await face(a, 'DejaVu Sans', { weight: '100 900', unicodeRange: 'U+0000-00FF' });
    await face(solo, 'DejaVu Sans', { weight: '100 900', unicodeRange: 'U+0000-00FF' });
    await face(a, 'DejaVu Serif', { weight: '700', unicodeRange: 'U+0400-04FF' });
    return {
      accepted: accepts(tex(a, 700), 'Hamburg'),
      soloAccepted: accepts(tex(solo, 700), 'Hamburg'),
      differs: width(a, 'Hamburg', 700) !== width(solo, 'Hamburg', 700),
    };`
  );
  expect(r).toEqual({ accepted: false, soloAccepted: true, differs: true });
});

test('a normal-width 400 face added after a loaded normal 700 face leaves a text at 700 accepted and its hash the same', async ({
  page,
}) => {
  const r = await run<Record<string, unknown>>(
    page,
    `
    const a = fam();
    await face(a, 'DejaVu Sans', { weight: '700' });
    const t = tex(a, 700);
    const before = accepts(t, 'Hamburg');
    const h1 = hashText(t, 'Hamburg');
    await face(a, 'DejaVu Serif', { weight: '400' });
    return { before, after: accepts(t, 'Hamburg'), same: h1 === hashText(t, 'Hamburg') };`
  );
  expect(r).toEqual({ before: true, after: true, same: true });
});

test('oblique faces: a Latin text beside an oblique Cyrillic-only face is refused; a normal text is refused once an oblique face is added; an italic text once oblique, oblique 14deg or oblique 10deg 30deg is added; oblique 0deg reads back as normal and is a normal face', async ({
  page,
}) => {
  const r = await run<Record<string, unknown>>(
    page,
    `
    const out = {};
    {
      const a = fam(); const solo = fam();
      await face(a, 'DejaVu Sans', { unicodeRange: 'U+0000-00FF' });
      await face(solo, 'DejaVu Sans', { unicodeRange: 'U+0000-00FF' });
      await face(a, 'DejaVu Serif', { style: 'oblique 0deg 20deg', unicodeRange: 'U+0400-04FF' });
      out.besideCyrillic = accepts(tex(a), 'Hamburg');
      out.besideCyrillicCheck = check(a, 'Hamburg');
      out.besideCyrillicDiffers = width(a, 'Hamburg') !== width(solo, 'Hamburg');
    }
    {
      const a = fam();
      await face(a, 'DejaVu Sans');
      const t = tex(a);
      out.normalBefore = accepts(t, 'Hamburg');
      const w1 = width(a, 'Hamburg');
      await face(a, 'DejaVu Serif', { style: 'oblique 0deg 20deg' });
      out.normalAfter = accepts(t, 'Hamburg');
      out.normalMoved = width(a, 'Hamburg') !== w1;
    }
    out.italic = {};
    for (const style of ['oblique', 'oblique 14deg', 'oblique 10deg 30deg']) {
      const a = fam();
      await face(a, 'DejaVu Sans', { style: 'italic' });
      const t = tex(a, 400, 'italic');
      const before = accepts(t, 'Hamburg');
      await face(a, 'DejaVu Serif', { style });
      out.italic[style] = [before, accepts(t, 'Hamburg')];
    }
    {
      const a = fam();
      const f = await face(a, 'DejaVu Sans', { style: 'oblique 0deg' });
      out.zero = [f.style, accepts(tex(a), 'Hamburg')];
    }
    return out;`
  );
  expect(r).toEqual({
    besideCyrillic: false,
    besideCyrillicCheck: true,
    besideCyrillicDiffers: true,
    normalBefore: true,
    normalAfter: false,
    normalMoved: true,
    italic: {
      oblique: [true, false],
      'oblique 14deg': [true, false],
      'oblique 10deg 30deg': [true, false],
    },
    zero: ['normal', true],
  });
});

test("descriptors the parser cannot read: a text at 700 accepted from an exact '700' face is refused once a 'calc(700)' face is added, where the browser draws from it; every text is refused while a face has weight, stretch or style 'auto'; a face of weight '0' (status error) refuses a text at 400 beside a loaded 400 face", async ({
  page,
}) => {
  const r = await run<Record<string, unknown>>(
    page,
    `
    const out = {};
    {
      const a = fam();
      await face(a, 'DejaVu Serif', { weight: '700' });
      const t = tex(a, 700);
      out.before = accepts(t, 'Hamburg');
      const w1 = width(a, 'Hamburg', 700);
      await face(a, 'DejaVu Sans', { weight: 'calc(300 + 400)' });
      out.after = accepts(t, 'Hamburg');
      out.moved = width(a, 'Hamburg', 700) !== w1;
      out.check = check(a, 'Hamburg', 700);
    }
    out.auto = {};
    for (const key of ['weight', 'stretch', 'style']) {
      const a = fam();
      await face(a, 'DejaVu Sans');
      // FontFace refuses 'auto' as a descriptor; a CSS rule gives it.
      const style = document.createElement('style');
      style.textContent = '@font-face { font-family: "' + a + '"; src: local("DejaVu Serif"); font-' + key + ': auto; unicode-range: U+0400-04FF; }';
      document.head.append(style);
      await sleep(50);
      const faces = [...document.fonts].filter((f) => f.family === a || f.family === '"' + a + '"');
      out.auto[key] = [faces.length, accepts(tex(a), 'Hamburg')];
    }
    {
      const a = fam();
      await face(a, 'DejaVu Sans', { weight: '400' });
      const bad = await face(a, 'DejaVu Serif', { weight: '0' });
      out.errored = [bad.status, accepts(tex(a), 'Hamburg')];
    }
    return out;`
  );
  expect(r).toMatchObject({ before: true, after: false, check: true });
  expect(r.moved).toBe(true);
  for (const key of ['weight', 'stretch', 'style']) {
    expect((r.auto as Record<string, unknown[]>)[key]![1], key).toBe(false);
  }
  expect(r.errored).toEqual(['error', false]);
});

test("descriptors compare parsed: 'bold' and '700 700' are '700', stretch '100%' is 'normal', a 'bold' face beside a '700' face is one set, and a '900 100' face contains 400", async ({
  page,
}) => {
  const r = await run<Record<string, boolean>>(
    page,
    `
    const a = fam();
    await face(a, 'DejaVu Sans', { weight: 'bold', unicodeRange: 'U+0000-00FF' });
    await face(a, 'DejaVu Sans', { weight: '700 700', stretch: '100%', unicodeRange: 'U+0400-04FF' });
    await face(a, 'DejaVu Sans', { weight: '700', stretch: 'normal', unicodeRange: 'U+0370-03FF' });
    const b = fam();
    await face(b, 'DejaVu Sans', { weight: '900 100' });
    return {
      oneSet: accepts(tex(a, 700), 'Sam Иван Ωμέγα'),
      reversed: accepts(tex(b, 400), 'Sam'),
    };`
  );
  expect(r).toEqual({ oneSet: true, reversed: true });
});

test('a text whose faces were loaded in a build, with no load() for the text, is accepted by set()', async ({
  page,
}) => {
  const r = await run<Record<string, unknown>>(
    page,
    `
    const a = fam();
    await face(a, 'DejaVu Sans');
    const s = T.shader.createGlslShader({
      width: 64, height: 32,
      fragment: 'uniform sampler2D texName; void main() { fragColor = texture(texName, uv); }',
      textures: { texName: { texture: tex(a), source: 'Ann' } },
    });
    let error = null;
    try { s.set({ texName: 'Never loaded on its own' }); } catch (e) { error = e.message; }
    const out = { error, failure: s.failure === undefined };
    s.dispose();
    return out;`
  );
  expect(r).toEqual({ error: null, failure: true });
});

test("the 2D state is pinned: a text rasterised with the document rtl hashes as with ltr; into an OffscreenCanvas made while the document's lang is sr, and into a <canvas lang=sr>, as into a fresh canvas, where with the context's lang left 'inherit' both draw Serbian forms; a family name holding a quote rasterises", async ({
  page,
}) => {
  const r = await run<Record<string, unknown>>(
    page,
    `
    const out = {};
    const a = fam();
    await face(a, 'DejaVu Sans');
    const t = tex(a);
    const ltr = hashText(t, 'Sam (1) Иван');
    document.documentElement.dir = 'rtl';
    out.rtl = hashText(t, 'Sam (1) Иван') === ltr;
    document.documentElement.dir = '';
    const text = 'бгдпт';
    const opts = { width: 400, height: 80, x: 20, y: 40 };
    const f = T.textures.textFont({ family: a, size: 40 });
    const into = (c) => {
      const ctx = c.getContext('2d', { willReadFrequently: true });
      T.textures.drawText(ctx, opts, f, text);
      return hashCanvas(c);
    };
    const freshCanvas = () => { const c = document.createElement('canvas'); c.width = 400; c.height = 80; return c; };
    const fresh = into(freshCanvas());
    // An OffscreenCanvas takes the document's language at its first text
    // draw (measured), so it draws once while the document's lang is sr.
    const latch = (c) => {
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.font = '40px "' + a + '"';
      ctx.fillText(text, 20, 40);
    };
    document.documentElement.lang = 'sr';
    const off = new OffscreenCanvas(400, 80);
    latch(off);
    document.documentElement.lang = '';
    const el = freshCanvas();
    el.lang = 'sr';
    out.offscreen = into(off) === fresh;
    out.element = into(el) === fresh;
    // Left 'inherit', both draw Serbian forms.
    const inherit = (c) => {
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, 400, 80);
      ctx.lang = 'inherit';
      ctx.font = '40px "' + a + '"';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 20, 40);
      return hashCanvas(c);
    };
    document.documentElement.lang = 'sr';
    const off2 = new OffscreenCanvas(400, 80);
    latch(off2);
    document.documentElement.lang = '';
    const el2 = freshCanvas();
    el2.lang = 'sr';
    const plain = inherit(freshCanvas());
    out.inheritOffscreen = inherit(off2) !== plain;
    out.inheritElement = inherit(el2) !== plain;
    const q = fam('Quo"te\\\\d');
    await face(q, 'DejaVu Sans');
    const tq = tex(q);
    out.quoted = accepts(tq, 'Sam') && hashText(tq, 'Sam') !== hashText(tq, '');
    return out;`
  );
  expect(r).toEqual({
    rtl: true,
    offscreen: true,
    element: true,
    inheritOffscreen: true,
    inheritElement: true,
    quoted: true,
  });
});

test("with lang removed from the 2D context's prototype, making a text texture throws 'build'", async ({
  page,
}) => {
  const r = await run<string>(
    page,
    `
    const proto = CanvasRenderingContext2D.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'lang');
    delete proto.lang;
    try {
      tex(fam());
      return 'made';
    } catch (e) {
      return e.code;
    } finally {
      Object.defineProperty(proto, 'lang', d);
    }`
  );
  expect(r).toBe('build');
});

test('with a Latin and a Cyrillic face loaded, a text rasterised before and after a face for a third script is loaded has the same hash, in three seek orders and after a context restore', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const r = await run<Record<string, unknown>>(
    page,
    `
    const a = fam();
    await face(a, 'DejaVu Sans', { unicodeRange: 'U+0000-00FF' });
    await face(a, 'DejaVu Sans', { unicodeRange: 'U+0400-04FF' });
    const { createProgram, set } = T.tempo;
    const make = () => T.shader.createGlslShader({
      width: 600, height: 100,
      fragment: 'uniform sampler2D texName; void main() { fragColor = texture(texName, uv); }',
      textures: { texName: { texture: tex(a), source: '' } },
    });
    const names = ['Sam Иван', 'Олга Berg', 'Ann'];
    const build = (s) => {
      const p = createProgram();
      names.forEach((n, i) => p.place(set(s, { texName: n }), { at: i * 100 }));
      return p;
    };
    const times = [0, 100, 200];
    const seek = (order) => {
      const s = make(); const p = build(s); const out = {};
      for (const t of order) { p.write(t); out[t] = T.hash(s.canvas); }
      s.dispose();
      return out;
    };
    const before = seek(times);
    // A face for Greek, loaded now.
    const g = new FontFace(a, 'local("DejaVu Serif")', { unicodeRange: 'U+0370-03FF' });
    document.fonts.add(g);
    await g.load();
    const forward = seek(times);
    const backward = seek([...times].reverse());
    const shuffled = seek([200, 0, 100]);
    // After a restore, at 100.
    const s = make(); const p = build(s); p.write(100);
    const gl = s.canvas.getContext('webgl2');
    const ext = gl.getExtension('WEBGL_lose_context');
    const lost = new Promise((r) => s.canvas.addEventListener('webglcontextlost', r, { once: true }));
    ext.loseContext(); await lost; await sleep(50);
    const restored = new Promise((r) => s.canvas.addEventListener('webglcontextrestored', r, { once: true }));
    ext.restoreContext(); await restored;
    const afterRestore = T.hash(s.canvas);
    s.dispose();
    return { before, forward, backward, shuffled, afterRestore };`
  );
  const before = r.before as Record<string, string>;
  for (const k of ['forward', 'backward', 'shuffled']) {
    expect(r[k], k).toEqual(before);
  }
  expect(r.afterRestore).toBe(before['100']);
  expect(new Set(Object.values(before)).size).toBe(3);
});
