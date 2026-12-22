/**
 * The on-disk background-ledger cache (home-base-5igc3.103.2): a second read
 * folds only the appended bytes; a shrunk, replaced or changed file is read
 * from the start, and the answer always equals a full read. Invented
 * transcripts in a temporary folder only; the cache folder is a temporary
 * XDG_CACHE_HOME. The `[NC-L10]` test is the one home-base's
 * `bun run test:triage-live:controls` must see fail when the identity check
 * is removed.
 */
import {describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  LEDGER_PREFIX_BYTES,
  ledgerEntryPath,
  readBackgroundLedgerCached,
} from '../src/thread/background-ledger-cache';
import {emptyLedger, foldLedgerLine} from '../src/thread/handoff-predecessor';

const shellLaunch = (id: string, at: string): string =>
  JSON.stringify({
    message: {
      content: [
        {
          content: `Command running in background with ID: ${id}.`,
          tool_use_id: `toolu_${id}`,
          type: 'tool_result',
        },
      ],
    },
    timestamp: at,
    toolUseResult: {backgroundTaskId: id, interrupted: false},
    type: 'user',
  });

const agentLaunch = (id: string, at: string): string =>
  JSON.stringify({
    message: {
      content: [{content: 'Async agent launched.', type: 'tool_result'}],
    },
    timestamp: at,
    toolUseResult: {agentId: id, isAsync: true, status: 'async_launched'},
    type: 'user',
  });

