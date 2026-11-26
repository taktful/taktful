import { timeline } from '@taktful/tempo';
import { collectRefs, html } from '@taktful/html';

export default function (stage: HTMLElement) {
  const root = html`
    <div class="rows">
      <div data-ref="plate" class="plate">Breaking news</div>
      <div data-ref="title" class="headline">Storm closes the bridge</div>
    </div>
  `;
  stage.append(root);
  // One element per name, of the type given, or it throws here.
  const { plate, title } = collectRefs(root, {
    plate: HTMLDivElement,
    title: HTMLDivElement,
  });

  return timeline({ defaults: { duration: 500, ease: 'outCubic' } })
    .from(plate, { x: -200, opacity: 0 })
    .from(title, { y: 20, opacity: 0 }, '-=250');
}
