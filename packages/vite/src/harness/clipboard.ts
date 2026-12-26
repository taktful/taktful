export const COPIED = 'Copied';

/** Puts `text` on the clipboard. Gives what to tell the user. */
export async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return COPIED;
  } catch {
    // None on a page served over plain http, but from localhost.
    return 'Not copied: the browser gives this page no clipboard';
  }
}
