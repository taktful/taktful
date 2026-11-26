import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import {
  createGlslShader,
  shaderTime,
  textMaskTexture,
} from '@taktful/tempo/shader';
import { noise } from '@taktful/tempo/motion';
import { split } from '@taktful/tempo/split';

// The headline's face, added by the graphic, so the page and the shader's
// copy of the word use the same glyphs.
const FAMILY = 'Showcase Sans';
const face = new FontFace(
  FAMILY,
  'local("Arial Bold"), local("Helvetica Bold"), local("Liberation Sans Bold"), local("DejaVu Sans Bold")',
  { weight: '700' }
);
document.fonts.add(face);
await face.load();

const W = 760; // the monitor, in CSS px
const H = 250;
const S = 2; // canvas pixels per CSS px
const dark = 'color:#111;position:absolute;z-index:1';

export const html = `
  <div style="position:relative;width:${W}px;height:${H}px;margin:0 auto;overflow:hidden">
    <div class="headline" style="${dark};left:20px;top:30px;font:700 84px/1 '${FAMILY}'">TEMPO</div>
    <div class="sub" style="${dark};left:24px;top:136px;font:600 19px/1 var(--sans)">
      <span class="word">Seekable</span> <span class="word">animation</span>
      <span class="word">for</span> <span class="word">broadcast</span>
    </div>
    <div class="rule" style="${dark};left:24px;top:172px;width:330px;height:4px;background:#111;transform-origin:left"></div>
    <div class="big" style="${dark};right:24px;top:46px;font-size:52px">20°</div>
    <div class="grid" style="${dark};right:24px;top:120px;grid-template-columns:repeat(8,14px)">
      ${'<div class="box small" style="width:14px;height:14px;background:#111"></div>'.repeat(24)}
    </div>
  </div>`;

const canvas = { width: W * S, height: H * S };

// GLSL both shaders use: a hash with no sin(), value noise, the plate's colour.
const COMMON = `
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
               mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  vec3 plateAt(vec2 p) {
    return mix(tintA, tintB, p.x + 0.15 * sin(time + p.y * 4.0));
  }`;

// Under the text: a plate that wipes in along a ragged edge with a hot rim.
const plate = createGlslShader({
  ...canvas,
  fragment: `
    uniform float wipe;  // 0: no plate, 1: all plate
    uniform float time;  // seconds, from shaderTime()
    uniform vec3 tintA;
    uniform vec3 tintB;
    ${COMMON}

    void main() {
      float ragged = 0.05 * sin(uv.y * 13.0 + time * 2.0)
                   + 0.03 * sin(uv.y * 31.0 - time * 3.0);
      float edge = uv.x * 0.8 + (1.0 - uv.y) * 0.2 + ragged;
      float w = wipe * 1.4 - 0.2; // 0 and 1 are fully off and fully on
      float body = 1.0 - smoothstep(w - 0.01, w + 0.01, edge);
      float rim = exp(-abs(edge - w) * 45.0) * (1.0 - body)
                * smoothstep(0.0, 0.05, wipe) * (1.0 - smoothstep(0.95, 1.0, wipe));
      vec3 rgb = plateAt(uv) * body + vec3(1.0, 0.95, 0.8) * rim;
      fragColor = vec4(rgb, clamp(body + rim, 0.0, 1.0)); // premultiplied
    }`,
  uniforms: { wipe: 0, time: 0, tintA: '#ffb000', tintB: '#ff4136' },
});

