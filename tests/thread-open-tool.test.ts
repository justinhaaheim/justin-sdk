/**
 * home-base-5igc3.123.1 A1: the one detector of an open main-chain tool call,
 * on invented transcripts of the measured shape (tests/pop-up-transcript.ts).
 */
import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {appendFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  cachedOpenToolUse,
  resetTranscriptCacheMemory,
} from '../src/thread/transcript-cache';
import {
  endingFoldOfBytes,
  MAX_OPEN_TOOLS,
  openToolOfFold,
  readOpenToolUse,
} from '../src/thread/transcript-ending';
import {
  askUserQuestion,
  jsonl,
  POP_UP_QUESTION,
  POP_UP_TOOL_ID,
  popUpTranscript,
  stopMark,
  toolResult,
  toolUse,
  userPrompt,
} from './pop-up-transcript';

const START = '2026-12-21T18:30:00.000Z';
const ASKED = '2026-12-21T18:34:34.000Z';
const AFTER = '2026-12-21T19:43:00.000Z';

function detect(lines: Record<string, unknown>[]) {
  return openToolOfFold(endingFoldOfBytes(Buffer.from(jsonl(lines))));
}

describe('openToolOfFold', () => {
  test('[NC-O1] the measured shape: an AskUserQuestion with no result, then only queue and metadata records, is open with its questions', () => {
    expect(detect(popUpTranscript(START, ASKED, AFTER))).toEqual({
      kind: 'open',
      tool: {
        at: ASKED,
        id: POP_UP_TOOL_ID,
        name: 'AskUserQuestion',
        questions: [
          {
            header: POP_UP_QUESTION.header,
            multiSelect: false,
            options: ['Brass', 'Paper'],
            question: POP_UP_QUESTION.question,
          },
        ],
      },
    });
  });

  test('[NC-O2] an answered AskUserQuestion (its tool_result follows) is not open', () => {
    expect(
      detect([
        ...popUpTranscript(START, ASKED, AFTER),
        toolResult(AFTER, POP_UP_TOOL_ID, 'Brass'),
      ]),
    ).toEqual({kind: 'none'});
  });

  test('a sidechain (subagent) AskUserQuestion never counts', () => {
    expect(
      detect([
        userPrompt(START, 'Go.'),
        askUserQuestion(ASKED, 'toolu_side', true),
      ]),
    ).toEqual({kind: 'none'});
  });

  test('the newest open call wins, and an answered newer one leaves the older open', () => {
    const lines = [
      userPrompt(START, 'Go.'),
      askUserQuestion(ASKED, 'toolu_a'),
      toolUse(ASKED, 'toolu_b', 'Bash', {command: 'true'}),
    ];
    const both = detect(lines);
    expect(both.kind === 'open' ? both.tool.name : null).toBe('Bash');
    expect(both.kind === 'open' ? both.tool.questions : 'x').toBeNull();
    const older = detect([...lines, toolResult(AFTER, 'toolu_b')]);
    expect(older.kind === 'open' ? older.tool.id : null).toBe('toolu_a');
  });

  test('a stop mark and a new prompt of his end every open call', () => {
    const open = [userPrompt(START, 'Go.'), askUserQuestion(ASKED)];
    expect(detect([...open, stopMark(AFTER)])).toEqual({kind: 'none'});
    expect(detect([...open, userPrompt(AFTER, 'Never mind.')])).toEqual({
      kind: 'none',
    });
  });

  test('an AskUserQuestion whose input is not of the measured shape is open with questions null', () => {
    const read = detect([
      userPrompt(START, 'Go.'),
      toolUse(ASKED, 'toolu_c', 'AskUserQuestion', {questions: 'not a list'}),
    ]);
    expect(read.kind === 'open' ? read.tool.questions : 'x').toBeNull();
  });

  test('more open calls than the walk keeps, every kept one answered, is unknown, never none', () => {
    const lines: Record<string, unknown>[] = [userPrompt(START, 'Go.')];
    for (let index = 0; index <= MAX_OPEN_TOOLS; index += 1) {
      lines.push(toolUse(ASKED, `toolu_${index}`, 'Read', {}));
    }
    for (let index = 1; index <= MAX_OPEN_TOOLS; index += 1) {
      lines.push(toolResult(AFTER, `toolu_${index}`));
    }
    expect(detect(lines).kind).toBe('unknown');
  });
});

describe('readOpenToolUse and the transcript cache', () => {
  let dir: string;
  let savedCache: string | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'open-tool-'));
    savedCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = join(dir, 'cache');
    resetTranscriptCacheMemory();
  });
  afterEach(() => {
    if (savedCache == null) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedCache;
    resetTranscriptCacheMemory();
    rmSync(dir, {force: true, recursive: true});
  });

  test('a file that cannot be read is unknown naming why, never none', () => {
    const read = readOpenToolUse(join(dir, 'missing.jsonl'));
    expect(read.kind).toBe('unknown');
  });

  test('the cache gives what the full read gives, and a grown file is folded to its new answer', () => {
    const path = join(dir, 'aaaaaaaa-0000-4000-8000-000000000001.jsonl');
    writeFileSync(path, jsonl(popUpTranscript(START, ASKED, AFTER)));
    expect(cachedOpenToolUse(path)).toEqual(readOpenToolUse(path));
    expect(cachedOpenToolUse(path)?.kind).toBe('open');
    appendFileSync(path, jsonl([toolResult(AFTER, POP_UP_TOOL_ID, 'Paper')]));
    expect(cachedOpenToolUse(path)).toEqual({kind: 'none'});
    expect(readOpenToolUse(path)).toEqual({kind: 'none'});
  });
});