const notified = (id: string, status: string, at: string): string =>
  JSON.stringify({
    message: {
      content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>`,
      role: 'user',
    },
    timestamp: at,
    type: 'user',
  });

/** A line of `length` bytes that the ledger ignores. */
function filler(length: number): string {
  const head = '{"type":"assistant","pad":"';
  const tail = '"}';
  return `${head}${'x'.repeat(Math.max(0, length - head.length - tail.length))}${tail}`;
}

function world(): {env: Record<string, string>; file: string} {
  const root = mkdtempSync(join(tmpdir(), 'ledger-cache-'));
  return {
    env: {XDG_CACHE_HOME: join(root, 'cache')},
    file: join(root, 'session.jsonl'),
  };
}

/** The ledger of a full, uncached fold of `text`. */
function fullFold(text: string): {
  running: string[];
  tasks: number;
  unreadable: number;
} {
  const ledger = emptyLedger();
  for (const line of text.split('\n')) {
    if (line.trim() !== '') foldLedgerLine(ledger, line);
  }
  const tasks = [...ledger.tasks.values()];
  return {
    running: tasks.filter((task) => task.ended == null).map((task) => task.id),
    tasks: tasks.length,
    unreadable: ledger.unreadable.length,
  };
}

function summary(read: ReturnType<typeof readBackgroundLedgerCached>): {
  running: string[];
  tasks: number;
  unreadable: number;
} {
  if (read.kind !== 'read') throw new Error(`failed: ${read.reason}`);
  return {
    running: read.tasks
      .filter((task) => task.ended == null)
      .map((task) => task.id),
    tasks: read.tasks.length,
    unreadable: read.unreadable.length,
  };
}

describe('readBackgroundLedgerCached', () => {
  test('a second read folds only the appended bytes, and agrees with a full read', () => {
    const {env, file} = world();
    const first = `${[shellLaunch('s1', '2026-12-19T10:00:00.000Z'), agentLaunch('a1', '2026-12-19T10:01:00.000Z')].join('\n')}\n`;
    writeFileSync(file, first);
    const one = readBackgroundLedgerCached(file, env);
    expect(one.kind).toBe('read');
    if (one.kind !== 'read') return;
    expect(one.use).toEqual({
      from: 0,
      rejected: null,
      to: Buffer.byteLength(first),
      written: true,
    });
    expect(summary(one).running).toEqual(['s1', 'a1']);

    const more = `${notified('s1', 'completed', '2026-12-19T10:05:00.000Z')}\n`;
    appendFileSync(file, more);
    const two = readBackgroundLedgerCached(file, env);
    if (two.kind !== 'read') throw new Error('failed');
    // Only the appended bytes were read.
    expect(two.use.from).toBe(Buffer.byteLength(first));
    expect(two.use.to).toBe(Buffer.byteLength(first + more));
    expect(two.use.rejected).toBeNull();
    expect(summary(two)).toEqual(fullFold(readFileSync(file, 'utf8')));
    expect(summary(two).running).toEqual(['a1']);
  });

  test('an unreadable launch keeps its time through the cache, and an entry of the old string shape is not used (home-base-5igc3.103.9 F10)', () => {
    const {env, file} = world();
    const broken =
      '{"timestamp":"2026-12-19T09:00:00.000Z","toolUseResult":{"backgroundTaskId":"bb1"\n';
    writeFileSync(file, broken);
    const one = readBackgroundLedgerCached(file, env);
    if (one.kind !== 'read') throw new Error('failed');
    expect(one.unreadable.map((each) => each.at)).toEqual([
      '2026-12-19T09:00:00.000Z',
    ]);
    appendFileSync(file, `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`);
    const two = readBackgroundLedgerCached(file, env);
    if (two.kind !== 'read') throw new Error('failed');
    expect(two.use.from).toBe(Buffer.byteLength(broken));
    expect(two.unreadable.map((each) => each.at)).toEqual([
      '2026-12-19T09:00:00.000Z',
    ]);
    // A version-1 shape (bare strings) at this version's path is refused, never read as times.
    const entry = JSON.parse(
      readFileSync(ledgerEntryPath(env, file), 'utf8'),
    ) as Record<string, unknown>;
    writeFileSync(
      ledgerEntryPath(env, file),
      JSON.stringify({...entry, unreadable: ['a launch-shaped line']}),
    );
    const three = readBackgroundLedgerCached(file, env);
    if (three.kind !== 'read') throw new Error('failed');
    expect(three.use.rejected).toBe(
      'the cache entry is not of this version or shape',
    );
    expect(three.unreadable.map((each) => each.at)).toEqual([
      '2026-12-19T09:00:00.000Z',
    ]);
  });

  test('a partial last line is left for the next read', () => {
    const {env, file} = world();
    const whole = `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`;
    const partial = notified('s1', 'completed', '2026-12-19T10:05:00.000Z');
    writeFileSync(file, whole + partial.slice(0, 40));
    const one = readBackgroundLedgerCached(file, env);
    if (one.kind !== 'read') throw new Error('failed');
    expect(one.use.to).toBe(Buffer.byteLength(whole));
    expect(summary(one).running).toEqual(['s1']);
    appendFileSync(file, `${partial.slice(40)}\n`);
    const two = readBackgroundLedgerCached(file, env);
    if (two.kind !== 'read') throw new Error('failed');
    expect(two.use.from).toBe(Buffer.byteLength(whole));
    expect(summary(two).running).toEqual([]);
  });

  test('a file that shrank is read from the start', () => {
    const {env, file} = world();
    const keep = `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`;
    writeFileSync(
      file,
      `${keep}${notified('s1', 'completed', '2026-12-19T10:05:00.000Z')}\n`,
    );
    const one = readBackgroundLedgerCached(file, env);
    expect(summary(one).running).toEqual([]);
    truncateSync(file, Buffer.byteLength(keep));
    const two = readBackgroundLedgerCached(file, env);
    if (two.kind !== 'read') throw new Error('failed');
    expect(two.use.from).toBe(0);
    expect(two.use.rejected).toBe('the file shrank');
    expect(summary(two)).toEqual(fullFold(keep));
    expect(summary(two).running).toEqual(['s1']);
  });

  test('[NC-L10] a replaced file (another inode) is read from the start, even with the same start and length', () => {
    const {env, file} = world();
    // Both versions share their first LEDGER_PREFIX_BYTES bytes and the
    // offset of their last newline; only a line after the prefix differs.
    const pad = `${filler(LEDGER_PREFIX_BYTES + 100)}\n`;
    const ended = notified('s1', 'completed', '2026-12-19T10:05:00.000Z');
    const other = notified('s9', 'completed', '2026-12-19T10:05:00.000Z');
    expect(Buffer.byteLength(ended)).toBe(Buffer.byteLength(other));
    const launch = `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`;
    const before = `${pad}${launch}${other}\n`;
    const after = `${pad}${launch}${ended}\n`;
    writeFileSync(file, before);
    expect(summary(readBackgroundLedgerCached(file, env)).running).toEqual([
      's1',
    ]);
    const inode = statSync(file).ino;
    const replacement = `${file}.new`;
    writeFileSync(replacement, after);
    renameSync(replacement, file);
    expect(statSync(file).ino).not.toBe(inode);
    expect(statSync(file).size).toBe(Buffer.byteLength(before));
    const read = readBackgroundLedgerCached(file, env);
    if (read.kind !== 'read') throw new Error('failed');
    expect(summary(read)).toEqual(fullFold(after));
    expect(summary(read).running).toEqual([]);
    expect(read.use.from).toBe(0);
  });

  test('a file whose start changed in place is read from the start', () => {
    const {env, file} = world();
    const a = `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`;
    const b = `${shellLaunch('s2', '2026-12-19T10:00:00.000Z')}\n`;
    writeFileSync(file, a);
    readBackgroundLedgerCached(file, env);
    writeFileSync(file, `${b}${a}`);
    const read = readBackgroundLedgerCached(file, env);
    if (read.kind !== 'read') throw new Error('failed');
    expect(read.use.from).toBe(0);
    expect(summary(read).running.sort()).toEqual(['s1', 's2']);
  });

  test('a cache entry that does not parse is ignored, and the file is read whole', () => {
    const {env, file} = world();
    writeFileSync(file, `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`);
    readBackgroundLedgerCached(file, env);
    writeFileSync(ledgerEntryPath(env, file), '{"version": 1, "tasks": "no"}');
    const read = readBackgroundLedgerCached(file, env);
    if (read.kind !== 'read') throw new Error('failed');
    expect(read.use.from).toBe(0);
    expect(read.use.rejected).toMatch(/not of this version or shape/);
    expect(summary(read).running).toEqual(['s1']);
  });

  test('a cache folder that cannot be written is ignored: the answer is the same', () => {
    const {file} = world();
    const blocker = join(mkdtempSync(join(tmpdir(), 'ledger-cache-')), 'f');
    writeFileSync(blocker, 'a file where the cache folder would go');
    writeFileSync(file, `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`);
    const read = readBackgroundLedgerCached(file, {XDG_CACHE_HOME: blocker});
    if (read.kind !== 'read') throw new Error('failed');
    expect(read.use.written).toBe(false);
    expect(summary(read).running).toEqual(['s1']);
  });

  test('the cache knob off reads in full and writes nothing', () => {
    const {env, file} = world();
    writeFileSync(file, `${shellLaunch('s1', '2026-12-19T10:00:00.000Z')}\n`);
    readBackgroundLedgerCached(file, env);
    const read = readBackgroundLedgerCached(file, {
      ...env,
      JUSTIN_THREADS_TRANSCRIPT_CACHE: 'off',
    });
    if (read.kind !== 'read') throw new Error('failed');
    expect(read.use).toMatchObject({from: 0, written: false});
  });

  test('a transcript that cannot be opened is a failed read, never an empty ledger', () => {
    const {env, file} = world();
    const read = readBackgroundLedgerCached(file, env);
    expect(read.kind).toBe('failed');
  });
});
