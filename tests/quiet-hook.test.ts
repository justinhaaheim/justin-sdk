/**
 * Quiet mode's session hook (epic home-base-9uobg D17 to D22, D25; bead
 * home-base-9uobg.2). Every test writes under a fresh `QUIET_STATE_DIR` in the
 * temp dir, never the real `~/.local/state/quiet/`, and hands the hook a fake
 * process list, except the two marked as needing the sandbox off.
 */
import type {HookMessage} from '../src/hook-output';
import type {ChainRow, ProcessListing, QuietHookDeps} from '../src/quiet/hook';
import type {PausedLine, PauseLine, QuietState} from '../src/quiet/state';
import type {AlivePsRunner} from '../src/quiet/watchdog-alive';

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

import {
  findOwnClaude,
  parseArgsLines,
  quietSessionNoticeEnabled,
  realListProcesses,
  runQuietHook,
} from '../src/quiet/hook';
import {
  appendPausedLine as appendPausedLineWithLock,
  isClaudeProcess,
  OVERDUE_GRACE_MS,
  quietPaths,
  sessionMarkerPath,
  writeQuietState,
} from '../src/quiet/state';
import {
  parseWakeTime,
  readWakeTime,
  readWatchdogAlive,
} from '../src/quiet/watchdog-alive';

/** Fixture lines, written as `quiet on` and `quiet off` write them: holding the lock (K1). */
function appendPausedLine(
  env: Record<string, string>,
  line: PausedLine,
): ReturnType<typeof appendPausedLineWithLock> {
  return appendPausedLineWithLock(env, line, 'held');
}

const SRC = resolve(import.meta.dir, '..', 'src');
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'quiet-hook-test-'));
  made.push(dir);
  return dir;
}

/**
 * A state dir, a config home, an XDG state home, a home and a project dir,
 * all under one temp dir: a test that blanks QUIET_STATE_DIR still lands
 * under $TMPDIR (home-base-9uobg.7, the 2026-11-28 incident).
 */
function freshEnv(): Record<string, string> {
  const dir = freshDir();
  mkdirSync(join(dir, 'project'));
  return {
    CLAUDE_PROJECT_DIR: join(dir, 'project'),
    HOME: join(dir, 'home'),
    QUIET_STATE_DIR: join(dir, 'quiet'),
    XDG_CONFIG_HOME: join(dir, 'xdg'),
    XDG_STATE_HOME: join(dir, 'xdg-state'),
  };
}

test('[NC-isolated-hook] the test env resolves under the temp dir even with QUIET_STATE_DIR blanked', () => {
  const env = freshEnv();
  const {dir} = quietPaths({...env, QUIET_STATE_DIR: ''});
  expect(dir).toBe(join(env.XDG_STATE_HOME ?? '', 'quiet'));
  expect(dir.startsWith(tmpdir())).toBe(true);
});

const EPISODE = '2026-11-28T14:04:00.000Z';
const CLAUDE_START = 'Sat Nov 28 05:00:00 2026';
const MINE = {pid: 700, sessionId: 'sid-1', startedAt: CLAUDE_START};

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

const ENDED_STATE: QuietState = {
  ...ON_STATE,
  endedAt: '2026-11-28T14:40:00.000Z',
  endedBy: 'off',
  on: false,
};

const DURING = new Date('2026-11-28T14:30:00.000Z');
const AFTER = new Date('2026-11-28T15:00:00.000Z');

/** The hook (pid 900) under bun, sh, and claude 700. */
const CHAIN: ChainRow[] = [
  {
    args: '/sbin/launchd',
    comm: '/usr/sbin/launchd',
    pid: 1,
    ppid: 0,
    startedAt: 'x',
  },
  {
    args: 'claude --session-id sid-1',
    comm: '/Users/jhaa/.local/bin/claude',
    pid: 700,
    ppid: 1,
    startedAt: CLAUDE_START,
  },
  {
    args: '/bin/sh -c bun run justin-sdk hook',
    comm: '/bin/sh',
    pid: 800,
    ppid: 700,
    startedAt: 'y',
  },
  {
    args: 'bun run justin-sdk quiet hook',
    comm: '/Users/jhaa/.bun/bin/bun',
    pid: 900,
    ppid: 800,
    startedAt: 'z',
  },
];

function pause(
  pid: number,
  owner: PauseLine['owner'],
  over: Partial<PauseLine> = {},
): PauseLine {
  return {
    args: `node build.js ${pid}`,
    at: '2026-11-28T14:04:01.000Z',
    cpuPercent: 80,
    episode: EPISODE,
    executable: '/usr/local/bin/node',
    fgTty: null,
    jobCpuPercent: 95,
    jobRootArgs: `bun run build-${pid}`,
    jobRootPid: pid,
    jobRootStartedAt: `Sat Nov 28 06:00:0${pid % 10} 2026`,
    kind: 'pause',
    owner,
    pid,
    startedAt: `Sat Nov 28 06:00:0${pid % 10} 2026`,
    v: 1,
    ...over,
  };
}

