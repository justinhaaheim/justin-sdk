/**
 * The status line's file (status-file.ts, home-base-yukaf.6): its shape, the
 * atomic write, and a read that keeps absent, unreadable and read apart
 * (rule 7). End-to-end writes by the capture child and by done/archive are in
 * thread-session-beads.test.ts.
 */
import type {ThreadStatusFile} from '../src/thread/status-file';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {threadsStateDir} from '../src/thread/paths';
import {
  CONTINUES_LABEL_PREFIX,
  HANDOFF_NUMBER_LABEL_PREFIX,
} from '../src/thread/session-bead';
import {
  iterationFromLabels,
  statusAfterClose,
} from '../src/thread/session-status-file';
import {
  parseStatusFile,
  readStatusFile,
  resolveThreadsStateDir,
  statusFilePath,
  writeStatusFile,
} from '../src/thread/status-file';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'thread-status-file-'));
  dirs.push(dir);
  return dir;
}

const STATUS: ThreadStatusFile = {
  archived: false,
  at: '2026-10-18T09:00:00.000Z',
  closedRequests: 3,
  done: false,
  iteration: 25,
  openP0: 0,
  openRequests: 2,
  section: 'stoppedOpen',
  statusWord: 'openWork',
};

describe('status-file.ts', () => {
  test('write then read round-trips the documented shape, and no temp file remains', () => {
    const dir = scratch();
    const write = writeStatusFile(dir, SESSION, STATUS);
    expect(write).toEqual({
      kind: 'written',
      path: join(dir, 'status', `${SESSION}.json`),
    });
    expect(readdirSync(join(dir, 'status'))).toEqual([`${SESSION}.json`]);
    expect(
      Object.keys(
        JSON.parse(
          readFileSync(statusFilePath(dir, SESSION), 'utf8'),
        ) as object,
      ).sort(),
    ).toEqual([
      'archived',
      'at',
      'closedRequests',
      'done',
      'iteration',
      'openP0',
      'openRequests',
      'section',
      'statusWord',
    ]);
    expect(readStatusFile(dir, SESSION)).toEqual({
      kind: 'read',
      path: statusFilePath(dir, SESSION),
      status: STATUS,
    });
  });

  test('a rewrite replaces the file in place', () => {
    const dir = scratch();
    writeStatusFile(dir, SESSION, STATUS);
    writeStatusFile(dir, SESSION, {...STATUS, archived: true});
    expect(readdirSync(join(dir, 'status'))).toEqual([`${SESSION}.json`]);
    const read = readStatusFile(dir, SESSION);
    expect(read.kind === 'read' && read.status.archived).toBe(true);
  });

  test('no file is absent; a bad file, a directory and a bad session id are unreadable', () => {
    const dir = scratch();
    expect(readStatusFile(dir, SESSION).kind).toBe('absent');

    mkdirSync(join(dir, 'status'), {recursive: true});
    writeFileSync(statusFilePath(dir, SESSION), '{not json');
    expect(readStatusFile(dir, SESSION)).toMatchObject({kind: 'unreadable'});

    const other = '0babe000-1111-4222-8333-444455556666';
    mkdirSync(statusFilePath(dir, other));
    expect(readStatusFile(dir, other)).toMatchObject({kind: 'unreadable'});

    expect(readStatusFile(dir, '../escape')).toMatchObject({
      error: 'not a session id',
      kind: 'unreadable',
    });
  });

  test('a failed write says why, leaves no temp file and never throws', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'status'), 'a file where the directory goes');
    const write = writeStatusFile(dir, SESSION, STATUS);
    expect(write.kind).toBe('failed');
    expect(readdirSync(dir)).toEqual(['status']);
    expect(writeStatusFile(dir, '../escape', STATUS).kind).toBe('failed');
  });

  test.each([
    ['a missing field', {...STATUS, section: undefined}],
    ['a negative count', {...STATUS, openP0: -1}],
    ['a fractional count', {...STATUS, openRequests: 1.5}],
    ['a string boolean', {...STATUS, archived: 'false'}],
    ['an `at` that is not a date', {...STATUS, at: 'yesterday'}],
  ])('parse refuses %s', (_name, value) => {
    expect(parseStatusFile(JSON.stringify(value)).ok).toBe(false);
  });

  // home-base-ej8ag.6. NEGATIVE CONTROLS in the bead notes: reading an absent
  // key as unreadable fails the first test; accepting any value fails the
  // second.
  test('iteration: a file from before the field reads as null; a number, "unknown" and null read as themselves', () => {
    const withoutKey: Record<string, unknown> = {...STATUS};
    delete withoutKey.iteration;
    expect(Object.keys(withoutKey)).not.toContain('iteration');
    const old = parseStatusFile(JSON.stringify(withoutKey));
    expect(old).toEqual({ok: true, status: {...STATUS, iteration: null}});
    for (const iteration of [1, 25, 'unknown', null] as const) {
      expect(parseStatusFile(JSON.stringify({...STATUS, iteration}))).toEqual({
        ok: true,
        status: {...STATUS, iteration},
      });
    }
  });

  test.each([
    ['zero', 0],
    ['a negative number', -3],
    ['a fraction', 2.5],
    ['a number as a string', '25'],
    ['another word', 'Unknown'],
    ['a boolean', true],
    ['an object', {n: 25}],
  ])('iteration: parse refuses %s', (_name, iteration) => {
    expect(parseStatusFile(JSON.stringify({...STATUS, iteration}))).toEqual({
      error: '`iteration` must be a whole number from 1, "unknown" or null',
      ok: false,
    });
  });

  test('the status line resolves the same state dir as paths.ts, with and without the override', () => {
    for (const env of [{}, {JUSTIN_THREADS_STATE_DIR: '/x/y'}]) {
      expect(resolveThreadsStateDir(env)).toBe(threadsStateDir(env));
    }
  });
});

