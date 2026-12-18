/**
 * The runner says it is alive while it waits, and the stop ladder narrates
 * itself as it climbs (home-base-a1go, design items 4 and 5).
 *
 * WHY BOTH ARE THE SAME BUG. On 2026-09-10 an e2e run printed its
 * `background <id>` line and then nothing for 717s. Bounding every child call
 * (dispatch 1a/1b) stops the runner from being STUCK; it does nothing about the
 * runner LOOKING stuck, and a human watching a silent terminal cannot tell the
 * two apart. Two channels fix that:
 *
 *   - `watchSession` writes one dim liveness line per LIVENESS_INTERVAL_MS of
 *     session time, naming the elapsed minutes, the poll count, the last row it
 *     actually read and whether `claude agents` can be read at all;
 *   - `stopAndVerify` writes each ladder note THE MOMENT it is made instead of
 *     handing the array back for the caller to print afterwards. With 60s
 *     per-call bounds a wedged daemon makes the full ladder (4 rungs ×
 *     STOP_VERIFY_POLLS polls) about half an hour long, and every second of it
 *     used to be silent.
 *
 * HOW: the fake clock advances by exactly the duration of each `sleep`, so
 * "61 seconds of watching" costs microseconds and nothing spawns a process.
 *
 * NEGATIVE CONTROLS, each run once and each reddening exactly one assertion
 * (recorded in home-base-a1go's notes):
 *   - liveness emitted every poll instead of every interval → the "30s of
 *     watching is silent" test failed on `0` received `3`;
 *   - the interval comparison flipped to `>` → the 60s test failed on exactly
 *     one line, received 0;
 *   - `lastSeen`/`everRead` collapsed so a never-read listing printed `no row`
 *     → the unreadable test failed on the `no row` assertion only;
 *   - the notes pushed without writing (the pre-a1go shape) → the streaming
 *     test failed on the first sleep snapshot, received '';
 *   - the post-hoc `for (const note of stop.notes)` print loop put back in
 *     `runJustinLoop` → the exactly-once test failed with 2 occurrences.
 */

import {afterEach, describe, expect, test} from 'bun:test';

