import { ografElement } from '@taktful/core';
import descriptor from './manifest.ts';

export default ografElement(descriptor, {
  styles: '.banner { position: absolute; bottom: 54px; left: 96px; }',
  url: import.meta.url,
  setup(graphic) {
    const banner = document.createElement('div');
    banner.className = 'banner';
    graphic.stage.append(banner);
    return {
      render(data) {
        banner.textContent = data.text;
      },
    };
  },
});
