/**
 * home-base-5igc3.80.1: the close tool's tracked judgment, shared (D1), its
 * three-state verdict (D2), and the verdict file with its light reader (D3).
 * Every fact is a fixture: no real sessions index, transcript or br. The
 * verdict file tests write under a fresh temporary threads state dir.
 * `bun run test:session-tracked:controls` runs the negative controls.
 */

import type {
  SessionFacts,
  SessionFactsRead,
} from '../src/thread/close-all-except';
import type {ResumeLookup} from '../src/thread/session-tracked';
import type {TrackedVerdict} from '../src/thread/session-tracked-read';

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

import {sessionKeeps} from '../src/thread/close-all-except';
import {
  judgeSessionTracked,
  noResumeReason,
  realSessionBeadsAt,
  trackingVerdict,
  writeTrackedVerdict,
} from '../src/thread/session-tracked';
import {
  readTrackedVerdict,
  trackedVerdictPath,
  TRACKING_CODE_WORDS,
} from '../src/thread/session-tracked-read';

const SID = '6a5e0c1d-1111-4222-8333-000000000001';
const NOW = new Date('2026-12-11T20:00:00.000Z');
const HOUR = 3_600_000;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function stateEnv(): {dir: string; env: Record<string, string>} {
  const dir = mkdtempSync(join(tmpdir(), 'session-tracked-'));
  dirs.push(dir);
  return {dir, env: {JUSTIN_THREADS_STATE_DIR: dir}};
}

function row(over: Partial<SessionFacts> = {}): SessionFacts {
  return {
    ending: null,
    flags: {emoji: [], labels: [], problems: [], undecodable: []},
    lastActivityAt: new Date(NOW.getTime() - 72 * HOUR).toISOString(),
    sessionBeadId: 'home-base-abc12',
    sessionId: SID,
    tracked: true,
    unreadable: null,
    ...over,
  };
}

function readOf(
  rows: readonly SessionFacts[],
  over: Partial<Extract<SessionFactsRead, {kind: 'read'}>> = {},
): Extract<SessionFactsRead, {kind: 'read'}> {
  return {
    bySession: new Map(rows.map((entry) => [entry.sessionId, entry])),
    kind: 'read',
    partial: null,
    testSessions: new Set(),
    ...over,
  };
}

const RESUME: ResumeLookup = {
  checkout: '/Users/x/Dev/home-base',
  command: `cd /Users/x/Dev/home-base && claude --resume ${SID}`,
  kind: 'found',
  repo: 'home-base',
  warning: null,
};

const NO_RESUME: ResumeLookup = {
  kind: 'unknown',
  reason: `no transcript ${SID}.jsonl under ~/.claude/projects`,
};

/** sessionKeeps' first reason for the same facts: the close tool's own sentence. */
function closeSentence(
  facts: Extract<SessionFactsRead, {kind: 'read'}>,
): null | string {
  return (
    sessionKeeps(SID, facts, {
      keepActiveMs: 24 * HOUR,
      keepActiveText: '24h',
      now: NOW,
    })[0]?.text ?? null
  );
}

// ---------------------------------------------------------------------------
// D2: every code, from fixture facts
// ---------------------------------------------------------------------------

