/**
 * Quiet mode's state format (home-base-9uobg.1, D1, D4, D5, D6). Every test
 * writes under a fresh `QUIET_STATE_DIR` in the temp dir, never the real one.
 */
import type {PausedLine, PauseLine, QuietState} from '../src/quiet/state';

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  appendFileSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  appendPausedLine,
  foldEpisode,
  needsResume,
  parsePausedLine,
  quietPaths,
  quietStateDir,
  readPausedLines,
  readQuietState,
  runsUnderTest,
  sessionMarkerPath,
  writeQuietState,
} from '../src/quiet/state';

const made: string[] = [];

/**
 * QUIET_STATE_DIR, and XDG_STATE_HOME and HOME as well, all under one temp
 * dir: a test that blanks QUIET_STATE_DIR still lands under $TMPDIR
 * (home-base-9uobg.7, the 2026-11-28 incident).
 */
function freshEnv(): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'quiet-state-test-'));
  made.push(dir);
  return {
    HOME: join(dir, 'home'),
    QUIET_STATE_DIR: join(dir, 'quiet'),
    XDG_STATE_HOME: join(dir, 'xdg-state'),
  };
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, {force: true, recursive: true});
});

const EPISODE = '2026-11-28T14:04:00.000Z';

const ON_STATE: QuietState = {
  deadline: '2026-11-28T16:04:00.000Z',
  endedAt: null,
  endedBy: null,
  episode: EPISODE,
  on: true,
  since: EPISODE,
  v: 1,
  watchdogPid: 4242,
};

function pauseLine(pid: number, over: Partial<PauseLine> = {}): PauseLine {
  return {
    args: `node build.js ${pid}`,
    at: '2026-11-28T14:04:01.000Z',
    cpuPercent: 80,
    episode: EPISODE,
    executable: '/usr/local/bin/node',
    fgTty: null,
    jobCpuPercent: 95,
    jobRootArgs: 'bun run build',
    jobRootPid: 100,
    jobRootStartedAt: 'Sat Nov 28 06:00:00 2026',
    kind: 'pause',
    owner: {pid: 50, sessionId: 'abc', startedAt: 'Sat Nov 28 05:00:00 2026'},
    pid,
    startedAt: `Sat Nov 28 06:00:0${pid % 10} 2026`,
    v: 1,
    ...over,
  };
}

function event(
  pid: number,
  line: Record<string, unknown> & {kind: PausedLine['kind']},
): PausedLine {
  return {
    at: '2026-11-28T14:10:00.000Z',
    episode: EPISODE,
    pid,
    startedAt: `Sat Nov 28 06:00:0${pid % 10} 2026`,
    v: 1,
    ...line,
  } as PausedLine;
}

const STATE_TS = join(import.meta.dir, '..', 'src', 'quiet', 'state.ts');

/**
 * Runs `quietStateDir` and `nodeEnvTestRealDir` in a child bun whose entry is
 * `name` (a plain script unless the name says test), with `nodeEnv` as its
 * NODE_ENV (null: unset). Its HOME is a temp dir and XDG_STATE_HOME and
 * QUIET_STATE_DIR are unset, so its "real" default lies under the temp dir
 * (E12): with the guard broken, no path can reach `~/.local/state/quiet`. It
 * only computes paths: nothing is read or written. Each case prints the path,
 * `THREW` or `null`.
 */
function resolveInChild(
  nodeEnv: string | null,
  name = 'resolve.ts',
): {home: string; out: Record<string, string>} {
  const dir = mkdtempSync(join(tmpdir(), 'quiet-state-child-'));
  made.push(dir);
  const script = join(dir, name);
  writeFileSync(
    script,
    [
      `import {nodeEnvTestRealDir, quietStateDir} from ${JSON.stringify(STATE_TS)};`,
      'const cases = {blank: {QUIET_STATE_DIR: "  ", XDG_STATE_HOME: ""}, empty: {}};',
      'const out: Record<string, string> = {};',
      'for (const [name, env] of Object.entries(cases)) {',
      '  try { out[name] = quietStateDir(env); } catch { out[name] = "THREW"; }',
      '}',
      'out.nodeEnvDir = String(nodeEnvTestRealDir({}));',
      'console.log(JSON.stringify(out));',
      '',
    ].join('\n'),
  );
  const home = join(dir, 'home');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value != null &&
      !['HOME', 'NODE_ENV', 'QUIET_STATE_DIR', 'XDG_STATE_HOME'].includes(key)
    ) {
      env[key] = value;
    }
  }
  env.HOME = home;
  // J7 (home-base-9uobg.10): the guard compares with tmpdir(), so the child's
  // TMPDIR is a sibling of its HOME: its default is then outside its tmpdir,
  // as the real one is.
  env.TMPDIR = join(dir, 'child-tmp');
  if (nodeEnv != null) env.NODE_ENV = nodeEnv;
  const run = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
  if (run.status !== 0)
    throw new Error(`child exit ${run.status}: ${run.stderr}`);
  return {home, out: JSON.parse(run.stdout) as Record<string, string>};
}

