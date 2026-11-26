import { expect, test } from '@playwright/test';
import { gsap } from 'gsap';
import { cssLinearEase } from '../../core/src/css-ease.ts';

// Chromium takes cssLinearEase's linear() strings as an easing in
// element.animate() (it throws a TypeError at one it cannot parse), and
// eases with them as GSAP does, to within their 0.5 % and a pixel's
// rounding.

test('Chromium eases element.animate() with the linear() strings', async ({
  page,
}) => {
  await page.setContent('<div id="box"></div>');
  const names = Object.keys(cssLinearEase) as (keyof typeof cssLinearEase)[];
  const at = [0.05, 0.25, 0.5, 0.75, 0.95];
  const seen = await page.evaluate(
    ({ eases, at }) => {
      const box = document.getElementById('box')!;
      return eases.map((easing) => {
        const animation = box.animate(
          [{ translate: '0px' }, { translate: '1000px' }],
          { duration: 1000, easing, fill: 'both' }
        );
        animation.pause();
        const xs = at.map((p) => {
          animation.currentTime = p * 1000;
          return parseFloat(getComputedStyle(box).translate) / 1000;
        });
        animation.cancel();
        return xs;
      });
    },
    { eases: names.map((n) => cssLinearEase[n]), at }
  );
  names.forEach((name, i) => {
    const ease = gsap.parseEase(name);
    at.forEach((p, j) => {
      expect(Math.abs(seen[i]![j]! - ease(p)), `${name} at ${p}`).toBeLessThan(
        0.006
      );
    });
  });
});