function after(
  line: PauseLine,
  kind: 'resume-failed' | 'resumed' | 'stopped',
): PausedLine {
  const base = {
    at: '2026-11-28T14:40:00.000Z',
    episode: line.episode,
    pid: line.pid,
    startedAt: line.startedAt,
    v: 1 as const,
  };
  return kind === 'resume-failed'
    ? {...base, error: 'EPERM', kind}
    : {...base, kind};
}

interface Run {
  code: number;
  emitted: HookMessage[];
  listed: number;
  stderr: string;
}

function payload(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    cwd: '/nowhere',
    hook_event_name: 'PostToolBatch',
    session_id: 'sid-1',
    ...over,
  });
}

async function run(
  env: Record<string, string>,
  over: Partial<QuietHookDeps> & {stdin?: string} = {},
): Promise<Run> {
  const emitted: HookMessage[] = [];
  let listed = 0;
  let stderr = '';
  const listing: () => ProcessListing =
    over.listProcesses ?? (() => ({kind: 'listed', rows: CHAIN}));
  const code = await runQuietHook({
    emit: (message) => {
      emitted.push(message);
      return Promise.resolve();
    },
    env,
    now: () => DURING,
    readStdin: () => over.stdin ?? payload(),
    selfPid: 900,
    timeZone: 'UTC',
    // H3: no wake time unless a test says so; never the real sysctl.
    wakeTime: () => null,
    // E10: no watchdog is running unless a test says so.
    watchdogAlive: () => false,
    writeStderr: (text) => {
      stderr += text;
    },
    ...over,
    listProcesses: () => {
      listed += 1;
      return listing();
    },
  });
  return {code, emitted, listed, stderr};
}

function only(result: Run): string {
  expect(result.code).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.emitted).toHaveLength(1);
  return result.emitted[0]?.forClaude ?? '';
}

function silent(result: Run): void {
  expect(result.code).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.emitted).toEqual([]);
}

const ON_SENTENCE =
  'Quiet mode is on since 2:04pm, until 4:04pm at the latest. Justin is on a call. Busy processes started from cmux are paused, and a command of yours may hang until quiet mode ends. Do not kill or retry a command that seems stuck. Do not start builds, test suites or other heavy work until it ends.';

describe('no state file (D17)', () => {
  test('prints nothing, exits 0, reads no payload and runs no ps', async () => {
    const env = freshEnv();
    const result = await run(env, {
      readStdin: () => {
        throw new Error('the payload must not be read');
      },
    });
    silent(result);
    expect(result.listed).toBe(0);
    expect(existsSync(quietPaths(env).dir)).toBe(false);
  });
});

describe('on (D18)', () => {
  test('the on-message, once per session per episode, through the payload event', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    const first = await run(env);
    expect(only(first)).toBe(ON_SENTENCE);
    expect(first.emitted[0]?.event).toBe('PostToolBatch');
    expect(first.listed).toBe(0);
    expect(existsSync(sessionMarkerPath(env, EPISODE, 'sid-1', 'on'))).toBe(
      true,
    );

    silent(await run(env));
    silent(
      await run(env, {
        stdin: payload({hook_event_name: 'UserPromptSubmit'}),
      }),
    );
    // Another session is told on its own.
    const other = await run(env, {
      stdin: payload({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'sid-2',
      }),
    });
    expect(only(other)).toBe(ON_SENTENCE);
    expect(other.emitted[0]?.event).toBe('UserPromptSubmit');
  });

  test('a subagent is told on its own, once', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    expect(only(await run(env))).toBe(ON_SENTENCE);
    expect(only(await run(env, {stdin: payload({agent_id: 'a1b2'})}))).toBe(
      ON_SENTENCE,
    );
    silent(await run(env, {stdin: payload({agent_id: 'a1b2'})}));
  });

  test('lists the jobs this session owns: pid AND start time must match (D19)', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    appendPausedLine(env, pause(101, MINE));
    // Same pid as this session's claude, different start time: a reused pid.
    appendPausedLine(
      env,
      pause(102, {...MINE, startedAt: 'Fri Nov 27 05:00:00 2026'}),
    );
    appendPausedLine(env, pause(103, {...MINE, pid: 701}));
    appendPausedLine(env, pause(104, null));
    const result = await run(env);
    expect(only(result)).toBe(
      [
        ON_SENTENCE,
        'These commands of this session are paused:',
        '- `bun run build-101` (pid 101)',
      ].join('\n'),
    );
    expect(result.listed).toBe(1);
  });

  test('a job whose stop failed is not listed', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    const line = pause(101, MINE);
    appendPausedLine(env, line);
    appendPausedLine(env, {
      at: line.at,
      episode: EPISODE,
      error: 'ESRCH',
      kind: 'stop-failed',
      pid: 101,
      startedAt: line.startedAt,
      v: 1,
    });
    expect(only(await run(env))).toBe(ON_SENTENCE);
  });

  test('ps fails: the general message, never "owns nothing"', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    appendPausedLine(env, pause(101, MINE));
    const text = only(
      await run(env, {
        listProcesses: () => ({kind: 'failed', why: 'ps exited 1'}),
      }),
    );
    expect(text).toBe(
      `${ON_SENTENCE}\nThis hook could not tell which of the paused commands are this session's (ps exited 1).`,
    );
  });

  test('a listing without this hook is a failed listing, not "no owner"', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    appendPausedLine(env, pause(101, MINE));
    const text = only(
      await run(env, {
        listProcesses: () => ({
          kind: 'listed',
          rows: CHAIN.filter((row) => row.pid !== 900),
        }),
      }),
    );
    expect(text).toContain('could not tell which of the paused commands');
    expect(text).toContain('ps did not list this hook (pid 900)');
  });

  test('an unreadable paused.jsonl: the on-message says ownership is unknown', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    writeFileSync(quietPaths(env).paused, '{torn\n');
    const result = await run(env);
    expect(only(result)).toContain(
      "could not tell which of the paused commands are this session's (the record of paused commands cannot be read",
    );
    expect(result.listed).toBe(0);
  });
});