describe('paths', () => {
  test('QUIET_STATE_DIR wins, then XDG_STATE_HOME', () => {
    // J7: under bun test only directories under tmpdir() resolve.
    const x = join(tmpdir(), 'x', 'q');
    const y = join(tmpdir(), 'y');
    expect(quietStateDir({QUIET_STATE_DIR: x, XDG_STATE_HOME: y})).toBe(x);
    expect(quietStateDir({XDG_STATE_HOME: y})).toBe(join(y, 'quiet'));
  });

  test('[NC-J7] under bun test, any directory outside tmpdir() throws, also after a test changed HOME in-process (S9)', () => {
    // Paths only: with the guard broken, nothing here writes or reads a file.
    const realXdg = join(homedir(), '.local', 'state');
    expect(() => quietStateDir({QUIET_STATE_DIR: '/x/q'})).toThrow(
      'under bun test',
    );
    expect(() => quietStateDir({XDG_STATE_HOME: '/y'})).toThrow(
      'under bun test',
    );
    const home = process.env.HOME;
    try {
      process.env.HOME = join(tmpdir(), 'changed-home');
      expect(() => quietStateDir({XDG_STATE_HOME: realXdg})).toThrow(
        'under bun test',
      );
    } finally {
      if (home == null) delete process.env.HOME;
      else process.env.HOME = home;
    }
  });

  test('[NC-guard] under bun test, resolving to the real state directory throws', () => {
    // Paths only: with the guard broken, nothing here writes or reads a file.
    expect(() => quietStateDir({})).toThrow('under bun test');
    expect(() =>
      quietStateDir({QUIET_STATE_DIR: '  ', XDG_STATE_HOME: ''}),
    ).toThrow('under bun test');
    expect(() =>
      quietStateDir({XDG_STATE_HOME: join(homedir(), '.local', 'state')}),
    ).toThrow('under bun test');
    expect(() => quietPaths({QUIET_STATE_DIR: ''})).toThrow('under bun test');
    expect(() => sessionMarkerPath({}, EPISODE, 'sid', 'on')).toThrow(
      'under bun test',
    );
  });

  test('[NC-guard-real] in real use (a plain entry script) the default is <HOME>/.local/state/quiet, and NODE_ENV=test alone never throws (E12)', () => {
    const plain = resolveInChild(null);
    const real = join(plain.home, '.local', 'state', 'quiet');
    expect(plain.out).toEqual({blank: real, empty: real, nodeEnvDir: 'null'});
    // NODE_ENV=test alone (a child of bun test, or a shell mise or direnv
    // leaked it into): the real directory, never a throw, and named as such.
    const leaked = resolveInChild('test');
    const leakedReal = join(leaked.home, '.local', 'state', 'quiet');
    expect(leaked.out).toEqual({
      blank: leakedReal,
      empty: leakedReal,
      nodeEnvDir: leakedReal,
    });
    // A test file as the entry is guarded, whatever NODE_ENV says.
    expect(resolveInChild(null, 'resolve_test.ts').out).toEqual({
      blank: 'THREW',
      empty: 'THREW',
      nodeEnvDir: 'null',
    });
  });

  test('[NC-guard-marker] Bun.main as a test file is the marker, in bun default names', () => {
    // The premise: this file runs under bun test.
    expect(runsUnderTest(Bun.main)).toBe(true);
    for (const main of [
      '/r/a.test.ts',
      '/r/a_test.ts',
      '/r/a.spec.tsx',
      '/r/a_spec.js',
    ]) {
      expect(runsUnderTest(main)).toBe(true);
    }
    expect(runsUnderTest('/r/src/quiet/quiet.ts')).toBe(false);
    expect(runsUnderTest('/r/pkg/justin-sdk/src/cli.ts')).toBe(false);
    expect(runsUnderTest(null)).toBe(false);
  });

  test('[NC-isolated] the test env resolves under the temp dir even with QUIET_STATE_DIR blanked', () => {
    const env = freshEnv();
    const dir = quietStateDir({...env, QUIET_STATE_DIR: ''});
    expect(dir).toBe(join(env.XDG_STATE_HOME ?? '', 'quiet'));
    expect(dir.startsWith(tmpdir())).toBe(true);
  });

  test('the files sit in the state dir, the session markers per episode (D6)', () => {
    // J7: a directory under tmpdir(), the only kind a test may resolve.
    const s = join(tmpdir(), 's');
    const paths = quietPaths({QUIET_STATE_DIR: s});
    expect(paths).toEqual({
      // F1: the lock the CLI takes.
      dir: s,
      lock: join(s, 'quiet.lock'),
      paused: join(s, 'paused.jsonl'),
      sessions: join(s, 'sessions'),
      state: join(s, 'state.json'),
      watchdogLog: join(s, 'watchdog.log'),
    });
    expect(sessionMarkerPath({QUIET_STATE_DIR: s}, EPISODE, 'sid', 'on')).toBe(
      join(s, 'sessions', EPISODE, 'sid.on'),
    );
  });
});

