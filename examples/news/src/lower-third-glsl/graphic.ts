import {
  fromTo,
  loadFont,
  loop,
  tempoElement,
  timeline,
  to,
  type LoadBudget,
} from 'taktful';
import {
  createGlslShader,
  imageTexture,
  shaderTime,
  textMaskTexture,
  textTexture,
} from 'taktful/shader';
// Emitted into assets/ by the build and loaded relative to the module.
import interLatinExtUrl from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url';
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import { accent } from '../shared/accent.ts';
import { EFFECT } from './effect.ts';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

/** The canvas, in px: the lower third's box on the 1920x1080 stage. */
const WIDTH = 1400;
const HEIGHT = 300;

/**
 * The text textures' family: a name only this graphic adds, since
 * `document.fonts` is the page's (§5.11's font duties). Two faces, Inter
 * variable in weight, normal style, each claiming the range its file
 * covers: Fontsource's latin subset, and its latin-ext subset, so names
 * such as Dvořák or Łukasz are drawn rather than refused.
 */
const FAMILY = 'lower-third-glsl Inter';
const LATIN =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';
const LATIN_EXT =
  'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF';

/**
 * Every face of the family, added and loaded in build. loadFont() gives up
 * after the load budget or on a network error without throwing, and every
 * text with a face not loaded would then be refused live while export,
 * with more time, accepts it: so build throws, and the graphic fails to
 * load.
 */
const loadFamily = async (budget?: LoadBudget) => {
  const faces = await Promise.all(
    [
      [interUrl, LATIN],
      [interLatinExtUrl, LATIN_EXT],
    ].map(([url, unicodeRange]) =>
      loadFont({
        family: FAMILY,
        url: url!,
        descriptors: { weight: '100 900', style: 'normal', unicodeRange },
        budget,
      })
    )
  );
  if (faces.some((f) => f?.status !== 'loaded')) {
    throw new Error(`${FAMILY}: a face did not load`);
  }
};

/**
 * Experimental: the lower third drawn by a GLSL shader, a tempo target
 * (`taktful/shader`, docs/pages/shader.html). Tempo writes its uniforms as
 * it writes any plain object's properties, and the shader draws once after
 * each write that changed it, so a non-real-time frame is the frame real
 * time drew. Its text textures need Chromium 136 (the 2D context's `lang`);
 * below that, the graphic fails to load.
 *
 * - The name and the title are textures; `render` sets their text, which
 *   no animation writes. Their family is added and loaded in `build`, so a
 *   text needs no `load()` of its own.
 * - The image is a URL in the data, loaded by that data's `prepare`
 *   (`shader.load()` rasterises it ahead too). A render without its
 *   `prepare` (a superseded action, the old data shown again) gets
 *   `prepared` undefined and sets `''` for the image: it never sets a source
 *   that is not loaded (docs/pages/shader.html, "Loading: load()").
 * - Hooks animate uniforms only: `reveal`, `glow`, `swap`, `photo` (a
 *   change of image fades `photo` out and in around the render), and `time`
 *   from `whileOnAir()`, which every update keeps (`whileOnAir: 'keep'`), so
 *   the time runs on from the take through updates.
 * - The glow is a data field because the shader annotates it
 *   (`// @control 0..1 =0.6 Glow`, see controls.ts).
 */
export default tempoElement(descriptor, {
  styles,
  url: import.meta.url,
  setup(graphic) {
    const shader = createGlslShader({
      width: WIDTH,
      height: HEIGHT,
      fragment: EFFECT,
      uniforms: { reveal: 0, glow: 0, swap: 0, time: 0, photo: 1, accent },
      textures: {
        nameTex: {
          source: '',
          texture: textMaskTexture({
            width: WIDTH,
            height: HEIGHT,
            family: FAMILY,
            weight: 700,
            size: 96,
            x: 40,
            y: 120,
            outline: 4,
            blur: 14,
          }),
        },
        titleTex: {
          source: '',
          texture: textTexture({
            width: WIDTH,
            height: HEIGHT,
            family: FAMILY,
            weight: 500,
            size: 44,
            fill: '#e6ebff',
            stroke: '#000000',
            lineWidth: 5,
            x: 44,
            y: 214,
          }),
        },
        photoTex: {
          source: '',
          texture: imageTexture({ width: 252, height: 240 }),
        },
      },
    });
    shader.canvas.className = 'canvas';
    graphic.stage.append(shader.canvas);

    return {
      // Throws when a face of the family did not load.
      build: () => loadFamily(graphic.loadBudget),

      // What this data needs and no other: its image, loaded and
      // rasterised ahead. It resolves once the load did.
      async prepare(data) {
        if (data.image) await shader.load({ photoTex: data.image });
        return true as const;
      },

      // Every value the render owns, from the data, on every call. Without
      // its prepare, the image is ''.
      render(data, prepared) {
        shader.set({
          nameTex: data.name,
          titleTex: data.title,
          photoTex: prepared === undefined ? '' : data.image,
          accent: data.accent,
        });
      },

      take: (_step, data) =>
        timeline()
          .fromTo(
            shader,
            { reveal: 0 },
            { reveal: 1, duration: 900, ease: 'outCubic' },
            0
          )
          .fromTo(
            shader,
            { glow: 0 },
            { glow: data.glow, duration: 600, ease: 'outQuad' },
            300
          ),

      // The shader's clock: 10 s of time, looped, from the take to the end
      // of the takeout. Every update keeps it, so it runs on unbroken.
      whileOnAir: () => loop(shaderTime(shader, { duration: 10_000 })),

      takeout: () =>
        timeline()
          .to(shader, { reveal: 0, duration: 500, ease: 'inCubic' }, 0)
          .to(shader, { glow: 0, duration: 300, ease: 'inQuad' }, 0),

      // Always in place, the clock kept: a text change dissolves out and
      // in, a new image fades out and in, a new glow eases to its value, a
      // new accent shows at the render.
      update: (prev, next) => {
        const text = prev.name !== next.name || prev.title !== next.title;
        const image = prev.image !== next.image;
        return {
          whileOnAir: 'keep',
          out:
            text || image
              ? () =>
                  timeline()
                    .add(
                      text
                        ? to(shader, { swap: 1, duration: 250, ease: 'inQuad' })
                        : timeline(),
                      0
                    )
                    .add(
                      image
                        ? to(shader, {
                            photo: 0,
                            duration: 250,
                            ease: 'inQuad',
                          })
                        : timeline(),
                      0
                    )
              : undefined,
          in: () =>
            timeline()
              .to(
                shader,
                { glow: next.glow, duration: 600, ease: 'inOutQuad' },
                0
              )
              .add(
                text
                  ? fromTo(
                      shader,
                      { swap: 1 },
                      { swap: 0, duration: 300, ease: 'outQuad' }
                    )
                  : timeline(),
                0
              )
              .add(
                image
                  ? fromTo(
                      shader,
                      { photo: 0 },
                      { photo: 1, duration: 300, ease: 'outQuad' }
                    )
                  : timeline(),
                0
              ),
        };
      },

      teardown: () => shader.dispose(),
    };
  },
});
