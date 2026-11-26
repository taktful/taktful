/**
 * The lower third's fragment shader (GLSL ES 3.00, after the header tempo's
 * shader target puts first: `uv`, `fragColor`, `resolution`).
 *
 * - The name has an outline and a glow in the accent colour. Both are made
 *   when the name is rasterised (textMaskTexture: red fill, green outline,
 *   blue glow), so a frame reads the name once per pixel: built here with
 *   dozens of samples, a frame took 5 to 6 times as long without a GPU.
 * - `reveal` wipes the text in from the left; the wipe's edge is noisy and
 *   pushes and bends what it passes.
 * - `swap` dissolves the text in blocks, for a text change in place.
 * - `time` (seconds, a tempo tween) moves the edge's noise, whose lattice
 *   wraps in time every 10 s, and pulses the glow, whose period divides
 *   the loop's 10 s, so the loop is seamless.
 * - `photoTex` is an image from the data, at the right of the box, faded by
 *   `photo` around a change of image.
 *
 * `glow` is annotated: manifest.ts makes it a data field.
 */
export const EFFECT = `
uniform sampler2D nameTex;
uniform sampler2D titleTex;
uniform sampler2D photoTex;
uniform float photo;
uniform float reveal;
uniform float glow; // @control 0..1 =0.6 Glow
uniform float swap;
uniform float time;
uniform vec3 accent;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// noise() with its second coordinate wrapped at period lattice cells, so
// it is periodic in that coordinate.
float noiseWrapped(vec2 p, float period) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float y0 = mod(i.y, period);
  float y1 = mod(i.y + 1.0, period);
  return mix(
    mix(hash(vec2(i.x, y0)), hash(vec2(i.x + 1.0, y0)), u.x),
    mix(hash(vec2(i.x, y1)), hash(vec2(i.x + 1.0, y1)), u.x),
    u.y
  );
}

vec4 over(vec4 top, vec4 bottom) {
  return top + bottom * (1.0 - top.a);
}

const float TAU = 6.2831853;
// The image's box, in uv: 252 × 240 px of the 1400 × 300 canvas.
const vec2 PHOTO_AT = vec2(0.8, 0.1);
const vec2 PHOTO_SIZE = vec2(0.18, 0.8);

void main() {
  // 0.8 cells a second: the 10 s loop is 8 cells, so time 10 reads time 0.
  float n = noiseWrapped(vec2(uv.y * 14.0, time * 0.8), 8.0);
  float front = reveal * 1.3 - 0.15;
  float d = uv.x - front + (n - 0.5) * 0.1;
  float shown = 1.0 - smoothstep(-0.006, 0.006, d);
  float near = exp(-abs(d) * 25.0) * (1.0 - step(1.0, reveal));
  vec2 p = uv + vec2(-0.03 * near, (n - 0.5) * 0.12 * near);

  float block = noise(floor(uv * resolution / 6.0) * 0.37);
  float kept = step(swap, block * 0.98 + 0.01);

  vec3 m = texture(nameTex, p).rgb;
  float pulse = 0.85 + 0.15 * sin(time * TAU / 2.5);

  // The image in its box at the right; the texture is premultiplied.
  vec2 q = (p - PHOTO_AT) / PHOTO_SIZE;
  float inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  vec4 col = texture(photoTex, q) * inside * photo;

  col = over(vec4(accent, 1.0) * min(1.0, m.b * 2.0 * glow * pulse), col);
  col = over(vec4(0.0, 0.0, 0.0, 1.0) * m.g, col);
  col = over(vec4(m.r), col);
  col = over(texture(titleTex, p), col);
  fragColor = col * kept * shown;
}
`;