describe('past the deadline and still on (D21)', () => {
  test('the overdue message, once, in place of the on-message', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    // Three minutes past 4:04pm: past the grace (F5).
    const late = () => new Date('2026-11-28T16:07:00.000Z');
    expect(only(await run(env, {now: late}))).toBe(
      'Quiet mode passed its time limit at 4:04pm and is still on: its automatic resume did not run. Tell Justin to run `quiet off`.',
    );
    silent(await run(env, {now: late}));
  });

  test('a session told it was on is told again when the limit passes', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    expect(only(await run(env))).toBe(ON_SENTENCE);
    expect(
      only(await run(env, {now: () => new Date('2026-11-28T16:07:00.000Z')})),
    ).toContain('passed its time limit at 4:04pm');
  });

  test('[NC-F5-hook] within the grace past the deadline, no "automatic resume did not run" alarm', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    expect(only(await run(env))).toBe(ON_SENTENCE);
    // One second short of the grace: the watchdog's poll and resume may still be running.
    const justLate = new Date(
      Date.parse(ON_STATE.deadline) + OVERDUE_GRACE_MS - 1000,
    );
    silent(await run(env, {now: () => justLate}));
    expect(
      existsSync(sessionMarkerPath(env, EPISODE, 'sid-1', 'overdue')),
    ).toBe(false);
  });

  test('[NC-E10-ps] readWatchdogAlive: listed with its episode is alive; other args or unlisted is not; no line for this process, or a killed ps, is unknown', () => {
    const out =
      (stdout: string): AlivePsRunner =>
      () => ({
        error: null,
        signal: null,
        status: 0,
        stdout,
      });
    const listed = `  900 bun quiet hook\n 4242 bun quiet.ts watchdog --episode ${EPISODE}\n`;
    expect(readWatchdogAlive({}, ON_STATE, 900, out(listed))).toBe(true);
    expect(
      readWatchdogAlive({}, ON_STATE, 900, out(' 900 bun\n 4242 vim\n')),
    ).toBe(false);
    expect(readWatchdogAlive({}, ON_STATE, 900, out(' 900 bun\n'))).toBe(false);
    expect(readWatchdogAlive({}, ON_STATE, 900, out(''))).toBeNull();
    expect(
      readWatchdogAlive({}, ON_STATE, 900, () => ({
        error: null,
        signal: 'SIGKILL',
        status: null,
        stdout: '',
      })),
    ).toBeNull();
  });

  test('[NC-E10-hook] past the grace with a live watchdog: silent until 15 minutes past, then "has not finished"; a dead or unchecked one: "did not run"', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    expect(only(await run(env))).toBe(ON_SENTENCE);
    // A Mac waking from sleep 5 minutes past the deadline, before the watchdog's next poll.
    const woke = () => new Date('2026-11-28T16:09:00.000Z');
    let asked = 0;
    const alive = (): boolean => {
      asked += 1;
      return true;
    };
    silent(await run(env, {now: woke, watchdogAlive: alive}));
    expect(asked).toBe(1);
    expect(
      existsSync(sessionMarkerPath(env, EPISODE, 'sid-1', 'overdue')),
    ).toBe(false);
    const stuck = () => new Date('2026-11-28T16:20:00.000Z');
    expect(only(await run(env, {now: stuck, watchdogAlive: alive}))).toBe(
      'Quiet mode passed its time limit at 4:04pm and is still on: its automatic resume has not finished. Tell Justin to run `quiet off`.',
    );
    const other = freshEnv();
    writeQuietState(other, ON_STATE);
    expect(
      only(await run(other, {now: woke, watchdogAlive: () => null})),
    ).toContain('its automatic resume did not run');
  });

  test('[NC-H3-hook] a live watchdog, the deadline 20 minutes ago, a wake 1 minute ago: silent; with the wake time unreadable: "has not finished", as before', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    only(await run(env));
    const late = new Date('2026-11-28T16:24:00.000Z');
    let asked = 0;
    const wake = (): number => {
      asked += 1;
      return late.getTime() - 60_000;
    };
    const quiet = await run(env, {
      now: () => late,
      wakeTime: wake,
      watchdogAlive: () => true,
    });
    silent(quiet);
    expect(asked).toBe(1);
    expect(
      existsSync(sessionMarkerPath(env, EPISODE, 'sid-1', 'overdue')),
    ).toBe(false);
    expect(
      only(
        await run(env, {
          now: () => late,
          wakeTime: () => null,
          watchdogAlive: () => true,
        }),
      ),
    ).toContain('its automatic resume has not finished');
  });

  test('[NC-H3-parse] parseWakeTime reads sec and usec of the measured sysctl form; anything else, or sec 0, is null', () => {
    expect(
      parseWakeTime(
        '{ sec = 1795856310, usec = 149655 } Sat Nov 28 00:58:30 2026\n',
      ),
    ).toBe(1_795_856_310_149);
    expect(
      parseWakeTime('{ sec = 0, usec = 0 } Thu Jan  1 00:00:00 1970'),
    ).toBe(null);
    expect(parseWakeTime('')).toBeNull();
    expect(parseWakeTime('sysctl: unknown oid')).toBeNull();
    expect(
      readWakeTime(() => ({
        error: null,
        signal: null,
        status: 1,
        stdout: '{ sec = 1795856310, usec = 1 }',
      })),
    ).toBeNull();
  });
});