describe('D2 the verdict', () => {
  test('tracked: a tracked row whose bead loaded, and a resume command', () => {
    expect(trackingVerdict(SID, readOf([row()]), RESUME)).toEqual({
      kind: 'tracked',
      resumeCommand: RESUME.kind === 'found' ? RESUME.command : '',
      sessionBeadId: 'home-base-abc12',
    });
  });

  test('no-session-bead: no inbox row on a whole load', () => {
    const facts = readOf([]);
    const verdict = trackingVerdict(SID, facts, RESUME);
    expect(verdict).toEqual({
      code: 'no-session-bead',
      kind: 'notTracked',
      reason: `untracked: session ${SID} has no session bead and no inbox row, so nothing would let you find it again`,
    });
    expect(verdict.kind === 'tracked' ? null : verdict.reason).toBe(
      closeSentence(facts),
    );
  });

  test('no-session-bead: a row that is not tracked', () => {
    const facts = readOf([
      row({flags: null, sessionBeadId: null, tracked: false}),
    ]);
    const verdict = trackingVerdict(SID, facts, RESUME);
    expect(verdict).toEqual({
      code: 'no-session-bead',
      kind: 'notTracked',
      reason: `untracked: session ${SID} has no session bead, so nothing would let you find it again`,
    });
    expect(verdict.kind === 'tracked' ? null : verdict.reason).toBe(
      closeSentence(facts),
    );
  });

  test('no-resume: a tracked row with no resume command', () => {
    expect(trackingVerdict(SID, readOf([row()]), NO_RESUME)).toEqual({
      code: 'no-resume',
      kind: 'notTracked',
      reason: noResumeReason(
        SID,
        NO_RESUME.kind === 'unknown' ? NO_RESUME.reason : '',
      ),
    });
  });

  test('the no-resume sentence is the close tool’s, word for word', () => {
    expect(noResumeReason(SID, 'why')).toBe(
      `no resume command could be built for session ${SID} (why), so closing it could not be undone by hand`,
    );
  });

  test('test-session: no row, and the inbox leaves it out as a test session', () => {
    const facts = readOf([], {testSessions: new Set([SID])});
    const verdict = trackingVerdict(SID, facts, RESUME);
    expect(verdict).toEqual({
      code: 'test-session',
      kind: 'unknown',
      reason: `unknown: session ${SID} is a test session, which the inbox leaves out, so its marks and activity were not read`,
    });
    expect(verdict.kind === 'tracked' ? null : verdict.reason).toBe(
      closeSentence(facts),
    );
  });

  test('index-partial: no row, and the index load was partial', () => {
    const facts = readOf([], {
      partial: '2 lines of the sessions index could not be read',
    });
    const verdict = trackingVerdict(SID, facts, RESUME);
    expect(verdict).toEqual({
      code: 'index-partial',
      kind: 'unknown',
      reason: `unknown: session ${SID} has no inbox row, and the inbox load was partial (2 lines of the sessions index could not be read)`,
    });
    expect(verdict.kind === 'tracked' ? null : verdict.reason).toBe(
      closeSentence(facts),
    );
  });

  test('inbox-unreadable: the inbox read failed', () => {
    expect(
      trackingVerdict(
        SID,
        {kind: 'failed', reason: 'the sessions index is unreadable: EACCES'},
        RESUME,
      ),
    ).toEqual({
      code: 'inbox-unreadable',
      kind: 'unknown',
      reason: `unknown: the inbox could not be read for session ${SID}: the sessions index is unreadable: EACCES`,
    });
  });

  test('bead-not-loaded: a tracked row whose session bead did not load', () => {
    const facts = readOf([row({flags: null, unreadable: 'br failed'})]);
    const verdict = trackingVerdict(SID, facts, RESUME);
    expect(verdict).toEqual({
      code: 'bead-not-loaded',
      kind: 'unknown',
      reason: `unknown: the marks of session ${SID} could not be read (br failed)`,
    });
    expect(verdict.kind === 'tracked' ? null : verdict.reason).toBe(
      closeSentence(facts),
    );
  });

  test('bead-not-loaded: a tracked row that names no session bead is never tracked', () => {
    expect(
      trackingVerdict(SID, readOf([row({sessionBeadId: null})]), RESUME),
    ).toMatchObject({code: 'bead-not-loaded', kind: 'unknown'});
  });

  test('every code has its short words (D2)', () => {
    expect(TRACKING_CODE_WORDS).toEqual({
      'bead-not-loaded': 'session bead not loaded',
      'inbox-unreadable': 'inbox unreadable',
      'index-partial': 'sessions index partly unreadable',
      'judge-failed': 'check failed',
      'no-resume': 'no resume command',
      'no-session-bead': 'no session bead',
      'test-session': 'test session',
    });
  });

  test('an upper-case session id finds its lower-case row', () => {
    expect(
      trackingVerdict(SID.toUpperCase(), readOf([row()]), RESUME).kind,
    ).toBe('tracked');
  });
});