describe('state.json (D4)', () => {
  test('a missing file is absent: quiet mode was never used', () => {
    const env = freshEnv();
    expect(readQuietState(env).kind).toBe('absent');
  });

  test('a written state reads back the same, through a temp file and rename', () => {
    const env = freshEnv();
    expect(writeQuietState(env, ON_STATE).kind).toBe('written');
    const read = readQuietState(env);
    expect(read).toEqual({
      kind: 'read',
      path: quietPaths(env).state,
      state: ON_STATE,
    });
    // No temp file is left behind.
    const left = readFileSync(quietPaths(env).state, 'utf8');
    expect(JSON.parse(left)).toEqual(ON_STATE);
  });

  test('a damaged file is unreadable with why, never absent and never off', () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    const path = quietPaths(env).state;
    const cases: [string, string][] = [
      ['{"v": 1, "episode": ', 'not JSON'],
      ['[]', 'not a JSON object'],
      [JSON.stringify({...ON_STATE, v: 2}), 'v is 2'],
      [JSON.stringify({...ON_STATE, on: 'yes'}), '`on` is not a boolean'],
      [JSON.stringify({...ON_STATE, endedBy: 'off'}), '`on` is true but'],
      [
        JSON.stringify({...ON_STATE, on: false}),
        '`on` is false but `endedAt` or `endedBy` is missing',
      ],
      [JSON.stringify({...ON_STATE, watchdogPid: 0}), '`watchdogPid`'],
      [JSON.stringify({...ON_STATE, deadline: 'soon'}), '`deadline`'],
    ];
    for (const [text, why] of cases) {
      writeFileSync(path, text);
      const read = readQuietState(env);
      expect(read.kind).toBe('unreadable');
      if (read.kind === 'unreadable') expect(read.why).toContain(why);
    }
  });

  test('an ended state reads back', () => {
    const env = freshEnv();
    const ended: QuietState = {
      ...ON_STATE,
      endedAt: '2026-11-28T14:40:00.000Z',
      endedBy: 'timeout',
      on: false,
    };
    writeQuietState(env, ended);
    expect(readQuietState(env)).toMatchObject({kind: 'read', state: ended});
  });
});

