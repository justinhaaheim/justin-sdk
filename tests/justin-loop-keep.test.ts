/**
 * `--keep-final-session` (D19, home-base-4k2kc.1; the parent's design K1 to
 * K5): the run's final session is left running when its turn ended cleanly and
 * no successor can follow it. Everything else is stopped exactly as before.
 *
 * WHAT THIS FILE EXISTS TO PREVENT, in order of how badly it fails:
 *   1. A successor spawned, or a demand sent, onto a session the flag kept
 *      running (D6, D10). A kept session is NOT verified gone.
 *   2. The flag changing a run's result. A kept session's run must exit with
 *      the same code and the same stop reason as the run without the flag: the
 *      life daily run (`--max-sessions 1 --handoff-retries 0`, br unavailable)
 *      reads both.
 *   3. The flag changing anything with the flag OFF: no early bead read, no
 *      new line, no new ledger value.
 *
 * Every world here is the fake one in ./justin-loop-world.ts: nothing spawns a
 * process and nothing writes to the real state directory.
 */

import {describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {resolve} from 'path';

import {type BrRunner} from '../src/beads/br';
import {stripAnsi} from '../src/check-runner';
import {
  decideAfterSession,
  decideKeepFinalSession,
  DEFAULT_OPTIONS,
  isVerifiedGone,
  type JustinLoopOptions,
  type KeepDecision,
  refusesToSpawn,
  scanHandoffBeads,
  type SessionOutcome,
  type StopOutcome,
} from '../src/justin-loop/runner';
import {
  beadFrom,
  type BeadSpec,
  listJson,
  type LoopResult,
  resumes,
  runLoop,
  spawns,
} from './justin-loop-world';

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

/** Everything from the run summary's header on, colour removed. */
function summaryOf(stdout: string): string {
  const plain = stripAnsi(stdout);
  const at = plain.lastIndexOf('── run summary ──');
  if (at < 0) throw new Error('the run printed no run summary');
  return plain.slice(at);
}

/** The summary's `stopped` line: the run's stop reason, verbatim. */
function stopReason(stdout: string): string {
  const line = /^\s*stopped\s{2,}(.*)$/mu.exec(summaryOf(stdout));
  if (line?.[1] == null) throw new Error('the run summary has no stopped line');
  return line[1];
}

/** The summary's `kept` line, or null when it has none. */
function keptLine(stdout: string): string | null {
  return /^\s*kept\s{2,}(.*)$/mu.exec(summaryOf(stdout))?.[1] ?? null;
}

const KEEP_NOTE = 'left running by --keep-final-session —';

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// ---------------------------------------------------------------------------
// K2: the decision, over every verdict
// ---------------------------------------------------------------------------

/** A real verdict, built the way the runner builds it: scan, then decide. */
function verdictOf(scan: BeadSpec[] | 'unavailable'): SessionOutcome {
  const br: BrRunner = () =>
    scan === 'unavailable'
      ? {
          ok: false,
          reason: 'br exited 1: no beads workspace',
          stderr: null,
          stdout: '',
        }
      : {ok: true, reason: null, stderr: null, stdout: listJson(scan)};
  return decideAfterSession(scanHandoffBeads('/repo', br), 'the-arc-1');
}

const VERDICTS: {
  kind: SessionOutcome['kind'];
  scan: BeadSpec[] | 'unavailable';
  sub?: 'no-handoff' | 'invalid-handoff';
}[] = [
  {kind: 'continue', scan: [beadFrom('h1', {from: 'the-arc-1'})]},
  {
    kind: 'done',
    scan: [beadFrom('h1', {disposition: 'done', from: 'the-arc-1'})],
  },
  {
    kind: 'blocked',
    scan: [
      beadFrom('h1', {
        disposition: 'blocked',
        from: 'the-arc-1',
        openQuestions: ['Which repo?'],
      }),
    ],
  },
  {
    kind: 'multiple',
    scan: [
      beadFrom('h1', {from: 'the-arc-1'}),
      beadFrom('h2', {from: 'the-arc-1'}),
    ],
  },
  {kind: 'enforce', scan: [], sub: 'no-handoff'},
  {
    kind: 'enforce',
    scan: [{id: 'bad', notes: 'not a handoff', title: 'HANDOFF: bad'}],
    sub: 'invalid-handoff',
  },
  {kind: 'br-unavailable', scan: 'unavailable'},
];

/**
 * The expected answer for every verdict, written out rather than recomputed,
 * so the table cannot drift into agreeing with a broken rule.
 * Columns: [not last, retries 0] [not last, retries 3] [last, retries 0]
 * [last, retries 3].
 */
const GRID: {handoffRetries: number; lastAllowed: boolean}[] = [
  {handoffRetries: 0, lastAllowed: false},
  {handoffRetries: 3, lastAllowed: false},
  {handoffRetries: 0, lastAllowed: true},
  {handoffRetries: 3, lastAllowed: true},
];

const EXPECTED: Record<string, KeepDecision['kind'][]> = {
  blocked: ['stop', 'stop', 'stop', 'stop'],
  'br-unavailable': ['stop', 'stop', 'keep', 'keep'],
  continue: ['stop', 'stop', 'keep', 'keep'],
  done: ['keep', 'keep', 'keep', 'keep'],
  'enforce/invalid-handoff': ['stop', 'stop', 'keep', 'stop'],
  'enforce/no-handoff': ['stop', 'stop', 'keep', 'stop'],
  multiple: ['stop', 'stop', 'keep', 'keep'],
};

describe('decideKeepFinalSession — the pure rule (K2)', () => {
  for (const v of VERDICTS) {
    const name = v.sub == null ? v.kind : `${v.kind}/${v.sub}`;
    test(`${name}: keep or stop, by last-allowed and retries`, () => {
      const want = EXPECTED[name];
      if (want == null) throw new Error(`no EXPECTED row for ${name}`);
      const verdict = verdictOf(v.scan);
      // The fixture is the verdict it says it is, or the row below means nothing.
      expect(verdict.kind).toBe(v.kind);
      if (v.sub != null) {
        expect(verdict.kind === 'enforce' ? verdict.sub : null).toBe(v.sub);
      }
      const got = GRID.map(
        (cell) => decideKeepFinalSession({...cell, verdict}).kind,
      );
      expect(got).toEqual(want);
    });
  }

  test('a keep always says why, naming the done bead when there is one', () => {
    const done = decideKeepFinalSession({
      handoffRetries: 3,
      lastAllowed: false,
      verdict: verdictOf([
        beadFrom('hoff-7', {disposition: 'done', from: 'the-arc-1'}),
      ]),
    });
    expect(done).toEqual({
      kind: 'keep',
      why: 'its handoff hoff-7 says done, so no successor will be dispatched',
    });
    const last = decideKeepFinalSession({
      handoffRetries: 0,
      lastAllowed: true,
      verdict: verdictOf('unavailable'),
    });
    expect(last.kind === 'keep' ? last.why : '').toContain(
      'last allowed session',
    );
  });
});

// ---------------------------------------------------------------------------
// K5: the spawn guard
// ---------------------------------------------------------------------------

describe('refusesToSpawn — the spawn guard with its one exception (K5)', () => {
  const OUTCOMES: StopOutcome[] = [
    'already-gone',
    'stopped',
    'no-pid',
    'kill-failed',
    'unverified',
    'kept',
  ];

  test('`kept` is never verified gone', () => {
    expect(isVerifiedGone('kept')).toBe(false);
  });

  test('only verified-gone outcomes pass, plus a kept LAST allowed session', () => {
    const table = OUTCOMES.map((o) => [
      o,
      refusesToSpawn(o, false),
      refusesToSpawn(o, true),
    ]);
    expect(table).toEqual([
      ['already-gone', false, false],
      ['stopped', false, false],
      ['no-pid', true, true],
      ['kill-failed', true, true],
      ['unverified', true, true],
      // Kept anywhere but last: refuse rather than spawn onto it.
      ['kept', true, false],
    ]);
  });
});

// ---------------------------------------------------------------------------
// The life-shaped run (the one that asked for this)
// ---------------------------------------------------------------------------

describe('LIFE-SHAPED: --max-sessions 1 --handoff-retries 0, br unavailable, ended', () => {
  /**
   * The life daily run, as its ledger records it (12/15 to 12/17): one session,
   * no demands, and a bead read that always fails (br is disabled there), so
   * every row says `br-unavailable` and the run exits 2.
   */
  async function life(keepFinalSession: boolean): Promise<LoopResult> {
    return await runLoop({
      opts: {
        handoffRetries: 0,
        keepFinalSession,
        label: 'daily-loop',
        maxSessions: 1,
      },
      scans: ['unavailable', 'unavailable'],
    });
  }

  test('the session is kept: no `claude stop`, ledger stop=kept, a kept line', async () => {
    const on = await life(true);
    expect(on.stopCalls).toEqual([]);
    expect(on.signals).toEqual([]);
    expect(on.events).toEqual(['br:list', 'dispatch:spawn', 'br:list']);
    expect(on.ledger).toHaveLength(1);
    expect(on.ledger[0]?.outcome).toBe('br-unavailable');
    expect(on.ledger[0]?.stopOutcome).toBe('kept');
    expect(on.ledger[0]?.fullSessionId).toBe('sess-1-full-uuid');
    expect(on.stdout).toContain('stop=kept');
    expect(on.stdout).not.toContain('verified gone');
    expect(count(stripAnsi(on.stdout), KEEP_NOTE)).toBe(1);
    expect(keptLine(on.stdout)).toBe(
      'daily-loop-1 was left running by --keep-final-session (session sess-1-full-uuid). Stop it with: claude stop sess-1-full-uuid',
    );
  });

  test('exit 2 and the SAME stop reason as the same run without the flag', async () => {
    const on = await life(true);
    const off = await life(false);
    expect(off.exitCode).toBe(2);
    expect(on.exitCode).toBe(off.exitCode);
    expect(stopReason(on.stdout)).toBe(stopReason(off.stdout));
    expect(stopReason(on.stdout)).toContain('could not read the handoff beads');
    // The flag-off run is today's: stopped, verified, no kept line.
    expect(off.stopCalls).toEqual(['sess-1']);
    expect(off.ledger[0]?.stopOutcome).toBe('stopped');
    expect(keptLine(off.stdout)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Every verdict that keeps, through the whole loop (parent AC2)
// ---------------------------------------------------------------------------

describe('a kept run exits exactly as the same run without the flag', () => {
  const CASES: {
    maxSessions: number;
    name: string;
    opts?: Partial<JustinLoopOptions>;
    session: BeadSpec[] | 'unavailable';
  }[] = [
    {
      maxSessions: 3,
      name: 'done, not the last allowed session',
      session: [beadFrom('h-done', {disposition: 'done', from: 'the-arc-1'})],
    },
    {
      maxSessions: 1,
      name: 'done, the last allowed session',
      session: [beadFrom('h-done', {disposition: 'done', from: 'the-arc-1'})],
    },
    {
      maxSessions: 1,
      name: 'continue, the last allowed session',
      session: [beadFrom('h-cont', {from: 'the-arc-1'})],
    },
    {
      maxSessions: 1,
      name: 'multiple, the last allowed session',
      session: [
        beadFrom('h-a', {from: 'the-arc-1'}),
        beadFrom('h-b', {from: 'the-arc-1'}),
      ],
    },
    {
      maxSessions: 1,
      name: 'no handoff with --handoff-retries 0, the last allowed session',
      opts: {handoffRetries: 0},
      session: [],
    },
    {
      maxSessions: 1,
      name: 'an unreadable handoff with --handoff-retries 0, the last allowed session',
      opts: {handoffRetries: 0},
      session: [{id: 'bad', notes: 'not a handoff', title: 'HANDOFF: bad'}],
    },
    {
      maxSessions: 1,
      name: 'br unavailable, the last allowed session',
      session: 'unavailable',
    },
  ];

  for (const c of CASES) {
    test(c.name, async () => {
      const run = (keepFinalSession: boolean): Promise<LoopResult> =>
        runLoop({
          opts: {
            label: 'the-arc',
            maxSessions: c.maxSessions,
            ...c.opts,
            keepFinalSession,
          },
          // Start of run, then the one read of session 1's beads.
          scans: [[], c.session],
        });
      const on = await run(true);
      const off = await run(false);

      expect(on.stopCalls).toEqual([]);
      expect(on.ledger[0]?.stopOutcome).toBe('kept');
      expect(on.ledger.map((r) => r.outcome)).toEqual(
        off.ledger.map((r) => r.outcome),
      );
      expect(on.exitCode).toBe(off.exitCode);
      expect(stopReason(on.stdout)).toBe(stopReason(off.stdout));
      expect(on.stdout).not.toContain('REFUSING');
      expect(keptLine(on.stdout)).toContain('claude stop sess-1-full-uuid');

      expect(off.stopCalls).toEqual(['sess-1']);
      expect(keptLine(off.stdout)).toBeNull();
    });
  }

  test('no full session id: the kept line says UNKNOWN and names the short id', async () => {
    const r = await runLoop({
      opts: {keepFinalSession: true, label: 'the-arc', maxSessions: 1},
      scans: [[], [beadFrom('h', {disposition: 'done', from: 'the-arc-1'})]],
      sessions: [{noSessionId: true}],
    });
    expect(r.ledger[0]?.stopOutcome).toBe('kept');
    expect(r.ledger[0]?.fullSessionId).toBeNull();
    const line = keptLine(r.stdout) ?? '';
    expect(line).toContain('full session id is UNKNOWN');
    expect(line).toContain('claude stop sess-1');
    // Never an empty id after the command.
    expect(line).not.toMatch(/claude stop\s*$/u);
    expect(line).not.toContain('null');
  });
});

// ---------------------------------------------------------------------------
// The chain: a session followed by a successor is stopped first (K7's shape)
// ---------------------------------------------------------------------------

describe('a two-session chain with the flag', () => {
  test('session 1 is stopped and verified before session 2 is dispatched; session 2 is kept', async () => {
    const r = await runLoop({
      opts: {keepFinalSession: true, label: 'the-arc', maxSessions: 2},
      scans: [
        [], // start of run
        [beadFrom('hoff-1', {from: 'the-arc-1'})], // session 1, early read
        [beadFrom('hoff-1', {from: 'the-arc-1'})], // session 1, after its stop
        [beadFrom('hoff-2', {disposition: 'done', from: 'the-arc-2'})], // session 2
      ],
    });
    expect(r.events).toEqual([
      'br:list', // start-of-run scan
      'dispatch:spawn', // session 1
      'br:list', // its early read: continue, not last → not kept
      'stop:sess-1', // so it is stopped…
      'br:list', // …and read again, exactly as without the flag
      'dispatch:spawn', // session 2, off a verified-gone predecessor
      'br:list', // its early read: done → kept, no second read
      'br:close', // the done bead (D14)
    ]);
    expect(r.ledger.map((row) => row.stopOutcome)).toEqual(['stopped', 'kept']);
    expect(r.ledger.map((row) => row.outcome)).toEqual(['continue', 'done']);
    expect(r.stopCalls).toEqual(['sess-1']);
    expect(spawns(r.dispatches)).toHaveLength(2);
    expect(r.exitCode).toBe(0);
    // The stop of session 1 was CONFIRMED, before the second dispatch.
    const plain = stripAnsi(r.stdout);
    expect(plain.indexOf('verified gone')).toBeGreaterThan(-1);
    expect(plain.indexOf('verified gone')).toBeLessThan(plain.indexOf('#2/2'));
    expect(keptLine(r.stdout)).toBe(
      'the-arc-2 was left running by --keep-final-session (session sess-2-full-uuid). Stop it with: claude stop sess-2-full-uuid',
    );
  });
});

describe('the last allowed session is the run’s position, never the arc’s number', () => {
  test('a run that picks up a handoff keeps its one session (position 1, arc number 2)', async () => {
    const r = await runLoop({
      ledgerSeed: [{fullSessionId: 'prev-full-uuid', label: 'the-arc-1'}],
      opts: {keepFinalSession: true, label: 'the-arc', maxSessions: 1},
      scans: [
        [beadFrom('hoff-1', {from: 'the-arc-1'})], // waiting: picked up
        [beadFrom('hoff-2', {from: 'the-arc-2'})], // the session's early read
        [beadFrom('hoff-2', {from: 'the-arc-2'})], // read again if stopped
      ],
    });
    expect(r.ledger).toHaveLength(1);
    expect(r.ledger[0]?.label).toBe('the-arc-2');
    expect(r.ledger[0]?.n).toBe(2);
    expect(r.ledger[0]?.outcome).toBe('continue');
    expect(r.ledger[0]?.stopOutcome).toBe('kept');
    expect(r.stopCalls).toEqual([]);
    expect(r.exitCode).toBe(0);
    expect(keptLine(r.stdout)).toContain('the-arc-2 was left running');
  });
});

// ---------------------------------------------------------------------------
// Endings that are never kept: stopped exactly as before (parent AC3)
// ---------------------------------------------------------------------------

/** The same world with the flag on and off must produce the same run. */
async function bothWays(
  spec: Omit<Parameters<typeof runLoop>[0], 'opts'> & {
    opts: Partial<JustinLoopOptions>;
  },
): Promise<{off: LoopResult; on: LoopResult}> {
  const on = await runLoop({
    ...spec,
    opts: {...spec.opts, keepFinalSession: true},
  });
  const off = await runLoop({
    ...spec,
    opts: {...spec.opts, keepFinalSession: false},
  });
  return {off, on};
}

function expectSameRun(on: LoopResult, off: LoopResult): void {
  expect(on.events).toEqual(off.events);
  expect(on.ledger).toEqual(off.ledger);
  expect(on.stdout).toBe(off.stdout);
  expect(on.stderr).toBe(off.stderr);
  expect(on.exitCode).toBe(off.exitCode);
  expect(on.stopCalls).toContain('sess-1');
  expect(on.ledger[0]?.stopOutcome).not.toBe('kept');
  expect(keptLine(on.stdout)).toBeNull();
}

/**
 * Every world below hands back a `done` bead and makes session 1 the LAST
 * allowed one: the two facts that WOULD keep it. Only the ending stops that.
 */
const DONE_AND_LAST = [
  [], // start of run
  [beadFrom('hoff-9', {disposition: 'done', from: 'the-arc-1'})],
  [beadFrom('hoff-9', {disposition: 'done', from: 'the-arc-1'})],
  [beadFrom('hoff-9', {disposition: 'done', from: 'the-arc-1'})],
];

describe('the flag never keeps a session that did not end cleanly', () => {
  test('timeout: stopped and verified, exactly as without the flag', async () => {
    const {off, on} = await bothWays({
      opts: {label: 'the-arc', maxSessions: 1, pollSec: 60, timeoutMin: 5},
      scans: DONE_AND_LAST,
      sessions: [{worksForPolls: 10_000}],
    });
    expect(on.stdout).toContain('(--timeout-min)');
    expect(on.ledger[0]?.stopOutcome).toBe('stopped');
    expectSameRun(on, off);
  });

  test('handoff-settled: stopped and verified, exactly as without the flag', async () => {
    const {off, on} = await bothWays({
      opts: {
        handoffSettleMin: 1,
        label: 'the-arc',
        maxSessions: 1,
        pollSec: 60,
      },
      scans: DONE_AND_LAST,
      sessions: [{worksForPolls: 500}],
    });
    expect(on.ledger[0]?.outcome).toBe('handoff-settled');
    expect(on.ledger[0]?.stopOutcome).toBe('stopped');
    expectSameRun(on, off);
  });

  test('blocked-timeout: stopped and verified, exactly as without the flag', async () => {
    const {off, on} = await bothWays({
      opts: {blockedWaitMin: 5, label: 'the-arc', maxSessions: 1, pollSec: 60},
      scans: DONE_AND_LAST,
      sessions: [{state: 'blocked', worksForPolls: 10_000}],
    });
    expect(on.ledger[0]?.outcome).toBe('blocked');
    expect(stopReason(on.stdout)).toContain('waited 5m for an answer');
    expect(on.ledger[0]?.stopOutcome).toBe('stopped');
    expectSameRun(on, off);
  });

  test('agents-unreadable: stopped (unverified), exactly as without the flag', async () => {
    const {off, on} = await bothWays({
      agentsReadable: () => false,
      opts: {label: 'the-arc', maxSessions: 1},
      scans: DONE_AND_LAST,
    });
    expect(on.ledger[0]?.outcome).toBe('agents-unreadable');
    expect(on.ledger[0]?.stopOutcome).toBe('unverified');
    expectSameRun(on, off);
  });
});

describe('the flag never keeps a session a successor or a demand would follow', () => {
  test('a BLOCKED handoff as the last allowed session is stopped', async () => {
    const blocked = beadFrom('hoff-b', {
      disposition: 'blocked',
      from: 'the-arc-1',
      openQuestions: ['Which repo?'],
    });
    const r = await runLoop({
      opts: {keepFinalSession: true, label: 'the-arc', maxSessions: 1},
      // Start, the early read, then the read after the stop.
      scans: [[], [blocked], [blocked]],
    });
    expect(r.events).toEqual([
      'br:list',
      'dispatch:spawn',
      'br:list', // early read: blocked → not kept
      'stop:sess-1',
      'br:list',
    ]);
    expect(r.stopCalls).toEqual(['sess-1']);
    expect(r.ledger[0]?.outcome).toBe('blocked');
    expect(r.ledger[0]?.stopOutcome).toBe('stopped');
    expect(r.exitCode).toBe(2);
    expect(keptLine(r.stdout)).toBeNull();
  });

  test('no handoff with --handoff-retries above 0: stopped, THEN demanded, as today', async () => {
    const spec = {
      opts: {handoffRetries: 3, label: 'the-arc', maxSessions: 1},
      sessionScans: [
        [beadFrom('hoff-d', {disposition: 'done', from: 'the-arc-1'})],
      ],
    };
    const on = await runLoop({
      opts: {...spec.opts, keepFinalSession: true},
      // Start, the early read, the read after the stop, the demanded turn's.
      scans: [[], [], [], ...spec.sessionScans],
    });
    const off = await runLoop({
      opts: {...spec.opts, keepFinalSession: false},
      scans: [[], [], ...spec.sessionScans],
    });

    expect(on.events).toEqual([
      'br:list',
      'dispatch:spawn',
      'br:list', // early read: enforce with retries 3 → not kept
      'stop:sess-1', // stopped and verified BEFORE it is woken (D10)
      'br:list',
      'dispatch:resume', // the demand
      'stop:sess-1', // the demanded turn is stopped as always
      'br:list',
      'br:close',
    ]);
    // Without the flag: the same, minus the early read.
    expect(off.events).toEqual([
      ...on.events.slice(0, 2),
      ...on.events.slice(3),
    ]);
    expect(resumes(on.dispatches)).toHaveLength(1);
    expect(spawns(on.dispatches)).toHaveLength(1);
    expect(on.stdout).not.toContain('REFUSING TO DEMAND');
    expect(on.ledger).toEqual(off.ledger);
    expect(on.ledger[0]?.demands).toBe(1);
    expect(on.ledger[0]?.stopOutcome).toBe('stopped');
    expect(on.exitCode).toBe(off.exitCode);
    expect(keptLine(on.stdout)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The flag off: today's path, byte for byte (parent AC4)
// ---------------------------------------------------------------------------

describe('with the flag off, nothing changes', () => {
  test('it is off by default', () => {
    expect(DEFAULT_OPTIONS.keepFinalSession).toBe(false);
  });

  for (const [name, opts] of [
    ['the default', {}],
    ['--keep-final-session false', {keepFinalSession: false}],
  ] as const) {
    test(`${name}: the stop comes BEFORE any bead read, and every session is stopped`, async () => {
      const r = await runLoop({
        opts: {label: 'the-arc', maxSessions: 1, ...opts},
        scans: [
          [],
          [beadFrom('hoff-9', {disposition: 'done', from: 'the-arc-1'})],
        ],
      });
      expect(r.events).toEqual([
        'br:list', // start of run
        'dispatch:spawn',
        'stop:sess-1', // stop first (D6)…
        'br:list', // …then the one read
        'br:close',
      ]);
      expect(r.ledger[0]?.stopOutcome).toBe('stopped');
      expect(stripAnsi(r.stdout)).not.toContain('keep-final-session');
    });
  }
});

// ---------------------------------------------------------------------------
// K1: the flag is on the command, by its exact name
// ---------------------------------------------------------------------------

describe('justin-loop --help', () => {
  test('lists --keep-final-session, a boolean that defaults to false', () => {
    const proc = spawnSync('bun', [CLI, 'justin-loop', '--help'], {
      encoding: 'utf-8',
      timeout: 60_000,
    });
    // Collapsed: yargs wraps help by the checkout's path length (CLAUDE.md).
    const help = `${proc.stdout ?? ''}${proc.stderr ?? ''}`.replace(
      /\s+/gu,
      ' ',
    );
    expect(proc.status).toBe(0);
    expect(help).toContain(
      '--keep-final-session Leave the run’s final session running',
    );
    expect(help).toMatch(
      /--keep-final-session [^[]*\[boolean\] \[default: false\]/u,
    );
  });
});
