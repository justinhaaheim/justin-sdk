/**
 * line-reader gives exactly readline's lines (home-base-d6wh6.6 F1). The
 * oracle is `node:readline` itself, with the options `readTranscriptRequests`
 * reads with by default (home-base-d6wh6.8 G1), so a difference in either is a
 * failure here. Every case runs
 * at read sizes from 1 byte up, so every break, `\r\n` pair and multi-byte
 * character is cut by a read boundary somewhere.
 */
import {afterAll, describe, expect, test} from 'bun:test';
import {createReadStream, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

import {forEachLine} from '../src/line-reader';

const dir = mkdtempSync(join(tmpdir(), 'line-reader-'));
afterAll(() => rmSync(dir, {force: true, recursive: true}));

let fileCount = 0;
function fileOf(content: string | Uint8Array): string {
  fileCount += 1;
  const path = join(dir, `case-${fileCount}.jsonl`);
  writeFileSync(path, content);
  return path;
}

async function readlineLines(path: string): Promise<string[]> {
  const lines: string[] = [];
  const reader = createInterface({
    crlfDelay: Infinity,
    input: createReadStream(path, {encoding: 'utf-8'}),
  });
  for await (const line of reader) lines.push(line);
  return lines;
}

async function ourLines(path: string, chunkBytes?: number): Promise<string[]> {
  const lines: string[] = [];
  await forEachLine(path, (line) => lines.push(line), {chunkBytes});
  return lines;
}

const CASES: [string, string][] = [
  ['an empty file', ''],
  ['one line, no break', 'abc'],
  ['one line and a break', 'abc\n'],
  ['only a break', '\n'],
  ['only a carriage return', '\r'],
  ['empty lines between', 'a\n\n\nb\n'],
  ['leading empty lines', '\n\nabc'],
  ['CRLF breaks', 'a\r\nb\r\nc'],
  ['a lone CR is a break', 'a\rb\rc\r'],
  ['CR CR LF', 'a\r\r\nb'],
  ['LF CR', 'a\n\rb'],
  ['CRLF CRLF', '\r\n\r\n'],
  ['multi-byte characters', 'é😀ü\n€\r\n漢字\rx😀'],
  // Bun's readline breaks lines at these too (home-base-d6wh6.7).
  ['line and paragraph separators', 'a b c\n \r d '],
  ['a separator in the text after the last break', 'a\nb c'],
  [
    'JSON lines like a transcript',
    `${JSON.stringify({message: {content: 'é😀 line\\n inside'}, type: 'assistant'})}\n${JSON.stringify({type: 'user'})}\n{"torn":`,
  ],
];

const SIZES = [1, 2, 3, 4, 5, 7, 16, 1 << 20];

describe('the same lines as readline', () => {
  for (const [name, content] of CASES) {
    test(`${name}, at every read size`, async () => {
      const path = fileOf(content);
      const expected = await readlineLines(path);
      for (const size of SIZES) {
        expect({lines: await ourLines(path, size), size}).toEqual({
          lines: expected,
          size,
        });
      }
    });
  }

  test('a CRLF cut exactly between its two bytes is one break', async () => {
    // 'ab\r' fills the first 3-byte read, '\n' starts the next.
    const path = fileOf('ab\r\ncd');
    expect(await ourLines(path, 3)).toEqual(['ab', 'cd']);
    expect(await readlineLines(path)).toEqual(['ab', 'cd']);
  });

  test('a four-byte character cut by every read boundary decodes whole', async () => {
    const path = fileOf('x😀y\n😀\n');
    for (const size of [1, 2, 3, 4, 5]) {
      expect(await ourLines(path, size)).toEqual(['x😀y', '😀']);
    }
  });

  test('random text of breaks and characters, 300 files', async () => {
    // A fixed seed: the same 300 files every run.
    let seed = 20261205;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const alphabet = [
      'a',
      'b',
      '\n',
      '\r',
      '\r\n',
      'é',
      '😀',
      ' ',
      '{',
      ' ',
      ' ',
    ];
    for (let round = 0; round < 300; round += 1) {
      const length = Math.floor(next() * 40);
      let content = '';
      for (let at = 0; at < length; at += 1) {
        content += alphabet[Math.floor(next() * alphabet.length)] ?? '';
      }
      const path = fileOf(content);
      const expected = await readlineLines(path);
      const size = 1 + Math.floor(next() * 9);
      expect({content, lines: await ourLines(path, size)}).toEqual({
        content,
        lines: expected,
      });
    }
  });
});

describe('failures are failures', () => {
  test('a missing file rejects, as readline’s stream does', async () => {
    let error: unknown = null;
    try {
      await ourLines(join(dir, 'no-such-file.jsonl'));
    } catch (caught) {
      error = caught;
    }
    expect(String(error)).toContain('ENOENT');
  });

  test('a read size below 1 is refused', async () => {
    const path = fileOf('a\n');
    let error: unknown = null;
    try {
      await ourLines(path, 0);
    } catch (caught) {
      error = caught;
    }
    expect(String(error)).toContain('chunkBytes must be a whole number');
  });
});