describe('[NC-H1-hook] the state file is missing while the record owes a resume (H1)', () => {
  test('each session is told once; a record that owes nothing says nothing; never used still reads one missing file and one missing stat', async () => {
    const env = freshEnv();
    const owed = pause(103, null);
    appendPausedLine(env, owed);
    appendPausedLine(env, after(owed, 'stopped'));
    const text = only(await run(env));
    expect(text).toBe(
      "Quiet mode's state file is missing, but its record shows processes that may still be paused. Tell Justin to run `quiet off`.",
    );
    expect(
      existsSync(
        // J6: keyed by the record's last episode.
        sessionMarkerPath(
          env,
          `state-missing-${owed.episode}`,
          'sid-1',
          'missing',
        ),
      ),
    ).toBe(true);
    silent(await run(env));
    // Another session is told too.
    expect(
      only(await run(env, {stdin: payload({session_id: 'sid-2'})})),
    ).toContain('state file is missing');
    // Nothing owed: silent.
    const done = freshEnv();
    appendPausedLine(done, owed);
    appendPausedLine(done, after(owed, 'resumed'));
    silent(await run(done));
    // An unreadable record with no state: told, with why.
    const broken = freshEnv();
    mkdirSync(quietPaths(broken).dir, {recursive: true});
    writeFileSync(quietPaths(broken).paused, 'not json\n');
    expect(only(await run(broken))).toContain(
      'its record of paused processes cannot be read',
    );
  });

  test('[NC-J6-marker] a second incident (another episode) in the same session is told again (S7)', async () => {
    const env = freshEnv();
    const first = pause(103, null);
    appendPausedLine(env, first);
    expect(only(await run(env))).toContain('state file is missing');
    silent(await run(env));
    const second = pause(104, null, {episode: '2026-11-28T16:00:00.000Z'});
    appendPausedLine(env, second);
    expect(only(await run(env))).toContain('state file is missing');
  });
});

