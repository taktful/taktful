/** The image formats the spec allows for a thumbnail. */
export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';

export interface ImageSize {
  format: ImageFormat;
  width: number;
  height: number;
}

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

/**
 * The format and size in pixels of a PNG, JPEG, GIF or WebP image, read from
 * its header; undefined for anything else, or a header cut short.
 *
 * The size is as stored. A JPEG with an EXIF orientation that turns it is
 * shown with width and height swapped; that is not read.
 */
export function imageSize(bytes: Uint8Array): ImageSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = (format: ImageFormat, width: number, height: number) =>
    width > 0 && height > 0 ? { format, width, height } : undefined;
  const has = (length: number) => bytes.length >= length;

  // PNG: the signature, then the IHDR chunk with width and height.
  if (
    has(24) &&
    ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n' &&
    ascii(bytes, 12, 4) === 'IHDR'
  ) {
    return size('png', view.getUint32(16), view.getUint32(20));
  }

  // GIF: the logical screen size, little-endian.
  if (has(10) && /^GIF8[79]a$/.test(ascii(bytes, 0, 6))) {
    return size('gif', view.getUint16(6, true), view.getUint16(8, true));
  }

  // WebP: a RIFF container with one of three first chunks.
  if (
    has(30) &&
    ascii(bytes, 0, 4) === 'RIFF' &&
    ascii(bytes, 8, 4) === 'WEBP'
  ) {
    const chunk = ascii(bytes, 12, 4);
    // Lossy: a key frame, start code 9d 01 2a, then 14-bit sizes.
    if (
      chunk === 'VP8 ' &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    ) {
      return size(
        'webp',
        view.getUint16(26, true) & 0x3fff,
        view.getUint16(28, true) & 0x3fff
      );
    }
    // Lossless: signature 0x2f, then width - 1 and height - 1 in 14 bits each.
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return size('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    // Extended: canvas width - 1 and height - 1 in 24 bits each.
    if (chunk === 'VP8X') {
      const width = bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16);
      const height = bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16);
      return size('webp', width + 1, height + 1);
    }
    return undefined;
  }

  // JPEG: walk the segments to the first start-of-frame.
  if (has(4) && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 4 <= bytes.length) {
      if (bytes[at] !== 0xff) return undefined;
      const marker = bytes[at + 1]!;
      // Fill bytes before a marker.
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      // Markers without a length: TEM and the restart markers.
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        at += 2;
        continue;
      }
      // End of image, or the scan, before any frame header.
      if (marker === 0xd9 || marker === 0xda) return undefined;
      const length = view.getUint16(at + 2);
      // SOF0 to SOF15, except DHT (c4), JPG (c8) and DAC (cc).
      const frame =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc;
      if (frame) {
        if (at + 9 > bytes.length) return undefined;
        return size('jpeg', view.getUint16(at + 7), view.getUint16(at + 5));
      }
      if (length < 2) return undefined;
      at += 2 + length;
    }
  }
  return undefined;
}
