import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ografThumbnail, readManifest } from 'taktful/testing';
import { expect, test } from '@playwright/test';

const ids = ['stage', 'breakaway', 'climb'];
for (const id of ids) {
  ografThumbnail(test, id, {
    background: '#587480',
    show:
      id === 'breakaway'
        ? (g) => g.play({ goto: 1, skipAnimation: true })
        : undefined,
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