import {
  type AgentRow,
  type BootContext,
  DEFAULT_OPTIONS,
  type JustinLoopOptions,
  LIVENESS_INTERVAL_MS,
  type RunnerDeps,
  runSession,
  stopAndVerify,
  type StopDeps,
} from '../src/justin-loop/runner';
import {
  beadFrom,
  idlessRows,
  ledgerReaderNeverCalled,
  lookupThroughParser,
  runLoop,
  transcriptProbeUnavailable,
} from './justin-loop-world';
import {createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function agentRow(over: Partial<AgentRow> = {}): AgentRow {
  return {
    id: 'sim-1',
    name: '2026-09-08 04:30 the-arc-1',
    pid: 4242,
    sessionId: 'sim-1-34c4-435b-b21f-4289486061a0',
    state: 'working',
    status: 'idle',
    waitingFor: null,
    ...over,
  };
}

const WORKING = agentRow();
const DONE = agentRow({state: 'done', status: 'idle'});

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

interface Watched {
  /** Simulated seconds from dispatch to return. */
  elapsedSec: number;
  polls: number;
  stdout: string;
}

/**
 * Watch one session against a scripted `claude agents`, on a fake clock.
 *
 * `rowAt` is 1-based on the poll number; the sleep before each poll is the
 * loop's only consumer of time, so poll N happens at exactly `N × pollSec`.
 */
async function watch(spec: {
  /** The transcript probe (home-base-ttjq8). Default: unavailable. */
  activity?: RunnerDeps['sessionActivity'];
  /**
   * Raw rows the listing at poll N prints besides the watched row (33.16),
   * classified by the runner's own parser. Not with `malformedAt`.
   */
  extraRowsAt?: (poll: number) => Record<string, unknown>[];
  /** Rows the listing at poll N could not read (F7). Default 0. */
  malformedAt?: (poll: number) => number;
  maxPolls?: number;
  pollSec: number;
  rowAt: (poll: number) => AgentRow | null | 'unreadable';
}): Promise<Watched> {
  if (spec.extraRowsAt != null && spec.malformedAt != null) {
    throw new Error('set extraRowsAt or malformedAt, not both');
  }
  const sb = createSandbox();
  sandboxes.push(sb);

  const opts: JustinLoopOptions = {...DEFAULT_OPTIONS, pollSec: spec.pollSec};
  const boot: BootContext = {
    cwd: sb.path,
    label: 'the-arc-1',
    plan: {kind: 'fresh'},
    predecessorSessionId: null,
  };
  const maxPolls = spec.maxPolls ?? 100;

  let clock = 1_000_000;
  const started = clock;
  let polls = 0;
  let stdout = '';

  const deps: RunnerDeps = {
    appendLedgerRow: () => ({ok: true, reason: null}),
    br: () => ({ok: true, reason: null, stderr: null, stdout: '{"issues":[]}'}),
    dispatch: () =>
      Promise.resolve('backgrounded · sim-1 · 2026-09-08 04:30 the-arc-1\n'),
    findAgent: (_cwd, id) => {
      polls++;
      if (polls > maxPolls) {
        throw new Error(`watchSession did not terminate within ${maxPolls}`);
      }
      const row = spec.rowAt(polls);
      if (row === 'unreadable') {
        return Promise.resolve({
          ok: false,
          reason: 'claude agents --json exited 1',
        });
      }
      const extra = spec.extraRowsAt?.(polls);
      return Promise.resolve(
        extra == null
          ? {
              malformed: spec.malformedAt?.(polls) ?? 0,
              ok: true,
              row,
              skippedInteractive: 0,
            }
          : lookupThroughParser(id, row, extra),
      );
    },
    gitHead: () => Promise.resolve({ok: true, sha: 'abc123'}),
    notifyBlocked: () => {
      /* nothing is notified in the fake world */
    },
    now: () => clock,
    preflight: () => Promise.resolve([]),
    readLedgerSessionId: ledgerReaderNeverCalled,
    readUsage: () =>
      Promise.resolve({kind: 'failed', reason: 'no /usage in this fixture'}),
    sessionActivity: spec.activity ?? transcriptProbeUnavailable,
    signalPid: () => true,
    sleep: (ms: number) => {
      clock += ms;
      return Promise.resolve();
    },
    stopSession: () => Promise.resolve({detail: 'stopped sim-1', ok: true}),
    write: (text: string) => {
      stdout += text;
    },
    writeErr: () => {
      /* stderr is not asserted in this test */
    },
  };

  await runSession(sb.path, opts, 1, boot, 'sim name', deps);
  return {elapsedSec: (clock - started) / 1000, polls, stdout};
}

describe('liveness: a quiet session never looks like a wedged runner', () => {
  test('30 seconds of watching prints NO liveness line', async () => {
    // Three polls at 10s each. Under the interval, so the runner has nothing
    // worth saying — a line per poll would be noise, and noise is what gets
    // ignored when it matters.
    const w = await watch({
      pollSec: 10,
      rowAt: (poll) => (poll <= 2 ? WORKING : DONE),
    });
    expect(w.polls).toBe(3);
    expect(w.elapsedSec).toBe(30);
    expect(occurrences(w.stdout, 'watching ')).toBe(0);
  });

  test('crossing 60 seconds prints EXACTLY ONE line, naming what it measured', async () => {
    // Polls at 20/40/60/80s: the third crosses the interval, the run ends
    // before the second interval is due.
    const w = await watch({
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? WORKING : DONE),
    });
    expect(w.elapsedSec).toBe(80);
    expect(occurrences(w.stdout, 'watching ')).toBe(1);
    expect(w.stdout).toContain(
      'watching 1m · 3 polls · working/idle · agents ok',
    );
  });

  test('the interval is session time, not poll count', async () => {
    // The same 60s reached in twelve 5s polls prints the same single line —
    // the tick is driven by the clock, so `--poll-sec` cannot change how often
    // the runner speaks.
    const w = await watch({
      pollSec: 5,
      rowAt: (poll) => (poll <= 12 ? WORKING : DONE),
    });
    expect(LIVENESS_INTERVAL_MS).toBe(60_000);
    expect(occurrences(w.stdout, 'watching ')).toBe(1);
    expect(w.stdout).toContain('watching 1m · 12 polls ·');
  });

  test('malformed agents rows are COUNTED on the liveness line (F7)', async () => {
    // home-base-685h F7. A `claude agents --json` that starts returning rows
    // without ids used to be invisible: each one became a row with `id: ''`,
    // which matched nothing, so the tick said a calm "no row" while three real
    // sessions sat unread. The count is the only thing that makes it a fact.
    const w = await watch({
      malformedAt: () => 3,
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? WORKING : DONE),
    });
    expect(w.stdout).toContain('3 malformed rows');
  });

  test('a clean listing says NOTHING about malformed rows (F7)', async () => {
    // The ordinary line is byte-for-byte the one home-base-a1go shipped. A
    // "0 malformed rows" on every tick would be noise, and noise is what gets
    // ignored when the count is not zero.
    const w = await watch({
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? WORKING : DONE),
    });
    expect(w.stdout).not.toContain('malformed');
    expect(w.stdout).not.toContain('skipped');
    expect(w.stdout).toContain(
      'watching 1m · 3 polls · working/idle · agents ok\u001b[0m\n',
    );
  });

  test('one malformed row is singular (F7)', async () => {
    const w = await watch({
      malformedAt: () => 1,
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? WORKING : DONE),
    });
    expect(w.stdout).toContain('· 1 malformed row');
    expect(w.stdout).not.toContain('malformed rows');
  });

  test('id-less interactive rows are reported as SKIPPED, by kind, never as malformed (33.16)', async () => {
    // AC4 of home-base-1r6d.33.16: the rows no longer block anything, but the
    // line still says how many were skipped and what kind they were, so a
    // skip is never silent.
    const w = await watch({
      extraRowsAt: () => idlessRows(86),
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? WORKING : DONE),
    });
    expect(w.stdout).toContain(
      'watching 1m · 3 polls · working/idle · agents ok · 86 interactive rows skipped',
    );
    expect(w.stdout).not.toContain('malformed');
  });

  test('one skipped interactive row is singular (33.16)', async () => {
    const w = await watch({
      extraRowsAt: () => idlessRows(1),
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? WORKING : DONE),
    });
    expect(w.stdout).toContain('· 1 interactive row skipped');
    expect(w.stdout).not.toContain('interactive rows');
  });

  test('blocking and skipped rows are counted apart on one line (33.16)', async () => {
    // Two facts, two counts (critical rule 7): the background rows with no id
    // could be the watched session, the interactive ones could not.
    const w = await watch({
      extraRowsAt: () => [...idlessRows(86), ...idlessRows(2, 'background')],
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? WORKING : DONE),
    });
    expect(w.stdout).toContain(
      'agents ok · 2 malformed rows · 86 interactive rows skipped',
    );
  });

  test('an unreadable listing is reported as unreadable, with its streak and reason', async () => {
    // The case the line exists for: `claude agents` failing is exactly what a
    // wedge looks like from outside, and the streak is how close the session
    // is to being abandoned (AGENTS_FAILURE_LIMIT).
    const w = await watch({
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? 'unreadable' : DONE),
    });
    expect(w.stdout).toContain(
      'watching 1m · 3 polls · no listing read yet · agents unreadable ×3: claude agents --json exited 1',
    );
    // UNKNOWN IS NOT ABSENT (critical rule 6): a listing that has never been
    // read must not print as "there is no row", which is a measurement.
    expect(w.stdout).not.toContain('no row');
  });

  test('an unreadable listing still reports the last row actually seen', async () => {
    // Polls: 1 WORKING, then 2-4 unreadable, then done. The tick at 60s (poll
    // 3) knows two different things — the last state we measured, and that we
    // cannot measure it right now — and says both.
    const w = await watch({
      pollSec: 20,
      rowAt: (poll) => (poll === 1 ? WORKING : poll <= 4 ? 'unreadable' : DONE),
    });
    expect(w.stdout).toContain(
      'watching 1m · 3 polls · working/idle · agents unreadable ×2: claude agents --json exited 1',
    );
  });

  test('a blocked session says what it is blocked on', async () => {
    const blocked = agentRow({
      state: 'blocked',
      status: null,
      waitingFor: 'Which approach do you want?',
    });
    const w = await watch({
      pollSec: 20,
      rowAt: (poll) => (poll <= 3 ? blocked : DONE),
    });
    expect(w.stdout).toContain(
      'watching 1m · 3 polls · blocked: Which approach do you want? · agents ok',
    );
  });
});

