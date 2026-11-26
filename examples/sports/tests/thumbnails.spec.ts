import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ografThumbnail, readManifest } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Written to src/<id>/thumbnail.png when missing; `playwright test -u`
// renders them again. The backdrop stands in for the video feed. The
// countdown is drawn in non-real time, at its play: in real time the clock
// runs between the play and the capture, and the ring ends somewhere else
// each time.
const ids = ['scoreboard', 'countdown', 'goal'];
for (const id of ids) {
  ografThumbnail(test, id, {
    background: '#4a5568',
    renderType: id === 'countdown' ? 'non-realtime' : undefined,
  });
}

test('the manifests list the thumbnails, served from the folder', async ({
  request,
}) => {
  for (const id of ids) {
    const { thumbnails } = readManifest(id);
    expect(thumbnails, id).toEqual([
      {
        file: expect.stringMatching(
          new RegExp(`^assets/${id}-thumbnail-[\\w-]+\\.png$`)
        ),
        resolution: { width: 480, height: 270 },
      },
    ]);
    const response = await request.get(`/${thumbnails![0]!.file}`);
    expect(response.headers()['content-type']).toBe('image/png');
    expect(await response.body()).toEqual(
      readFileSync(resolve(`src/${id}/thumbnail.png`))
    );
  }
});