// Over the text: drops on the glass that magnify the plate and the letters
// behind them. The word is a mask laid out where the page lays out the
// headline, so the letters seen through a drop line up with the page's.
const fx = createGlslShader({
  ...canvas,
  fragment: `
    uniform sampler2D word; // red: the letters, green: with an outline, blue: a glow
    uniform float rain;     // 0..1: how many drops have formed
    uniform float time;
    uniform vec3 tintA;
    uniform vec3 tintB;
    ${COMMON}

    vec4 drop(vec2 p) {
      vec2 scale = vec2(resolution.x / resolution.y, 1.0) * 5.0;
      vec2 q = p * scale;
      q.y -= time * 0.12 * hash(vec2(floor(q.x), 9.0)) * rain; // some slide
      vec2 id = floor(q), f = fract(q) - 0.5;
      float h = hash(id);
      vec2 c = (vec2(hash(id + 1.7), hash(id + 5.3)) - 0.5) * 0.45;
      float r = mix(0.12, 0.3, hash(id + 9.1)) * smoothstep(h * 0.75, h * 0.75 + 0.25, rain);
      vec2 d = (f - c) * vec2(1.0, 0.9);
      float k = length(d) / max(r, 1e-4);
      if (r < 0.01 || k > 1.0) return vec4(0.0);
      // What the drop shows: what is behind it, magnified about its centre.
      vec2 centre = p - (f - c) / scale;
      vec2 seen = centre + (p - centre) * 0.55;
      vec3 colour = mix(plateAt(seen) * 1.12, vec3(0.067), texture(word, seen).r);
      colour *= mix(1.0, 0.6, smoothstep(0.55, 1.0, k)); // a darker rim
      colour += 0.85 * (1.0 - smoothstep(0.0, 0.32, length(d / r - vec2(-0.35, -0.4))));
      // See-through enough that the text the mask does not hold shows.
      float a = (1.0 - smoothstep(0.88, 1.0, k)) * mix(0.7, 1.0, texture(word, seen).r);
      return vec4(colour * a, a);
    }

    void main() {
      fragColor = drop(uv);
    }`,
  uniforms: { rain: 0, time: 0, tintA: '#ffb000', tintB: '#ff4136' },
  textures: {
    word: {
      source: 'TEMPO',
      texture: textMaskTexture({
        ...canvas,
        family: FAMILY,
        weight: 700,
        size: 84 * S,
        // The headline's line box is left 20, 84 px tall from top 30. Its
        // glyphs sit 6 px below the box's middle, where the canvas's
        // 'middle' baseline puts them (a canvas centres the em box; CSS
        // centres ascent and descent).
        x: 20 * S,
        y: (30 + 42 + 6) * S,
        outline: 2 * S,
        blur: 9 * S,
      }),
    },
  },
});
for (const [c, z] of [
  [plate.canvas, 0],
  [fx.canvas, 2],
] as const) {
  c.style.cssText = `position:absolute;inset:0;width:${W}px;height:${H}px;z-index:${z};pointer-events:none`;
}

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const monitor = stage.firstElementChild!;
  monitor.prepend(plate.canvas);
  monitor.append(fx.canvas);
  const chars = split($.one('.headline')!);
  const words = $.all('.word');
  const rule = $.one('.rule');
  const degrees = $.one('.big');
  const cells = $.all('.box');
  const grid = { grid: [3, 8] as [number, number], from: 'center' as const };
  const cool = { color: '#111111', textShadow: '0 0 0px rgba(255,140,0,0)' };
  // Flame motion: noise over the burn's seconds, each letter at its own
  // place in it, swelling in and dying away so it joins what is around it.
  const BURN = 1.9;
  const flicker = (
    seed: number,
    amplitude: number,
    frequency: number,
    rest = 0,
    lean = 0
  ) => {
    const m = noise({ seed, amplitude, frequency });
    return {
      from: 0,
      to: BURN,
      map: (s: number, i: number, n: number) =>
        rest + Math.sin((Math.PI * s) / BURN) * (lean + m(s + i * 1.7, i, n)),
      ease: 'linear',
    } as const;
  };
  const reading = (from: number, to: number) => ({
    text: { from, to, format: (n: number) => `${Math.round(n)}°` },
  });

  return (
    timeline({ defaults: { duration: 700, ease: 'outCubic' } })
      // Both shaders' clocks run under everything.
      .add(shaderTime(plate, { duration: 7000 }), 0)
      .add(shaderTime(fx, { duration: 7000 }), 0)
      .to(plate, { wipe: 1, duration: 1000, ease: 'inOutCubic' }, 0)
      .from(
        chars,
        {
          y: 70,
          rotate: 25,
          opacity: 0,
          stagger: { each: 50, from: 'center' },
          ease: 'outBack',
        },
        350
      )
      .from(words, { y: 24, opacity: 0, stagger: 70 }, 700)
      .from(rule, { scaleX: 0, ease: 'outExpo' }, 900)
      .from(degrees, { opacity: 0, y: 16 }, 800)
      .from(
        cells,
        { scale: 0, stagger: { each: 35, ...grid }, ease: 'outBack' },
        900
      )

      // Fire: the letters become flames, and the reading climbs.
      .label('fire', 1500)
      .set(chars, { transformOrigin: '50% 100%' }, 'fire') // they burn from the foot
      // One tween, two targets: both shaders draw the plate's colours.
      .to(
        [plate, fx],
        { tintA: '#8a2a00', tintB: '#2a0800', duration: 1200, ease: 'inQuad' },
        'fire'
      )
      .to(
        chars,
        {
          scaleY: flicker(11, 0.35, 5, 1, 0.22), // stretch up and sink back
          scaleX: flicker(12, 0.06, 4, 1, -0.06),
          skewX: flicker(13, 14, 3), // lean, in degrees
          y: flicker(14, 6, 7, 0, -4), // jump
          duration: BURN * 1000,
        },
        'fire'
      )
      .fromTo(
        chars,
        cool,
        {
          color: '#ffb02e',
          textShadow: '0 0 18px rgba(255,110,0,0.95)',
          duration: 500,
          stagger: 60,
        },
        'fire+=100'
      )
      // Each letter flickers on its own, from a random start.
      .to(
        chars,
        {
          color: ['#ffb02e', '#ffe066', '#ff8a1f', '#ffd24a', '#ffb02e'],
          duration: 1000,
          ease: 'linear',
          stagger: { each: 60, from: 'random', seed: 3 },
        },
        'fire+=600'
      )
      .to(degrees, { ...reading(20, 1100), duration: 1500 }, 'fire')
      // The heat lights the rest.
      .to([...words, degrees], { color: '#ffd9a0', duration: 900 }, 'fire+=300')
      .to(
        [rule, ...cells],
        { backgroundColor: '#ffd9a0', duration: 900 },
        'fire+=300'
      )

      // Water: the flames die, the glass cools and mists with drops.
      .label('water', 3100)
      .to(
        [plate, fx],
        {
          tintA: '#3ed6b5',
          tintB: '#6aa7ff',
          duration: 1400,
          ease: 'inOutSine',
        },
        'water'
      )
      .to(fx, { rain: 1, duration: 2200, ease: 'outSine' }, 'water+=200')
      .to(chars, { ...cool, duration: 800, stagger: 40 }, 'water+=300')
      .to(
        [...words, degrees],
        { color: '#111111', duration: 800 },
        'water+=100'
      )
      .to(
        [rule, ...cells],
        { backgroundColor: '#111111', duration: 800 },
        'water+=100'
      )
      .to(degrees, { ...reading(1100, 14), duration: 1400 }, 'water')
      .to(
        cells,
        { y: [0, -12, 0], duration: 700, stagger: { each: 40, ...grid } },
        'water+=600'
      )

      // Out: the drops dry, everything leaves, the plate wipes back.
      .label('out', 5800)
      .to(fx, { rain: 0, duration: 400, ease: 'inQuad' }, 'out')
      .to(
        chars,
        {
          y: -50,
          opacity: 0,
          stagger: { each: 30, from: 'end' },
          duration: 400,
          ease: 'inCubic',
        },
        'out'
      )
      .to([...words, rule, degrees], { opacity: 0, duration: 300 }, 'out')
      .to(
        cells,
        {
          scale: 0,
          stagger: { each: 20, ...grid, from: 'edges' },
          duration: 300,
          ease: 'inBack',
        },
        'out'
      )
      .to(plate, { wipe: 0, duration: 900, ease: 'inOutCubic' }, 'out+=300')
  );
}
