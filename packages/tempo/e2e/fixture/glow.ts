/**
 * The effect the prototype measures: a name with an outline and a glow, a
 * title, a shape and an image, revealed by a wipe whose noisy edge distorts
 * what it passes, and dissolved by `swap` for a text change. The same
 * effect as examples/news/src/lower-third-glsl/effect.ts, with the shape and
 * the image added, so every kind of input is drawn.
 */
export const GLOW = `
uniform sampler2D nameTex;
uniform sampler2D titleTex;
uniform sampler2D shapeTex;
uniform sampler2D photoTex;
uniform float reveal;
uniform float glow; // @control 0..1 Glow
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

vec4 over(vec4 top, vec4 bottom) {
  return top + bottom * (1.0 - top.a);
}

const float TAU = 6.2831853;

void main() {
  vec2 px = 1.0 / resolution;
  // The wipe: its front moves from left to right with reveal, its edge
  // noisy, and what is near it is pushed and bent.
  float n = noise(vec2(uv.y * 18.0, time * 0.8));
  float front = reveal * 1.3 - 0.15;
  float d = uv.x - front + (n - 0.5) * 0.1;
  float shown = 1.0 - smoothstep(-0.006, 0.006, d);
  float near = exp(-abs(d) * 25.0) * (1.0 - step(1.0, reveal));
  vec2 p = uv + vec2(-0.03 * near, (n - 0.5) * 0.06 * near);

  // A text change dissolves in blocks.
  float block = noise(floor(uv * resolution / 6.0) * 0.37);
  float kept = step(swap, block * 0.98 + 0.01);

  vec4 name = texture(nameTex, p);
  float outline = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * TAU / 8.0;
    outline = max(outline, texture(nameTex, p + vec2(cos(a), sin(a)) * px * 4.0).a);
  }
  float halo = 0.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * TAU / 12.0;
    vec2 dir = vec2(cos(a), sin(a)) * px;
    halo += texture(nameTex, p + dir * 10.0).a + texture(nameTex, p + dir * 20.0).a;
  }
  halo /= 24.0;
  float pulse = 0.85 + 0.15 * sin(time * TAU / 2.5);

  vec4 col = vec4(0.0);
  col = over(vec4(accent, 1.0) * halo * glow * pulse, col);
  col = over(vec4(0.0, 0.0, 0.0, 1.0) * outline, col);
  col = over(name, col);
  col *= kept;
  col = over(texture(titleTex, p) * kept, col);
  col = over(texture(shapeTex, p) * vec4(accent, 1.0), col);
  col = over(texture(photoTex, p), col);
  fragColor = col * shown;
}
`;

/**
 * The same look with the outline and the glow made when the name is
 * rasterised (textMaskTexture: red fill, green outline, blue glow), so the
 * name costs one sample per pixel.
 */
export const GLOW_FAST = `
uniform sampler2D nameTex;
uniform sampler2D titleTex;
uniform sampler2D shapeTex;
uniform sampler2D photoTex;
uniform float reveal;
uniform float glow; // @control 0..1 Glow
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

vec4 over(vec4 top, vec4 bottom) {
  return top + bottom * (1.0 - top.a);
}

const float TAU = 6.2831853;

void main() {
  float n = noise(vec2(uv.y * 18.0, time * 0.8));
  float front = reveal * 1.3 - 0.15;
  float d = uv.x - front + (n - 0.5) * 0.1;
  float shown = 1.0 - smoothstep(-0.006, 0.006, d);
  float near = exp(-abs(d) * 25.0) * (1.0 - step(1.0, reveal));
  vec2 p = uv + vec2(-0.03 * near, (n - 0.5) * 0.06 * near);

  float block = noise(floor(uv * resolution / 6.0) * 0.37);
  float kept = step(swap, block * 0.98 + 0.01);

  vec3 m = texture(nameTex, p).rgb;
  float pulse = 0.85 + 0.15 * sin(time * TAU / 2.5);

  vec4 col = vec4(accent, 1.0) * m.b * glow * pulse;
  col = over(vec4(0.0, 0.0, 0.0, 1.0) * m.g, col);
  col = over(vec4(m.r), col);
  col *= kept;
  col = over(texture(titleTex, p) * kept, col);
  col = over(texture(shapeTex, p) * vec4(accent, 1.0), col);
  col = over(texture(photoTex, p), col);
  fragColor = col * shown;
}
`;