describe('liveness: the transcript state on unreadable ticks (home-base-ttjq8, D6)', () => {
  /** One poll a minute, so every poll is a tick. Poll 1 reads the row. */
  const dark = (poll: number) =>
    poll === 1 ? WORKING : poll <= 7 ? ('unreadable' as const) : DONE;

  test('an excused tick names the transcript activity and the grace', async () => {
    const w = await watch({
      activity: (_cwd, _id, now) => ({
        at: now - 2 * 60_000,
        kind: 'active',
        source: 'main',
      }),
      pollSec: 60,
      rowAt: dark,
    });
    expect(w.stdout).toContain(
      'agents unreadable ×5: claude agents --json exited 1 · transcript active 2m ago (grace 15m)',
    );
    expect(w.stdout).toContain(
      'agents unreadable ×6: claude agents --json exited 1 · transcript active 2m ago (grace 15m)',
    );
    // Below the limit the probe is not asked, so the tick says nothing of it.
    expect(w.stdout).toContain(
      'agents unreadable ×4: claude agents --json exited 1\x1b',
    );
    // A readable tick's line is unchanged.
    expect(w.stdout).toContain(
      'watching 1m · 1 polls · working/idle · agents ok\x1b',
    );
  });

  test('a tick past the grace, an idle one and an unavailable one say so', async () => {
    const stale = await watch({
      activity: (_cwd, _id, now) => ({
        at: now - 20 * 60_000,
        kind: 'active',
        source: 'subagent',
      }),
      pollSec: 60,
      rowAt: dark,
    });
    expect(stale.stdout).toContain(
      '· transcript active 20m ago (a subagent), past the 15m grace',
    );
    const idle = await watch({
      activity: () => ({at: null, kind: 'idle'}),
      pollSec: 60,
      rowAt: dark,
    });
    expect(idle.stdout).toContain(
      '×5: claude agents --json exited 1 · transcript idle',
    );
    const unavailable = await watch({pollSec: 60, rowAt: dark});
    expect(unavailable.stdout).toContain(
      '· transcript unavailable: no transcript in this fixture',
    );
  });
});

