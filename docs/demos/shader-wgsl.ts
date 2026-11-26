import { timeline, type Animation } from '@taktful/tempo';
import { within } from '@taktful/html';
import { createWgslShader } from '@taktful/tempo/shader';
import type { Live } from '../src/harness.ts';

// The glow of shader-uniforms.ts, in WGSL.

export const html = `
  <div class="headline" style="position:absolute;left:64px;top:76px;color:#111">
    Storm closes the bridge
  </div>`;

const FRAGMENT = `
struct Uniforms {
  reveal: f32,
  spot: vec2f,
  tint: vec3f,
}

@fragment
fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  // A plate wiped in from the left, lit by a soft spot (both in uv).
  let plate = step(uv.x, u.reveal);
  let d = (uv - u.spot) * resolution / resolution.y;
  let colour = u.tint * (0.7 + 0.6 * exp(-6.0 * dot(d, d)));
  return vec4f(colour, 1.0) * plate; // premultiplied
}`;

// Made once, as a graphic makes it in its setup. A write before load() has
// the WebGPU device throws, so the module waits for load() before the demo
// runs. Where the browser has no navigator.gpu, or no adapter, the demo says
// so in place of the canvas; any other rejection of load() is shown as it is.
const shader =
  'gpu' in navigator
    ? createWgslShader({
        width: 640,
        height: 140,
        fragment: FRAGMENT,
        uniforms: { reveal: 0, spot: '0.1 0.5', tint: '#ffb000' },
      })
    : null;

const missing = (why: string) => `This demo needs WebGPU: ${why}.`;

const loaded: Promise<string | null> = shader
  ? shader.load().then(
      () => null,
      (e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        // The one rejection that means no WebGPU here.
        return message.startsWith('shader: the page has no WebGPU adapter')
          ? missing('the browser gives no WebGPU adapter')
          : `The shader did not load: ${message}`;
      }
    )
  : Promise.resolve(
      missing(
        isSecureContext
          ? 'this browser has no navigator.gpu'
          : 'the page is not a secure context'
      )
    );

// A browser may leave its WebGPU adapter or device unanswered: after 10 s
// the demo says so, and a later answer counts from the next Rebuild.
let problem = await Promise.race([
  loaded,
  new Promise<string>((done) =>
    setTimeout(() => done(missing('the browser did not answer')), 10_000)
  ),
]);
void loaded.then((answer) => (problem = answer));

export default function (stage: HTMLElement): Animation | Live {
  // problem is set whenever shader is null.
  if (problem !== null || !shader) {
    const note = document.createElement('p');
    note.className = 'note';
    note.style.cssText = 'position:absolute;left:24px;top:24px;margin:0';
    note.textContent = problem;
    stage.replaceChildren(note);
    return {};
  }
  stage.prepend(shader.canvas);
  const headline = within(stage).one('.headline');

  // Uniforms are tweened like any plain object's properties.
  return timeline({ defaults: { duration: 800, ease: 'inOutCubic' } })
    .to(shader, { reveal: 1 })
    .from(headline, { opacity: 0, x: -30, duration: 500 }, '-=300')
    .to(shader, { spot: '0.9 0.5', duration: 1400 })
    .to(shader, { tint: '#3ed6b5' }, '<+=300');
}