describe('[NC-J8] the ended notice for a session told quiet was on (S8, S1 b)', () => {
  test('owed entries that are not this session’s, or a missing record: "may still be stopped"; nothing owed: the plain line', async () => {
    const owedEnv = freshEnv();
    writeQuietState(owedEnv, ON_STATE);
    // Justin's own tab job: no owner, still owed a resume.
    const tab = pause(101, null);
    appendPausedLine(owedEnv, tab);
    appendPausedLine(owedEnv, after(tab, 'stopped'));
    only(await run(owedEnv));
    writeQuietState(owedEnv, ENDED_STATE);
    expect(only(await run(owedEnv, {now: () => AFTER}))).toBe(
      'Quiet mode ended at 2:40pm. Some commands quiet mode paused may still be stopped. Tell Justin to run `quiet off`.',
    );
    // The record deleted (S1 b): never a plain "Quiet mode ended".
    const lost = freshEnv();
    writeQuietState(lost, ON_STATE);
    writeFileSync(quietPaths(lost).paused, '');
    only(await run(lost));
    rmSync(quietPaths(lost).paused);
    writeQuietState(lost, ENDED_STATE);
    expect(only(await run(lost, {now: () => AFTER}))).toContain(
      'may still be stopped',
    );
    // Everything resumed: the plain line.
    const done = freshEnv();
    writeQuietState(done, ON_STATE);
    appendPausedLine(done, tab);
    appendPausedLine(done, after(tab, 'resumed'));
    only(await run(done));
    writeQuietState(done, ENDED_STATE);
    expect(only(await run(done, {now: () => AFTER}))).toBe(
      'Quiet mode ended at 2:40pm.',
    );
  });
});

describe('ended (D20)', () => {
  test('[NC-H4] ownership unknown while an entry is owed a resume, or the record cannot be read: "may still be paused"; everything resumed: not said', async () => {
    const failing = (): ProcessListing => ({
      kind: 'failed',
      why: 'ps exited 1',
    });
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    const line = pause(103, {...MINE, pid: 701});
    appendPausedLine(env, line);
    appendPausedLine(env, after(line, 'stopped'));
    expect(
      only(await run(env, {listProcesses: failing, now: () => AFTER})),
    ).toContain(
      'Some of the commands it paused may still be paused. Tell Justin to run `quiet off`.',
    );
    const done = freshEnv();
    writeQuietState(done, ENDED_STATE);
    appendPausedLine(done, line);
    appendPausedLine(done, after(line, 'resumed'));
    expect(
      only(await run(done, {listProcesses: failing, now: () => AFTER})),
    ).not.toContain('may still be paused');
    const broken = freshEnv();
    writeQuietState(broken, ENDED_STATE);
    writeFileSync(quietPaths(broken).paused, 'not json\n');
    expect(only(await run(broken, {now: () => AFTER}))).toContain(
      'may still be paused',
    );
  });

  test('a session told it was on, owning nothing: one line, once', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    // J1: quiet on creates the record before it writes the state on.
    writeFileSync(quietPaths(env).paused, '');
    only(await run(env));
    writeQuietState(env, ENDED_STATE);
    const result = await run(env, {now: () => AFTER});
    expect(only(result)).toBe('Quiet mode ended at 2:40pm.');
    expect(result.listed).toBe(0);
    silent(await run(env, {now: () => AFTER}));
  });

  test('a session never told and owning nothing hears nothing', async () => {
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    appendPausedLine(env, pause(103, {...MINE, pid: 701}));
    const result = await run(env, {now: () => AFTER});
    silent(result);
    expect(result.listed).toBe(1);
    // [NC-F4] once ownership is known, a silent marker: the next runs list nothing.
    expect(existsSync(sessionMarkerPath(env, EPISODE, 'sid-1', 'ended'))).toBe(
      true,
    );
    const again = await run(env, {now: () => AFTER});
    silent(again);
    expect(again.listed).toBe(0);
  });

  test('ownership unknown (ps failed) is said once, and a later run does not list again', async () => {
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    appendPausedLine(env, pause(103, {...MINE, pid: 701}));
    const failing = (): ProcessListing => ({
      kind: 'failed',
      why: 'ps exited 1',
    });
    expect(
      only(await run(env, {listProcesses: failing, now: () => AFTER})),
    ).toContain('could not tell whether any of the commands');
    const again = await run(env, {listProcesses: failing, now: () => AFTER});
    silent(again);
    expect(again.listed).toBe(0);
  });

  test('a session owning paused jobs is told which, from when to when, told or not', async () => {
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    const first = pause(101, MINE);
    const second = pause(105, MINE);
    appendPausedLine(env, first);
    appendPausedLine(env, second);
    appendPausedLine(env, after(first, 'resumed'));
    appendPausedLine(env, after(second, 'resumed'));
    expect(only(await run(env, {now: () => AFTER}))).toBe(
      "Quiet mode ended at 2:40pm. These commands of yours were paused from 2:04pm to 2:40pm: `bun run build-101` (pid 101), `bun run build-105` (pid 105). A command that ran into Claude Code's time limit while paused was stopped: rerun it.",
    );
    silent(await run(env, {now: () => AFTER}));
  });

  test('jobs paused at different times each carry their own start', async () => {
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    appendPausedLine(env, pause(101, MINE));
    appendPausedLine(env, pause(105, MINE, {at: '2026-11-28T14:20:00.000Z'}));
    expect(only(await run(env, {now: () => AFTER}))).toContain(
      'were paused until 2:40pm: `bun run build-101` (pid 101) from 2:04pm, `bun run build-105` (pid 105) from 2:20pm.',
    );
  });

  test('a failed resume says the command may still be paused', async () => {
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    const line = pause(101, MINE);
    appendPausedLine(env, line);
    appendPausedLine(env, after(line, 'resume-failed'));
    expect(only(await run(env, {now: () => AFTER}))).toContain(
      '`bun run build-101` (pid 101) may still be paused. Tell Justin to run `quiet off`.',
    );
  });

  test('[NC-E11] an entry whose outcome the resume could not judge (no line) may still be paused; a resumed job beside it is not named', async () => {
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    const unjudged = pause(101, MINE);
    const done = pause(105, MINE);
    appendPausedLine(env, unjudged);
    appendPausedLine(env, after(unjudged, 'stopped'));
    appendPausedLine(env, done);
    appendPausedLine(env, after(done, 'stopped'));
    appendPausedLine(env, after(done, 'resumed'));
    const text = only(await run(env, {now: () => AFTER}));
    expect(text).toContain(
      '`bun run build-101` (pid 101) may still be paused. Tell Justin to run `quiet off`.',
    );
    expect(text).not.toContain('`bun run build-105` (pid 105) may still be');
  });

  test('ps fails: the general ended message, never "owns nothing"', async () => {
    const env = freshEnv();
    writeQuietState(env, ENDED_STATE);
    appendPausedLine(env, pause(101, MINE));
    expect(
      only(
        await run(env, {
          listProcesses: () => ({kind: 'failed', why: 'ps exited 1'}),
          now: () => AFTER,
        }),
      ),
    ).toBe(
      // H4: its one entry has no outcome, so it is owed a resume.
      "Quiet mode ended at 2:40pm. This hook could not tell whether any of the commands it paused were yours (ps exited 1). Some of the commands it paused may still be paused. Tell Justin to run `quiet off`. A command that ran into Claude Code's time limit while paused was stopped: rerun it.",
    );
  });

  test('the 6-hour window: told at 6 h, silent after, with no payload read', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    // J1: quiet on creates the record before it writes the state on.
    writeFileSync(quietPaths(env).paused, '');
    only(await run(env));
    writeQuietState(env, ENDED_STATE);
    const late = await run(env, {
      now: () => new Date('2026-11-28T20:40:00.001Z'),
      readStdin: () => {
        throw new Error('the payload must not be read');
      },
    });
    silent(late);
    expect(
      only(await run(env, {now: () => new Date('2026-11-28T20:40:00.000Z')})),
    ).toBe('Quiet mode ended at 2:40pm.');
  });
});

