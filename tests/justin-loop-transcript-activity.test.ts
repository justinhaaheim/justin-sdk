/**
 * The REAL transcript probe (home-base-ttjq8, D1, acceptance criterion 6),
 * against a temporary projects root (`JUSTIN_THREADS_TRANSCRIPTS_ROOT`) and a
 * temporary transcript cache (`XDG_CACHE_HOME`), so nothing here reads or
 * writes a real transcript or the real cache.
 *
 * The runner's own tests drive the loop with a scripted probe; these pin what
 * the probe itself answers for the transcript shapes the design names.
 */

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  locateTranscript,
  readSessionActivity,
} from '../src/justin-loop/transcript-activity';
import {TRANSCRIPT_CACHE_KNOB} from '../src/thread/transcript-cache';
import {projectDirSlug} from '../src/thread/transcript-messages';

let dir = '';
let root = '';
let env: Record<string, string> = {};
let saved: {cache: string | undefined; xdg: string | undefined} = {
  cache: undefined,
  xdg: undefined,
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'loop-transcript-activity-'));
  root = join(dir, 'projects');
  mkdirSync(root, {recursive: true});
  env = {JUSTIN_THREADS_TRANSCRIPTS_ROOT: root};
  saved = {
    cache: process.env[TRANSCRIPT_CACHE_KNOB],
    xdg: process.env.XDG_CACHE_HOME,
  };
  // The cache reads process.env; point it at a temporary directory, on.
  process.env.XDG_CACHE_HOME = join(dir, 'cache');
  delete process.env[TRANSCRIPT_CACHE_KNOB];
});

afterAll(() => {
  if (saved.xdg == null) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = saved.xdg;
  if (saved.cache == null) delete process.env[TRANSCRIPT_CACHE_KNOB];
  else process.env[TRANSCRIPT_CACHE_KNOB] = saved.cache;
  rmSync(dir, {force: true, recursive: true});
});

const CWD = '/Users/someone/Dev/life';
const T = (minute: number): string =>
  new Date(Date.UTC(2026, 11, 5, 17, minute, 0)).toISOString();
const NOW = Date.UTC(2026, 11, 5, 18, 0, 0);

// ── Records, as Claude Code writes them (only the fields the readers use) ──

const rec = {
  awaySummary: (at: string) => ({
    subtype: 'away_summary',
    timestamp: at,
    type: 'system',
  }),
  handback: (at: string) => ({
    message: {
      content: [
        {id: 'h1', input: {}, name: 'SubagentHandback', type: 'tool_use'},
      ],
      role: 'assistant',
    },
    timestamp: at,
    type: 'assistant',
  }),
  handbackResult: (at: string) => ({
    message: {
      content: [{content: 'ok', tool_use_id: 'h1', type: 'tool_result'}],
      role: 'user',
    },
    timestamp: at,
    toolUseResult: 'ok',
    type: 'user',
  }),
  lastPrompt: () => ({lastPrompt: 'x', type: 'last-prompt'}),
  prompt: (at: string) => ({
    message: {content: 'please do the thing', role: 'user'},
    timestamp: at,
    type: 'user',
  }),
  queue: (at: string) => ({
    operation: 'enqueue',
    timestamp: at,
    type: 'queue-operation',
  }),
  reply: (at: string) => ({
    message: {
      content: [{text: 'done', type: 'text'}],
      role: 'assistant',
      stop_reason: 'end_turn',
    },
    timestamp: at,
    type: 'assistant',
  }),
  toolCall: (at: string, id = 't1') => ({
    message: {
      content: [{id, input: {command: 'ls'}, name: 'Bash', type: 'tool_use'}],
      role: 'assistant',
    },
    timestamp: at,
    type: 'assistant',
  }),
  turnEnd: (at: string) => ({
    durationMs: 1000,
    subtype: 'turn_duration',
    timestamp: at,
    type: 'system',
  }),
};

function sidechain(record: object): object {
  return {...record, isSidechain: true};
}

let sessions = 0;
/** A fresh session id per test, so no test sees another's files. */
function newSessionId(): string {
  sessions++;
  return `0000000${sessions}-439b-46d7-803a-3f9cb228b890`;
}