describe('D1 both halves, and only tracking', () => {
  test('precedence: no session bead wins over no resume command', () => {
    expect(trackingVerdict(SID, readOf([]), NO_RESUME)).toMatchObject({
      code: 'no-session-bead',
      kind: 'notTracked',
    });
  });

  test('precedence: no resume command wins over an unknown inbox', () => {
    expect(
      trackingVerdict(SID, readOf([], {partial: 'x'}), NO_RESUME),
    ).toMatchObject({code: 'no-resume', kind: 'notTracked'});
    expect(
      trackingVerdict(SID, {kind: 'failed', reason: 'x'}, NO_RESUME),
    ).toMatchObject({code: 'no-resume', kind: 'notTracked'});
    expect(
      trackingVerdict(SID, readOf([row({flags: null})]), NO_RESUME),
    ).toMatchObject({code: 'no-resume', kind: 'notTracked'});
  });

  test('marks, working and activity are not tracking (never sessionKeeps whole)', () => {
    const facts = readOf([
      row({
        ending: null,
        flags: {
          emoji: ['⭐'],
          labels: ['mark:2b50'],
          problems: ['one bead could not be read'],
          undecodable: [{label: 'mark:zz', reason: 'not hex'}],
        },
        lastActivityAt: null,
      }),
    ]);
    // The close tool keeps this session for its marks and activity ...
    expect(
      sessionKeeps(SID, facts, {
        keepActiveMs: 24 * HOUR,
        keepActiveText: '24h',
        now: NOW,
      }).length,
    ).toBeGreaterThan(0);
    // ... and it is fully tracked all the same.
    expect(trackingVerdict(SID, facts, RESUME).kind).toBe('tracked');
  });
});

// ---------------------------------------------------------------------------
// The judge
// ---------------------------------------------------------------------------

describe('judgeSessionTracked', () => {
  test('it makes close’s re-check read: only this session, no live set', async () => {
    const calls: {live: string[]; only: string[] | null}[] = [];
    const {verdict} = await judgeSessionTracked({
      cwd: '/anywhere',
      env: {},
      now: NOW,
      seams: {
        readFacts: (input) => {
          calls.push({
            live: [...input.live],
            only: input.only == null ? null : [...input.only],
          });
          return Promise.resolve(readOf([row()]));
        },
        resumeOf: () => RESUME,
        sessionBeadsAt: () => true,
      },
      sessionId: SID.toUpperCase(),
    });
    expect(calls).toEqual([{live: [], only: [SID]}]);
    expect(verdict.kind).toBe('tracked');
  });

  test('judge-failed: a throw in the facts read is unknown, never tracked', async () => {
    const judged = await judgeSessionTracked({
      cwd: '/anywhere',
      env: {},
      now: NOW,
      seams: {
        readFacts: () => Promise.reject(new Error('index exploded')),
        resumeOf: () => RESUME,
        sessionBeadsAt: () => false,
      },
      sessionId: SID,
    });
    expect(judged).toEqual({
      sessionBeadsOn: null,
      verdict: {
        code: 'judge-failed',
        kind: 'unknown',
        reason: `unknown: the tracked check of session ${SID} failed: index exploded`,
      },
    });
  });

  test('judge-failed: a throw in the resume lookup is unknown, never tracked', async () => {
    const {verdict} = await judgeSessionTracked({
      cwd: '/anywhere',
      env: {},
      now: NOW,
      seams: {
        readFacts: () => Promise.resolve(readOf([row()])),
        resumeOf: () => {
          throw new Error('transcript exploded');
        },
        sessionBeadsAt: () => true,
      },
      sessionId: SID,
    });
    expect(verdict).toMatchObject({code: 'judge-failed', kind: 'unknown'});
  });

  test('D9 the judge records sessionBeadsOn: true, false, and null when the config read throws; the verdict never changes', async () => {
    const asked: string[] = [];
    const judge = (
      sessionBeadsAt: (cwd: string) => boolean | null,
      resume: ResumeLookup = RESUME,
    ) =>
      judgeSessionTracked({
        cwd: '/the/judge/cwd',
        env: {},
        now: NOW,
        seams: {
          readFacts: () => Promise.resolve(readOf([])),
          resumeOf: () => resume,
          sessionBeadsAt: (cwd) => {
            asked.push(cwd);
            return sessionBeadsAt(cwd);
          },
        },
        sessionId: SID,
      });
    const noBead = trackingVerdict(SID, readOf([]), RESUME);
    expect(noBead).toMatchObject({code: 'no-session-bead'});
    expect(await judge(() => true)).toEqual({
      sessionBeadsOn: true,
      verdict: noBead,
    });
    expect(await judge(() => false)).toEqual({
      sessionBeadsOn: false,
      verdict: noBead,
    });
    expect(
      await judge(() => {
        throw new Error('config exploded');
      }),
    ).toEqual({sessionBeadsOn: null, verdict: noBead});
    // The session's checkout, from the resume lookup; the judge's cwd only
    // when there is none.
    expect(asked).toEqual([
      '/Users/x/Dev/home-base',
      '/Users/x/Dev/home-base',
      '/Users/x/Dev/home-base',
    ]);
    asked.length = 0;
    await judge(() => false, NO_RESUME);
    expect(asked).toEqual(['/the/judge/cwd']);
  });
});