describe('an unreadable state file (D22)', () => {
  test('one message per session, with the path and why', async () => {
    const env = freshEnv();
    mkdirSync(quietPaths(env).dir, {recursive: true});
    writeFileSync(quietPaths(env).state, '{"v": 1, "on": tr');
    const text = only(await run(env));
    expect(text.split('\n')[0]).toBe(
      "Quiet mode's state file cannot be read, so processes may be paused. Tell Justin to run `quiet off`.",
    );
    expect(text).toContain(quietPaths(env).state);
    silent(await run(env));
  });
});

describe('the knob, componentConfig.quiet.sessionNotice (D25)', () => {
  test('false in the user file silences the hook', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    mkdirSync(join(env.XDG_CONFIG_HOME ?? '', 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(env.XDG_CONFIG_HOME ?? '', 'justin-sdk', 'config.json'),
      JSON.stringify({componentConfig: {quiet: {sessionNotice: false}}}),
    );
    silent(await run(env));
    expect(existsSync(sessionMarkerPath(env, EPISODE, 'sid-1', 'on'))).toBe(
      false,
    );
  });

  test('false in the project file silences the hook', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    writeFileSync(
      join(env.CLAUDE_PROJECT_DIR ?? '', 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {quiet: {sessionNotice: false}}}),
    );
    silent(await run(env));
  });

  test('the payload cwd is the project when CLAUDE_PROJECT_DIR is unset', () => {
    const env = freshEnv();
    const project = env.CLAUDE_PROJECT_DIR ?? '';
    writeFileSync(
      join(project, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {quiet: {sessionNotice: false}}}),
    );
    expect(quietSessionNoticeEnabled({env, projectRoot: project})).toBe(false);
    expect(quietSessionNoticeEnabled({env, projectRoot: null})).toBe(true);
  });

  test('an unreadable config file leaves it on', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    writeFileSync(
      join(env.CLAUDE_PROJECT_DIR ?? '', 'justin-sdk.config.json'),
      '{not json',
    );
    expect(only(await run(env))).toBe(ON_SENTENCE);
  });
});