describe('the stop ladder narrates itself as it climbs', () => {
  test('a note reaches the writer BEFORE the ladder returns', async () => {
    // The streaming claim, made observable: `confirmGone` sleeps before every
    // poll, so a snapshot of the output taken inside the first sleep is a
    // snapshot from the MIDDLE of the ladder. Pre-a1go that snapshot was empty
    // and everything arrived at once, minutes later.
    let out = '';
    const duringSleep: string[] = [];
    let stopped = false;
    const live: AgentRow = agentRow({id: 'sess-1', state: 'done'});

    const deps: StopDeps = {
      findAgent: () =>
        Promise.resolve({
          malformed: 0,
          ok: true,
          row: stopped ? null : live,
          skippedInteractive: 0,
        }),
      signalPid: () => true,
      sleep: () => {
        duringSleep.push(out);
        return Promise.resolve();
      },
      stopSession: () => {
        stopped = true;
        return Promise.resolve({detail: 'stopped sess-1', ok: true});
      },
      write: (text) => {
        out += text;
      },
    };

    const report = await stopAndVerify('/repo', 'sess-1', 0, deps);
    expect(report.outcome).toBe('stopped');
    expect(duringSleep.length).toBeGreaterThan(0);
    expect(duringSleep[0]).toContain('claude stop sess-1: stopped sess-1');

    // Every note, exactly once, and nothing in the output that is not a note.
    for (const note of report.notes) {
      expect(occurrences(out, note)).toBe(1);
    }
    expect(out.trimEnd().split('\n')).toHaveLength(report.notes.length);
  });

  test('an already-absent session still prints its one note', async () => {
    // The early return bypasses the ladder entirely; before the notes streamed,
    // this note was printed by the caller's loop, which is now gone.
    let out = '';
    const deps: StopDeps = {
      findAgent: () =>
        Promise.resolve({
          malformed: 0,
          ok: true,
          row: null,
          skippedInteractive: 0,
        }),
      signalPid: () => true,
      sleep: () => Promise.resolve(),
      stopSession: () => Promise.resolve({detail: 'unreachable', ok: true}),
      write: (text) => {
        out += text;
      },
    };
    const report = await stopAndVerify('/repo', 'sess-1', 0, deps);
    expect(report.outcome).toBe('already-gone');
    expect(report.notes).toHaveLength(1);
    expect(out).toContain('sess-1 was already absent from `claude agents`');
    expect(occurrences(out, 'was already absent')).toBe(1);
  });

  test('a whole run prints each ladder note exactly once', async () => {
    // End to end through the real `runJustinLoop`: the notes are written by the
    // ladder now, and the caller must NOT print the array again afterwards.
    const r = await runLoop({
      opts: {label: 'the-arc', maxSessions: 1},
      scans: [[], [beadFrom('hoff-1', {from: 'the-arc-1'})]],
    });
    expect(r.exitCode).toBe(0);
    expect(occurrences(r.stdout, 'claude stop sess-1: stopped sess-1')).toBe(1);
    expect(occurrences(r.stdout, 'verified gone: sess-1')).toBe(1);
  });
});
