/** The most characters of a user name the graphic shows. */
const USER_NAME_MAX_LENGTH = 12;
const ELLIPSIS = '…';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Shorten a user name for display, so a long one cannot push the message
 * aside. A longer name keeps its first characters and ends in an ellipsis,
 * which counts as one of them.
 */
export function displayUserName(
  name: string,
  max = USER_NAME_MAX_LENGTH
): string {
  const chars = Array.from(segmenter.segment(name), (s) => s.segment);
  if (chars.length <= max) return name;
  return (
    chars
      .slice(0, max - 1)
      .join('')
      .trimEnd() + ELLIPSIS
  );
}
