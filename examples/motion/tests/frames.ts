import { mount } from 'taktful/testing';
import type { Page } from '@playwright/test';

/** Stand-in for the video feed. */
export const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

/**
 * The graphic in non-real time, played at 0: a frame at any time of the
 * take, and on air with its loop at a time that is always the same, so a
 * screenshot is stable while the loop keeps moving in real time.
 */
export async function played(page: Page, id: string, data?: object) {
  const g = await mount(page, id, { renderType: 'non-realtime', data });
  await backdrop(page);
  await g.schedule([
    { timestamp: 0, action: { type: 'playAction', params: {} } },
  ]);
  return g;
}