describe('paused.jsonl (D5)', () => {
  test('appended lines read back in order; a missing file is absent', () => {
    const env = freshEnv();
    expect(readPausedLines(env).kind).toBe('absent');
    const lines: PausedLine[] = [
      pauseLine(101),
      event(101, {kind: 'stopped'}),
      event(101, {kind: 'resume-skipped', why: 'start-time-differs'}),
    ];
    for (const line of lines) {
      expect(appendPausedLine(env, line, 'held').kind).toBe('written');
    }
    expect(readPausedLines(env)).toMatchObject({kind: 'read', lines});
  });

  test('one bad line makes the whole file unreadable, naming the line', () => {
    const env = freshEnv();
    appendPausedLine(env, pauseLine(101), 'held');
    const path = quietPaths(env).paused;
    writeFileSync(
      path,
      `${readFileSync(path, 'utf8')}{"v":1,"kind":"stopped","pid":101}\n`,
    );
    const read = readPausedLines(env);
    expect(read.kind).toBe('unreadable');
    if (read.kind === 'unreadable') expect(read.why).toContain('line 2');
  });

  test('[NC-H2-state] H2: a torn last line (no newline, half a record) is ignored and named; torn in the middle, the file is unreadable', () => {
    const env = freshEnv();
    appendPausedLine(env, pauseLine(101), 'held');
    const path = quietPaths(env).paused;
    const whole = readFileSync(path, 'utf8');
    writeFileSync(path, `${whole}{"v":1,"ki`);
    const read = readPausedLines(env);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    expect(read.lines).toHaveLength(1);
    expect(read.fragment).toContain('10 bytes have no newline');
    writeFileSync(path, `{"v":1,"ki\n${whole}`);
    expect(readPausedLines(env).kind).toBe('unreadable');
  });

  test('[NC-J2-state] J2: an append after a fragment cuts it first, says so, and the record stays readable; a cut that fails writes nothing', () => {
    const env = freshEnv();
    appendPausedLine(env, pauseLine(101), 'held');
    const path = quietPaths(env).paused;
    const whole = readFileSync(path, 'utf8');
    writeFileSync(path, `${whole}{"v":1,"ki`);
    const next = appendPausedLine(env, pauseLine(102), 'held');
    expect(next).toMatchObject({
      cut: 'cut off a fragment of 10 bytes at the end of the record first',
      kind: 'written',
    });
    const read = readPausedLines(env);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    expect(read.fragment).toBeNull();
    expect(read.lines.map((line) => line.pid)).toEqual([101, 102]);
    // Only a fragment, no newline at all: cut to nothing.
    writeFileSync(path, '{"v":1');
    expect(appendPausedLine(env, pauseLine(103), 'held').kind).toBe('written');
    expect(readFileSync(path, 'utf8')).toBe(
      `${JSON.stringify(pauseLine(103))}\n`,
    );
    // A truncate that fails: the append fails and writes nothing.
    writeFileSync(path, `${whole}{"v":1,"ki`);
    const refused = appendPausedLine(env, pauseLine(104), 'held', {
      size: (fd) => fstatSync(fd).size,
      truncate: () => {
        throw new Error('EROFS: read-only file system');
      },
      write: () => {
        throw new Error('must not be written');
      },
    });
    expect(refused).toMatchObject({kind: 'failed'});
    expect(readFileSync(path, 'utf8')).toBe(`${whole}{"v":1,"ki`);
  });

  test('[NC-K1-state] K1: without the lock a fragment is never cut and nothing is written; with it, a record that grew while the append looked is never cut', () => {
    const env = freshEnv();
    appendPausedLine(env, pauseLine(101), 'held');
    const path = quietPaths(env).paused;
    const whole = readFileSync(path, 'utf8');
    const damaged = `${whole}{"v":1,"ki`;
    writeFileSync(path, damaged);
    const lockless = appendPausedLine(env, pauseLine(102), 'not-held');
    expect(lockless).toMatchObject({kind: 'failed'});
    if (lockless.kind !== 'failed') throw new Error('unreachable');
    expect(lockless.error).toContain('only a command holding the lock');
    expect(readFileSync(path, 'utf8')).toBe(damaged);
    // Another appender writes a whole line between this append's first look
    // and its cut: nothing is cut, nothing of this append is written.
    const other = `${JSON.stringify(pauseLine(103))}\n`;
    let looks = 0;
    const grew = appendPausedLine(env, pauseLine(104), 'held', {
      size: (fd) => {
        looks += 1;
        const size = fstatSync(fd).size;
        if (looks === 1) appendFileSync(path, other);
        return size;
      },
      truncate: () => {
        throw new Error('must not be cut');
      },
      write: () => {
        throw new Error('must not be written');
      },
    });
    expect(grew).toMatchObject({kind: 'failed'});
    if (grew.kind !== 'failed') throw new Error('unreachable');
    expect(grew.error).toContain('while this append looked at its fragment');
    expect(readFileSync(path, 'utf8')).toBe(`${damaged}${other}`);
  });

  test('[NC-J5-state] J5: a FIFO, a symlink or a directory named state.json or paused.jsonl is unreadable and never opened', () => {
    const env = freshEnv();
    const paths = quietPaths(env);
    mkdirSync(paths.dir, {recursive: true});
    const target = join(paths.dir, 'target.json');
    writeFileSync(target, '{}');
    symlinkSync(target, paths.state);
    expect(readQuietState(env)).toMatchObject({
      kind: 'unreadable',
      why: 'it is not a regular file (a symlink)',
    });
    mkdirSync(paths.paused);
    expect(readPausedLines(env)).toMatchObject({
      kind: 'unreadable',
      why: 'it is not a regular file (a directory)',
    });
    // A FIFO: mkfifo, then the reader must return at once (a blocking open would hang this test).
    rmSync(paths.paused, {recursive: true});
    const fifo = spawnSync('/usr/bin/mkfifo', [paths.paused]);
    expect(fifo.status).toBe(0);
    expect(readPausedLines(env)).toMatchObject({
      kind: 'unreadable',
      why: 'it is not a regular file (a FIFO)',
    });
  });

  test('every kind parses, and an unknown kind does not', () => {
    for (const line of [
      pauseLine(1),
      event(1, {kind: 'stopped'}),
      event(1, {error: 'EPERM', kind: 'stop-failed'}),
      event(1, {kind: 'resumed'}),
      event(1, {kind: 'resume-skipped', why: 'gone'}),
      event(1, {error: 'ESRCH', kind: 'resume-failed'}),
    ]) {
      expect(parsePausedLine(JSON.stringify(line))).toEqual({line, ok: true});
    }
    expect(
      parsePausedLine(
        JSON.stringify({...event(1, {kind: 'stopped'}), kind: 'x'}),
      ),
    ).toMatchObject({ok: false});
    expect(
      parsePausedLine(
        JSON.stringify({...event(1, {kind: 'resume-skipped'}), why: 'maybe'}),
      ),
    ).toMatchObject({ok: false});
  });
});