describe('statusAfterClose', () => {
  const located = (id: string, status: string, priority: number | null = 2) =>
    ({db: '/db', issue: {id, priority, status}}) as never;

  test('counts what was closed, leaves out released requests and the session bead', () => {
    const status = statusAfterClose({
      closedIds: new Set(['s.1', 's.3']),
      mode: 'archive',
      now: new Date('2026-10-18T10:00:00.000Z'),
      questions: [located('s.3', 'open', 0), located('s.4', 'open', 0)],
      releasedIds: new Set(['e.9']),
      requests: [
        located('s', 'open'),
        located('s.1', 'in_progress'),
        located('s.2', 'closed'),
        located('e.9', 'open'),
        located('s.5', 'open'),
      ],
      sessionBeadId: 's',
      sessionLabels: [],
    });
    expect(status).toEqual({
      archived: true,
      at: '2026-10-18T10:00:00.000Z',
      closedRequests: 2,
      done: false,
      iteration: null,
      openP0: 1,
      openRequests: 1,
      section: 'archived',
      statusWord: 'done',
    });
  });

  // home-base-ej8ag.6: the number survives `thread done` and `thread archive`.
  // NEGATIVE CONTROL in the bead notes: statusAfterClose writing iteration
  // null fails this test.
  test.each([
    ['a number label', [`${HANDOFF_NUMBER_LABEL_PREFIX}7`], 7],
    ['continues with no number', [`${CONTINUES_LABEL_PREFIX}s0`], 'unknown'],
    ['no mark: a first session', ['request'], null],
  ] as const)(
    'carries the iteration from the session bead labels (%s)',
    (_name, labels, iteration) => {
      for (const mode of ['done', 'archive'] as const) {
        const status = statusAfterClose({
          closedIds: new Set(),
          mode,
          now: new Date('2026-10-18T10:00:00.000Z'),
          questions: [],
          releasedIds: new Set(),
          requests: [],
          sessionBeadId: 's',
          sessionLabels: labels,
        });
        expect(status.iteration).toBe(iteration);
      }
    },
  );
});

describe('iterationFromLabels (home-base-ej8ag.6 S1)', () => {
  test('is what the session name shows, through sessionMarksOf', () => {
    expect(iterationFromLabels([`${HANDOFF_NUMBER_LABEL_PREFIX}25`])).toBe(25);
    expect(iterationFromLabels([`${CONTINUES_LABEL_PREFIX}s0`])).toBe(
      'unknown',
    );
    expect(iterationFromLabels([])).toBeNull();
  });

  test('a session bead that could not be read is unknown, never a first session (rule 7)', () => {
    expect(iterationFromLabels(null)).toBe('unknown');
  });
});
