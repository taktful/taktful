import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { imageSize, type ImageFormat } from './image-size.ts';

/** `thumbnail.<ext>`, or `thumbnail-<label>.<ext>` for more than one. */
const THUMBNAIL = /^thumbnail(?:-[^.]+)?\.([^.]+)$/i;

/** The extensions the spec allows (PNG, JPG, GIF, webp), by format. */
const FORMATS: Record<string, ImageFormat> = {
  png: 'png',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  gif: 'gif',
  webp: 'webp',
};

export interface ThumbnailFile {
  /** The file name, e.g. `thumbnail.png`. */
  name: string;
  path: string;
  source: Uint8Array;
  width: number;
  height: number;
}

/**
 * The thumbnails in a graphic's directory, by name, each with its size read
 * from the file. Throws for a file named as a thumbnail that is not an
 * image in a format the spec allows, or whose content is in another format
 * than its extension says: a server would send it with the wrong type.
 */
export function findThumbnails(dir: string): ThumbnailFile[] {
  return (
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && THUMBNAIL.test(entry.name))
      .map((entry) => entry.name)
      // Node lists a directory sorted already, but by the locale (alphasort),
      // and Windows by its own rules: sort for the same order everywhere.
      .sort()
      .map((name) => {
        const ext = THUMBNAIL.exec(name)![1]!.toLowerCase();
        const expected = FORMATS[ext];
        if (!expected) {
          throw new Error(
            `${name}: a thumbnail is PNG, JPEG, GIF or WebP (.png, .jpg, .jpeg, .gif, .webp)`
          );
        }
        const path = join(dir, name);
        const source = new Uint8Array(readFileSync(path));
        const size = imageSize(source);
        if (!size) {
          throw new Error(
            `${name}: not a ${expected.toUpperCase()} image, or one cut short`
          );
        }
        if (size.format !== expected) {
          throw new Error(
            `${name}: a ${size.format.toUpperCase()} image named .${ext}`
          );
        }
        return { name, path, source, width: size.width, height: size.height };
      })
  );
}