describe('failures', () => {
  test('a throw exits 1 with one stderr line, prints nothing, and gives the marker back', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    const result = await run(env, {
      emit: () => Promise.reject(new Error('stdout closed\nsecond line')),
    });
    expect(result.code).toBe(1);
    expect(result.emitted).toEqual([]);
    expect(result.stderr).toBe(
      'justin-sdk quiet hook failed: stdout closed second line\n',
    );
    expect(result.stderr.split('\n')).toHaveLength(2);
    expect(existsSync(sessionMarkerPath(env, EPISODE, 'sid-1', 'on'))).toBe(
      false,
    );
    expect(only(await run(env))).toBe(ON_SENTENCE);
  });

  test('a throwing process lister exits 1 and prints nothing', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    appendPausedLine(env, pause(101, MINE));
    const result = await run(env, {
      listProcesses: () => {
        throw new Error('boom');
      },
    });
    expect(result.code).toBe(1);
    expect(result.emitted).toEqual([]);
    expect(result.stderr).toBe('justin-sdk quiet hook failed: boom\n');
  });

  test('a payload with no session id, while on, exits 1', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    const result = await run(env, {stdin: '{"hook_event_name":"Stop"}'});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('no usable session_id');
  });

  test('a marker that cannot be created: the message is still given, and says it may repeat', async () => {
    const env = freshEnv();
    writeQuietState(env, ON_STATE);
    mkdirSync(join(quietPaths(env).sessions, EPISODE), {recursive: true});
    chmodSync(join(quietPaths(env).sessions, EPISODE), 0o500);
    try {
      const text = only(await run(env));
      expect(text.startsWith(ON_SENTENCE)).toBe(true);
      expect(text).toContain(
        'This notice could not be recorded as given, so it may repeat',
      );
    } finally {
      chmodSync(join(quietPaths(env).sessions, EPISODE), 0o700);
    }
  });
});

describe('findOwnClaude', () => {
  test('stops at the first claude; launchd with none is "owns nothing"', () => {
    expect(findOwnClaude({kind: 'listed', rows: CHAIN}, 900)).toEqual({
      claude: {pid: 700, startedAt: CLAUDE_START},
      kind: 'known',
    });
    const noClaude = CHAIN.map((row) =>
      row.pid === 700 ? {...row, args: '-zsh', comm: '/bin/zsh'} : row,
    );
    expect(findOwnClaude({kind: 'listed', rows: noClaude}, 900)).toEqual({
      claude: null,
      kind: 'known',
    });
  });

  test('[NC-F9] claude is recognised by its args too, as the CLI does; args not read past the top is unknown', () => {
    // A claude started through node: the executable is node, the args' first word is claude.
    const viaNode = CHAIN.map((row) =>
      row.pid === 700
        ? {
            ...row,
            args: '/Users/jhaa/.local/bin/claude --session-id sid-1',
            comm: '/opt/homebrew/bin/node',
          }
        : row,
    );
    expect(findOwnClaude({kind: 'listed', rows: viaNode}, 900)).toEqual({
      claude: {pid: 700, startedAt: CLAUDE_START},
      kind: 'known',
    });
    expect(isClaudeProcess('/opt/homebrew/bin/node', 'claude -p x')).toBe(true);
    expect(isClaudeProcess('/bin/zsh', '-zsh')).toBe(false);
    // Without the args, that node could be claude: unknown, never "owns nothing".
    const unread = viaNode.map((row) => ({...row, args: null}));
    expect(findOwnClaude({kind: 'listed', rows: unread}, 900).kind).toBe(
      'unknown',
    );
  });

  test('[NC-F11-hook] an args line that starts with digits continues the record before it', () => {
    const args = parseArgsLines(
      '  700 claude --session-id sid-1\n  900 bun run x\n12 continued\n',
      [700, 900],
    );
    expect(args.get(900)).toBe('bun run x 12 continued');
    expect(args.has(12)).toBe(false);
  });

  test('a gap in the chain is unknown', () => {
    expect(
      findOwnClaude(
        {kind: 'listed', rows: CHAIN.filter((row) => row.pid !== 800)},
        900,
      ).kind,
    ).toBe('unknown');
  });
});