// ---------------------------------------------------------------------------
// D9: the session beads knob at a checkout
// ---------------------------------------------------------------------------

describe('D9 realSessionBeadsAt', () => {
  /** A scratch checkout (a repo root) with `config` as its justin-sdk.config.json. */
  function checkout(config: null | string): string {
    const dir = mkdtempSync(join(tmpdir(), 'session-beads-at-'));
    dirs.push(dir);
    mkdirSync(join(dir, '.git'));
    if (config != null)
      writeFileSync(join(dir, 'justin-sdk.config.json'), config);
    return dir;
  }
  const knob = (on: boolean) =>
    JSON.stringify({componentConfig: {thread: {sessionBeads: on}}});
  /** A user config folder holding `config`, or none. */
  function userEnv(config: null | string): Record<string, string> {
    const dir = mkdtempSync(join(tmpdir(), 'session-beads-user-'));
    dirs.push(dir);
    if (config != null) {
      mkdirSync(join(dir, 'justin-sdk'));
      writeFileSync(join(dir, 'justin-sdk', 'config.json'), config);
    }
    return {XDG_CONFIG_HOME: dir};
  }

  test('D9 realSessionBeadsAt: on, off, a repo not enrolled, an unreadable config, and a checkout that is gone', () => {
    const env = userEnv(null);
    expect(realSessionBeadsAt(checkout(knob(true)), env)).toBe(true);
    expect(realSessionBeadsAt(checkout(knob(false)), env)).toBe(false);
    // No config at all (~/Dev/azad): no session bead is ever filed there.
    expect(realSessionBeadsAt(checkout(null), env)).toBe(false);
    // A project config that cannot be parsed: not "the default", unknown.
    expect(realSessionBeadsAt(checkout('{not json'), env)).toBeNull();
    // A user config that cannot be parsed, under a project that says nothing.
    expect(realSessionBeadsAt(checkout(null), userEnv('{not json'))).toBeNull();
    // The user file turns it on for a repo that says nothing.
    expect(realSessionBeadsAt(checkout(null), userEnv(knob(true)))).toBe(true);
    // A checkout that is gone.
    expect(
      realSessionBeadsAt(join(checkout(knob(false)), 'no-such-worktree'), env),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// D3: the verdict file
// ---------------------------------------------------------------------------

const NOT_TRACKED: TrackedVerdict = {
  code: 'no-session-bead',
  kind: 'notTracked',
  reason: 'untracked: …',
};
const UNKNOWN: TrackedVerdict = {
  code: 'index-partial',
  kind: 'unknown',
  reason: 'unknown: …',
};
const TRACKED: TrackedVerdict = {
  kind: 'tracked',
  resumeCommand: 'claude --resume x',
  sessionBeadId: 'home-base-abc12',
};

describe('D3 the path', () => {
  test('a uuid names <threads state dir>/tracked/<lowercase id>.json; anything else no path', () => {
    const {dir, env} = stateEnv();
    expect(trackedVerdictPath(env, SID)).toBe(
      join(dir, 'tracked', `${SID}.json`),
    );
    expect(trackedVerdictPath(env, SID.toUpperCase())).toBe(
      join(dir, 'tracked', `${SID}.json`),
    );
    expect(trackedVerdictPath(env, '../../etc/passwd')).toBeNull();
    expect(trackedVerdictPath(env, `${SID}x`)).toBeNull();
    expect(trackedVerdictPath(env, '')).toBeNull();
  });
});

describe('D3 the writer', () => {
  test('it writes the file the reader reads back', () => {
    const {env} = stateEnv();
    const wrote = writeTrackedVerdict({
      env,
      judgedAtMs: 1000,
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: TRACKED,
    });
    expect(wrote.kind).toBe('written');
    const path = trackedVerdictPath(env, SID) ?? '';
    expect(readTrackedVerdict(path)).toEqual({
      file: {
        firstNotTrackedAtMs: null,
        judgedAtMs: 1000,
        sessionBeadsOn: true,
        sessionId: SID,
        verdict: TRACKED,
        version: 1,
      },
      kind: 'ok',
      path,
    });
  });

  test('firstNotTrackedAtMs carries over while not tracked, and is null once tracked', () => {
    const {env} = stateEnv();
    const write = (judgedAtMs: number, verdict: TrackedVerdict) => {
      const wrote = writeTrackedVerdict({
        env,
        judgedAtMs,
        sessionBeadsOn: true,
        sessionId: SID,
        verdict,
      });
      return wrote.kind === 'written' ? wrote.file.firstNotTrackedAtMs : 'x';
    };
    expect(write(1000, NOT_TRACKED)).toBe(1000);
    expect(write(61_000, NOT_TRACKED)).toBe(1000);
    expect(write(121_000, UNKNOWN)).toBe(1000);
    expect(write(181_000, TRACKED)).toBeNull();
    expect(write(241_000, UNKNOWN)).toBe(241_000);
  });

  test('an unreadable previous file starts the count again', () => {
    const {env} = stateEnv();
    const path = trackedVerdictPath(env, SID) ?? '';
    writeTrackedVerdict({
      env,
      judgedAtMs: 1000,
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: NOT_TRACKED,
    });
    writeFileSync(path, '{not json');
    const wrote = writeTrackedVerdict({
      env,
      judgedAtMs: 5000,
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: NOT_TRACKED,
    });
    expect(wrote.kind === 'written' && wrote.file.firstNotTrackedAtMs).toBe(
      5000,
    );
  });

  test('atomic: a write that fails leaves the previous file whole and no temporary file', () => {
    const {dir, env} = stateEnv();
    const path = trackedVerdictPath(env, SID) ?? '';
    writeTrackedVerdict({
      env,
      judgedAtMs: 1000,
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: TRACKED,
    });
    const before = readFileSync(path, 'utf8');
    const written: string[] = [];
    const failedWrite = writeTrackedVerdict({
      env,
      judgedAtMs: 2000,
      seams: {
        writeText: (to, text) => {
          written.push(to);
          writeFileSync(to, text.slice(0, 10));
          throw new Error('disk full');
        },
      },
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: NOT_TRACKED,
    });
    expect(failedWrite.kind).toBe('failed');
    expect(written.length).toBe(1);
    expect(written[0]).not.toBe(path);
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(readdirSync(join(dir, 'tracked'))).toEqual([`${SID}.json`]);
    const failedRename = writeTrackedVerdict({
      env,
      judgedAtMs: 3000,
      seams: {
        rename: () => {
          throw new Error('EXDEV');
        },
      },
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: NOT_TRACKED,
    });
    expect(failedRename).toMatchObject({kind: 'failed'});
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(readdirSync(join(dir, 'tracked'))).toEqual([`${SID}.json`]);
  });

  test('atomic: the temporary file is in the same folder as the verdict file', () => {
    const {env} = stateEnv();
    const path = trackedVerdictPath(env, SID) ?? '';
    const temps: string[] = [];
    writeTrackedVerdict({
      env,
      judgedAtMs: 1000,
      seams: {
        writeText: (to, text) => {
          temps.push(to);
          writeFileSync(to, text);
        },
      },
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: TRACKED,
    });
    expect(temps.length).toBe(1);
    expect(join(temps[0] ?? '', '..')).toBe(join(path, '..'));
  });

  test('a session id that is not a uuid writes nothing', () => {
    const {dir, env} = stateEnv();
    expect(
      writeTrackedVerdict({
        env,
        judgedAtMs: 1000,
        sessionBeadsOn: true,
        sessionId: '../escape',
        verdict: TRACKED,
      }),
    ).toMatchObject({kind: 'failed'});
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('D3 the reader', () => {
  test('missing: no file', () => {
    const {env} = stateEnv();
    const path = trackedVerdictPath(env, SID) ?? '';
    expect(readTrackedVerdict(path)).toEqual({kind: 'missing', path});
  });

  test('missing: a file of another version', () => {
    const {env} = stateEnv();
    const path = trackedVerdictPath(env, SID) ?? '';
    mkdirSync(join(path, '..'), {recursive: true});
    writeFileSync(path, JSON.stringify({version: 2}));
    expect(readTrackedVerdict(path)).toEqual({kind: 'missing', path});
  });

  test('unreadable: not JSON, not a verdict, or not a file', () => {
    const {env} = stateEnv();
    const path = trackedVerdictPath(env, SID) ?? '';
    mkdirSync(join(path, '..'), {recursive: true});
    const readAs = (text: string) => {
      writeFileSync(path, text);
      return readTrackedVerdict(path).kind;
    };
    const good = {
      firstNotTrackedAtMs: 1000,
      judgedAtMs: 1000,
      sessionBeadsOn: true,
      sessionId: SID,
      verdict: NOT_TRACKED,
      version: 1,
    };
    expect(readAs(JSON.stringify(good))).toBe('ok');
    expect(readAs('{half')).toBe('unreadable');
    expect(readAs('[]')).toBe('unreadable');
    expect(readAs(JSON.stringify({...good, version: undefined}))).toBe(
      'unreadable',
    );
    expect(
      readAs(
        JSON.stringify({...good, verdict: {...NOT_TRACKED, code: 'nope'}}),
      ),
    ).toBe('unreadable');
    expect(
      readAs(
        JSON.stringify({...good, verdict: {...UNKNOWN, code: 'no-resume'}}),
      ),
    ).toBe('unreadable');
    expect(readAs(JSON.stringify({...good, verdict: {kind: 'tracked'}}))).toBe(
      'unreadable',
    );
    expect(readAs(JSON.stringify({...good, judgedAtMs: 'soon'}))).toBe(
      'unreadable',
    );
    expect(readAs(JSON.stringify({...good, firstNotTrackedAtMs: null}))).toBe(
      'unreadable',
    );
    expect(
      readAs(
        JSON.stringify({...good, firstNotTrackedAtMs: 5, verdict: TRACKED}),
      ),
    ).toBe('unreadable');
    rmSync(path);
    mkdirSync(path);
    expect(readTrackedVerdict(path).kind).toBe('unreadable');
  });

  test('D9 a file without sessionBeadsOn is unreadable, so it is judged again; true, false and null read', () => {
    const {env} = stateEnv();
    const path = trackedVerdictPath(env, SID) ?? '';
    mkdirSync(join(path, '..'), {recursive: true});
    const readAs = (value: unknown) => {
      writeFileSync(path, JSON.stringify(value));
      return readTrackedVerdict(path);
    };
    const good = {
      firstNotTrackedAtMs: 1000,
      judgedAtMs: 1000,
      sessionBeadsOn: false,
      sessionId: SID,
      verdict: NOT_TRACKED,
      version: 1,
    };
    // A file written before D9 (version 1, no field).
    const before = Object.fromEntries(
      Object.entries(good).filter(([key]) => key !== 'sessionBeadsOn'),
    );
    expect(readAs(before)).toEqual({
      kind: 'unreadable',
      path,
      reason: 'its sessionBeadsOn is neither true, false nor null',
    });
    expect(readAs({...good, sessionBeadsOn: 'false'}).kind).toBe('unreadable');
    expect(readAs({...good, sessionBeadsOn: 0}).kind).toBe('unreadable');
    for (const value of [true, false, null]) {
      const read = readAs({...good, sessionBeadsOn: value});
      expect(read.kind).toBe('ok');
      expect(read.kind === 'ok' ? read.file.sessionBeadsOn : 'x').toBe(value);
    }
  });

  test('the reader imports only node builtins and status-file.ts', () => {
    const source = readFileSync(
      join(import.meta.dir, '..', 'src', 'thread', 'session-tracked-read.ts'),
      'utf8',
    );
    const imports = [
      ...source.matchAll(/^import (?!type )[^;]*?from '([^']+)';/gmu),
    ].map((match) => match[1]);
    expect(imports.sort()).toEqual(['./status-file', 'fs', 'path']);
  });
});
