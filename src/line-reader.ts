/**
 * line-reader — a file's lines exactly as `node:readline` (`crlfDelay:
 * Infinity`) over a UTF-8 `createReadStream` gives them, about four times
 * faster (home-base-d6wh6.6 F1).
 *
 * Measured 2026-12-05 on the 270 transcript files (1.18 GB) that `claude-usage
 * week` reads for one quota window: readline alone took 2.3 s, and a chunked
 * read that splits the lines itself 0.6 s. Readline was three quarters of the
 * whole scan. `readTranscriptRequests` reads with this only when a caller
 * passes `lineReader: 'chunked'`, and only the week chart does; every other
 * caller keeps readline (home-base-d6wh6.8 G1).
 *
 * The same lines, by construction:
 *  - a line ends at `\r\n`, `\n`, a `\r` not followed by `\n`, U+2028 or
 *    U+2029 (`BREAKS`), and a `\r\n` split across two reads is one break, as
 *    readline's `crlfDelay: Infinity` makes it;
 *  - empty lines between breaks are lines; the text after the last break is a
 *    line only when it is not empty;
 *  - bytes are split at the break bytes, which never occur inside a UTF-8
 *    sequence, so a character cut by a read boundary is decoded whole.
 * `line-reader.test.ts` holds this against readline itself, byte for byte, at
 * every read size from 1 byte up.
 */
import {open} from 'node:fs/promises';

const LF = 0x0a;
const CR = 0x0d;
const LF_CODE = 10;
const CR_CODE = 13;

/** One read; a line longer than this is gathered across reads. */
export const DEFAULT_CHUNK_BYTES = 1 << 20;

/**
 * What breaks a line for Bun's readline: `\n`, `\r`, and the Unicode line and
 * paragraph separators, which JSON allows raw inside a string. Measured
 * 2026-12-05: a real subagent transcript with 601 `\n` and no `\r` is 609
 * lines to readline. Kept so the lines stay readline's exactly; that it
 * splits a JSON record is home-base-d6wh6.7.
 */
const BREAKS = ['\n', '\r', ' ', ' '] as const;
const CR_BREAK = 1;

/**
 * Hand each line of `text` that ends in a break to `onLine`, and return the
 * text after the last break. When `skipLeadingLF` is set, a `\n` at the start
 * closes the `\r` the last call ended on.
 */
function emitLines(
  text: string,
  skipLeadingLF: boolean,
  onLine: (line: string) => void,
): string {
  let from = skipLeadingLF && text.charCodeAt(0) === LF_CODE ? 1 : 0;
  // Each is searched again only once passed: a text with no `\r` is scanned
  // for one once, not once per line.
  const at = BREAKS.map((one) => text.indexOf(one, from));
  for (;;) {
    let end = -1;
    let which = -1;
    for (const [index, one] of BREAKS.entries()) {
      let found = at[index] ?? -1;
      if (found !== -1 && found < from) {
        found = text.indexOf(one, from);
        at[index] = found;
      }
      if (found !== -1 && (end === -1 || found < end)) {
        end = found;
        which = index;
      }
    }
    if (end === -1) break;
    onLine(text.slice(from, end));
    from =
      which === CR_BREAK && text.charCodeAt(end + 1) === LF_CODE
        ? end + 2
        : end + 1;
  }
  return text.slice(from);
}

/** Whether a `\n` that starts the next text closes this text's last `\r`. */
function endsWithCR(text: string): boolean {
  return text.length > 0 && text.charCodeAt(text.length - 1) === CR_CODE;
}

/**
 * Hand every line of the file at `path` to `onLine`, in order. Rejects when
 * the file cannot be opened or read, as readline's stream does.
 */
export async function forEachLine(
  path: string,
  onLine: (line: string) => void,
  options: {chunkBytes?: number} = {},
): Promise<void> {
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1) {
    throw new Error(
      `chunkBytes must be a whole number >= 1 (got ${chunkBytes})`,
    );
  }
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(chunkBytes);
    // The bytes after the last break read so far, in pieces: a line longer
    // than one read is joined once, when its break arrives.
    let carry: Buffer[] = [];
    let skipLeadingLF = false;
    for (;;) {
      const {bytesRead} = await handle.read(buffer, 0, chunkBytes, null);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      const last = Math.max(chunk.lastIndexOf(LF), chunk.lastIndexOf(CR));
      if (last === -1) {
        // `buffer` is reused by the next read, so keep a copy.
        carry.push(Buffer.from(chunk));
        continue;
      }
      const head = chunk.subarray(0, last + 1);
      const bytes = carry.length === 0 ? head : Buffer.concat([...carry, head]);
      // `text` ends with `\n` or `\r`, so nothing is left after its last break.
      const text = bytes.toString('utf8');
      emitLines(text, skipLeadingLF, onLine);
      skipLeadingLF = endsWithCR(text);
      carry =
        last + 1 < bytesRead ? [Buffer.from(chunk.subarray(last + 1))] : [];
    }
    if (carry.length > 0) {
      // The end: lines broken by a separator, then what is left, if anything.
      const rest = emitLines(
        Buffer.concat(carry).toString('utf8'),
        skipLeadingLF,
        onLine,
      );
      if (rest.length > 0) onLine(rest);
    }
  } finally {
    await handle.close();
  }
}