// Needs the Claude Code sandbox OFF: the sandbox denies `ps -ax` (D28).
describe('the real process list (sandbox off)', () => {
  test('lists this process, and the walk ends', () => {
    const listing = realListProcesses();
    if (listing.kind === 'failed') {
      throw new Error(`ps could not list processes: ${listing.why}`);
    }
    expect(listing.rows.some((row) => row.pid === process.pid)).toBe(true);
    expect(findOwnClaude(listing, process.pid).kind).toBe('known');
  });

  // home-base-92btj: each zone runs in a child bun process with TZ set in its
  // own environment, so the `ps` it runs inherits that zone unless
  // realListProcesses overrides it. This process's zone is never touched:
  // setting and deleting process.env.TZ here left every later test file in a
  // serial `bun test` in the machine's zone, where bun test's default is UTC.
  // Both children read the start time of this test process, which is the same
  // whatever zone reads it.
  test('[NC-F7-hook] start times do not depend on TZ', () => {
    const probe = [
      `import {realListProcesses} from ${JSON.stringify(join(SRC, 'quiet', 'hook.ts'))};`,
      'const listing = realListProcesses();',
      "if (listing.kind === 'failed') { console.error(listing.why); process.exit(2); }",
      'const pid = Number(process.env.QUIET_TZ_PROBE_PID);',
      'const row = listing.rows.find((r) => r.pid === pid);',
      'console.log(JSON.stringify(row?.startedAt ?? null));',
    ].join('\n');
    const startOfTestProcess = (zone: string): null | string => {
      const child = spawnSync(process.execPath, ['-e', probe], {
        encoding: 'utf8',
        env: {
          ...process.env,
          JUSTIN_SDK_HEALTH_NOTICES: 'off',
          QUIET_TZ_PROBE_PID: String(process.pid),
          TZ: zone,
        },
        timeout: 30_000,
      });
      if (child.status !== 0) {
        throw new Error(
          `the ${zone} probe exited ${String(child.status)}: ${child.stderr}`,
        );
      }
      return JSON.parse(child.stdout) as null | string;
    };
    const west = startOfTestProcess('America/Los_Angeles');
    const east = startOfTestProcess('Asia/Tokyo');
    expect(west).not.toBeNull();
    expect(east).toBe(west);
  });
});

describe('the cli.ts fast path, as a child process', () => {
  function cli(
    env: Record<string, string>,
    stdin: string,
    preloadOut: string | null,
  ) {
    return spawnSync(
      process.execPath,
      [
        ...(preloadOut == null
          ? []
          : [
              '--preload',
              join(import.meta.dir, 'quiet-hook-loaded.preload.ts'),
            ]),
        join(SRC, 'cli.ts'),
        'quiet',
        'hook',
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...env,
          JUSTIN_SDK_HEALTH_NOTICES: 'off',
          ...(preloadOut == null ? {} : {QUIET_HOOK_LOADED_OUT: preloadOut}),
        },
        input: stdin,
        timeout: 60_000,
      },
    );
  }

  test('no state file: no output, exit 0, and only quiet/hook.ts and quiet/state.ts load', () => {
    const env = freshEnv();
    const out = join(freshDir(), 'loaded.json');
    const result = cli(env, payload(), out);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
    const loaded = (JSON.parse(readFileSync(out, 'utf8')) as string[])
      .filter((path) => !path.endsWith('quiet-hook-loaded.preload.ts'))
      .map((path) => path.slice(SRC.length + 1))
      .sort();
    // The entry point (cli.ts) is never in require.cache (measured on bun
    // 1.4.5); everything it imports, statically or not, is.
    expect(loaded).toEqual(['quiet/hook.ts', 'quiet/state.ts']);
  });

  test('on: one hook JSON naming the event, then nothing for the same session', () => {
    const env = freshEnv();
    // The child reads the real clock: an episode that began a minute ago.
    const since = new Date(Date.now() - 60_000).toISOString();
    writeQuietState(env, {
      ...ON_STATE,
      deadline: new Date(Date.now() + 7_200_000).toISOString(),
      episode: since,
      since,
    });
    const first = cli(
      env,
      payload({hook_event_name: 'UserPromptSubmit'}),
      null,
    );
    expect(first.status).toBe(0);
    const json = JSON.parse(first.stdout) as {
      hookSpecificOutput: {additionalContext: string; hookEventName: string};
      systemMessage: string;
    };
    expect(json.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(json.hookSpecificOutput.additionalContext).toContain(
      'Do not kill or retry a command that seems stuck.',
    );
    expect(json.systemMessage).toBe(json.hookSpecificOutput.additionalContext);
    const second = cli(env, payload(), null);
    expect(second.status).toBe(0);
    expect(second.stdout).toBe('');
  });
});

// home-base-92btj: this file must leave the process's time zone as it found
// it, so the files after it in a serial `bun test` run in the same zone as
// they do alone. Keep this test last: bun runs a file's tests in order.
const ZONE_AT_LOAD = Intl.DateTimeFormat().resolvedOptions().timeZone;
const TZ_AT_LOAD = process.env.TZ;
test('leaves the process time zone and process.env.TZ as it found them', () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(ZONE_AT_LOAD);
  expect(process.env.TZ).toBe(TZ_AT_LOAD);
});