describe('foldEpisode', () => {
  test('folds each process to paused, stopped, resumed, gone or failed', () => {
    const lines: PausedLine[] = [
      pauseLine(1),
      pauseLine(2),
      event(2, {kind: 'stopped'}),
      pauseLine(3),
      event(3, {kind: 'stopped'}),
      event(3, {kind: 'resumed'}),
      pauseLine(4),
      event(4, {kind: 'stopped'}),
      event(4, {kind: 'resume-skipped', why: 'gone'}),
      pauseLine(5),
      event(5, {error: 'EPERM', kind: 'stop-failed'}),
      pauseLine(6),
      event(6, {kind: 'stopped'}),
      event(6, {error: 'ESRCH', kind: 'resume-failed'}),
    ];
    const folded = foldEpisode(lines, EPISODE);
    expect(folded.map((entry) => [entry.pause.pid, entry.status])).toEqual([
      [1, 'paused'],
      [2, 'stopped'],
      [3, 'resumed'],
      [4, 'gone'],
      [5, 'failed'],
      [6, 'failed'],
    ]);
    expect(folded[4]?.failedAt).toBe('stop');
    expect(folded[5]?.failedAt).toBe('resume');
    expect(folded[5]?.error).toBe('ESRCH');
    // A pause line with no outcome may have been signalled: it must be resumed.
    expect(folded.filter(needsResume).map((entry) => entry.pause.pid)).toEqual([
      1, 2, 6,
    ]);
  });

  test('only the named episode counts, and orphan events are ignored', () => {
    const other = '2026-11-27T10:00:00.000Z';
    const lines: PausedLine[] = [
      pauseLine(1, {episode: other}),
      event(1, {kind: 'stopped'}),
      pauseLine(2),
      {...event(2, {kind: 'stopped'}), episode: other},
    ];
    const folded = foldEpisode(lines, EPISODE);
    expect(folded.map((entry) => [entry.pause.pid, entry.status])).toEqual([
      [2, 'paused'],
    ]);
  });

  test('a reused pid (another start time) is a different process', () => {
    const lines: PausedLine[] = [
      pauseLine(7, {startedAt: 'Sat Nov 28 06:00:00 2026'}),
      {
        ...event(7, {kind: 'stopped'}),
        startedAt: 'Sat Nov 28 07:00:00 2026',
      },
    ];
    expect(foldEpisode(lines, EPISODE)[0]?.status).toBe('paused');
  });
});
