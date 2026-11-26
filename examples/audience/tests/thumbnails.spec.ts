import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ografThumbnail, readManifest } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Written to src/<id>/thumbnail.png when missing; `playwright test -u`
// renders them again. The backdrop stands in for the video feed.
const ids = ['chat-message', 'poll-tag', 'poll-result', 'quiz'];
for (const id of ids) {
  ografThumbnail(test, id, {
    background: '#666',
    // The quiz at its last step, with the votes.
    show:
      id === 'quiz'
        ? (g) => g.play({ goto: 2, skipAnimation: true })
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
