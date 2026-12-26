import { ografElement } from '@taktful/core';
import descriptor from './manifest.ts';

export default ografElement(descriptor, {
  styles: '.photo { position: absolute; top: 96px; left: 96px; width: 640px; }',
  url: import.meta.url,
  setup(graphic) {
    const img = document.createElement('img');
    img.className = 'photo';
    graphic.stage.append(img);
    return {
      render(data) {
        const { url, alt } = data.picture;
        if (url) img.src = url;
        else img.removeAttribute('src');
        img.alt = alt;
        img.style.boxShadow = data.rings
          .map(({ colour }, i) => `0 0 0 ${8 * (i + 1)}px ${colour}`)
          .join();
      },
    };
  },
});