function writeJsonl(path: string, records: object[]): void {
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/** The main transcript where a session started in CWD writes it. */
function writeMain(
  id: string,
  records: object[],
  projectDir = projectDirSlug(CWD),
): string {
  const folder = join(root, projectDir);
  mkdirSync(folder, {recursive: true});
  const path = join(folder, `${id}.jsonl`);
  writeJsonl(path, records);
  return path;
}

function writeSubagent(mainPath: string, agent: string, records: object[]) {
  const folder = join(mainPath.replace(/\.jsonl$/, ''), 'subagents');
  mkdirSync(folder, {recursive: true});
  writeJsonl(join(folder, `agent-${agent}.jsonl`), records.map(sidechain));
}

function probe(id: string | null) {
  return readSessionActivity(CWD, id, {env, now: NOW});
}

/** A main transcript whose one turn ended at minute 10. */
function endedTurn(): object[] {
  return [
    rec.prompt(T(1)),
    rec.toolCall(T(2)),
    rec.reply(T(9)),
    rec.turnEnd(T(10)),
  ];
}

describe('the real transcript probe (home-base-ttjq8, AC6)', () => {
  test('ACTIVE, with that record’s time, for a main turn in flight', () => {
    const id = newSessionId();
    writeMain(id, [rec.prompt(T(1)), rec.toolCall(T(14))]);
    expect(probe(id)).toEqual({
      at: Date.parse(T(14)),
      kind: 'active',
      source: 'main',
    });
  });

  test('IDLE for an ended turn, even when only idle records follow it', () => {
    // An idle session keeps writing these (pkg CLAUDE.md, Gotchas). Each is
    // younger than the stop mark, which is why file mtime is not the signal.
    const id = newSessionId();
    writeMain(id, [
      ...endedTurn(),
      rec.queue(T(30)),
      rec.lastPrompt(),
      rec.awaySummary(T(45)),
      rec.queue(T(59)),
    ]);
    expect(probe(id)).toEqual({at: Date.parse(T(10)), kind: 'idle'});
  });

  test('ACTIVE for an ended main turn plus a subagent in flight', () => {
    // The 2026-12-05 session's shape: a background subagent ran while its
    // parent's turn had ended. Every subagent record is isSidechain: true,
    // which the main transcript's walk skips; the helper reader does not.
    const id = newSessionId();
    const main = writeMain(id, endedTurn());
    writeSubagent(main, 'a1', [rec.prompt(T(11)), rec.toolCall(T(52))]);
    expect(probe(id)).toEqual({
      at: Date.parse(T(52)),
      kind: 'active',
      source: 'subagent',
    });
  });

  test('the NEWEST activity wins between the main turn and a subagent', () => {
    const id = newSessionId();
    const main = writeMain(id, [rec.prompt(T(1)), rec.toolCall(T(40))]);
    writeSubagent(main, 'a1', [rec.prompt(T(2)), rec.toolCall(T(20))]);
    expect(probe(id)).toEqual({
      at: Date.parse(T(40)),
      kind: 'active',
      source: 'main',
    });
  });

  test('a subagent that HANDED BACK does not count: the session is idle', () => {
    // The existing definition (session-status.ts recentHelpers): a helper
    // keeps its session working only while it is in flight.
    const id = newSessionId();
    const main = writeMain(id, endedTurn());
    writeSubagent(main, 'a1', [
      rec.prompt(T(3)),
      rec.toolCall(T(4)),
      rec.handback(T(8)),
      rec.handbackResult(T(8)),
    ]);
    expect(probe(id)).toEqual({at: Date.parse(T(10)), kind: 'idle'});
  });

  test('UNAVAILABLE, naming why, for a missing transcript', () => {
    const id = newSessionId();
    const read = probe(id);
    expect(read.kind).toBe('unavailable');
    expect(read.kind === 'unavailable' ? read.reason : '').toContain(
      `no transcript ${id}.jsonl under ${root}`,
    );
  });

  test('UNAVAILABLE, naming why, for a null full session id', () => {
    const read = probe(null);
    expect(read.kind).toBe('unavailable');
    expect(read.kind === 'unavailable' ? read.reason : '').toContain(
      'full session id was never read',
    );
  });

  test('UNAVAILABLE when the projects root cannot be read: never idle', () => {
    const read = readSessionActivity(CWD, newSessionId(), {
      env: {JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(dir, 'no-such-root')},
      now: NOW,
    });
    expect(read.kind).toBe('unavailable');
    expect(read.kind === 'unavailable' ? read.reason : '').toContain(
      'could not search for its transcript',
    );
  });

  test('F1: a THROW inside the probe is unavailable naming it, never a throw into the runner', () => {
    // An env whose every read throws: the first thing the probe does with it
    // (transcriptsRoot) throws from inside the probe's body. In production a
    // throw could come from the cache's file I/O or a reader; any of them
    // would otherwise reject watchSession and end the whole run.
    const throwingEnv = new Proxy<Record<string, string | undefined>>(
      {},
      {
        get: () => {
          throw new Error('env read exploded');
        },
      },
    );
    const read = readSessionActivity(CWD, newSessionId(), {
      env: throwingEnv,
      now: NOW,
    });
    expect(read).toEqual({
      kind: 'unavailable',
      reason: 'the transcript probe threw: env read exploded',
    });
  });

  test('a transcript under another project directory is found by the scan', () => {
    const id = newSessionId();
    const path = writeMain(
      id,
      [rec.prompt(T(1)), rec.toolCall(T(14))],
      '-somewhere-else',
    );
    expect(locateTranscript(CWD, id, env)).toEqual({kind: 'found', path});
    expect(probe(id).kind).toBe('active');
  });
});
