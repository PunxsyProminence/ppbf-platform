// A content file saved as plain CSV (not "CSV UTF-8") loads with quotes, dashes
// and accented letters turned into U+FFFD, and nothing says so. This is the one
// check the page and the command line both run, on the raw bytes, before
// anything is validated or written (34A-F1). No Node or DOM import: both sides use it.

const REPLACEMENT = '�';
const MAX_LINES_NAMED = 10;

export interface Utf8Reading {
  text: string;
  /** 1-based lines holding U+FFFD: bytes that are not valid UTF-8, or the character itself. */
  badLines: number[];
}

/** Decodes as UTF-8 (a leading byte order mark is dropped, as it was) and finds the lines that did not survive. */
export function readUtf8(bytes: Uint8Array): Utf8Reading {
  const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: false }).decode(bytes);
  const badLines: number[] = [];
  if (text.includes(REPLACEMENT)) {
    text.split('\n').forEach((line, index) => {
      if (line.includes(REPLACEMENT)) badLines.push(index + 1);
    });
  }
  return { text, badLines };
}

/** The words for a refused file. The page and the command line print this same sentence. */
export function notUtf8Message(fileName: string, badLines: readonly number[]): string {
  const shown = badLines.slice(0, MAX_LINES_NAMED).join(', ');
  const more = badLines.length > MAX_LINES_NAMED ? ` and ${badLines.length - MAX_LINES_NAMED} more` : '';
  return `${fileName} is not saved as UTF-8: quotes, dashes or accented letters would load as "${REPLACEMENT}" (line${badLines.length === 1 ? '' : 's'} ${shown}${more}). `
    + 'Nothing was checked or written. Save it as "CSV UTF-8" and choose it again.';
}
