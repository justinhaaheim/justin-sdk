/**
 * The status report by mod, SDK half (home-base-eoesm.3; epic home-base-eoesm
 * D2 to D5): `thread mod-report`'s decision and contract, the baseline that
 * counts a mod's snapshot by its turn, `thread status` in mod mode, and the
 * Stop-time checks. Synthetic fixtures only: one repo and one session under a
 * sandbox, with XDG_CONFIG_HOME and the threads state dir pointed into it.
 *
 * NEGATIVE CONTROLS: `bun run test:mod-report:controls` breaks each rule and
 * checks the named test fails. home-base-5igc3.83 (the view mod's marker; run
 * 2026-12-22): decideReportByModMode without the view-marker check ("5igc3.83
 * view missing" fails), accepting a view marker older than the previous turn
 * end ("5igc3.83 view stale" fails), without the unreadable-view check
 * ("5igc3.83 view unreadable" fails), and modModeFallbackLine silent on
 * viewNotLoaded ("5igc3.83 thread status: the runner without the view"
 * fails).
 */

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {
  answerWithoutPastedBlock,
  decideModReport,
  handoffSinceOf,
  type ModReportReads,
  NONE_QUESTION_ONLY,
  runThreadModReport,
  statusRanSinceOf,
  statusRunsSinceOf,
  STRIPPED_WORDS,
} from '../src/thread/mod-report';
import {
  decideReportByModMode,
  modLoadedMarkerPath,
  modModeFallbackLine,
  modReportLatestPath,
  modReportPendingDonePath,
  modReportPendingPath,
  modViewLoadedMarkerPath,
  readModMarker,
  readModPending,
  readModViewMarker,
  writeModPending,
} from '../src/thread/mod-report-state';
import {
  isRuleLine,
  PART_ONE_RULE,
  PART_ONE_SEPARATOR,
  partOneBlockOf,
} from '../src/thread/part-one';
import {chooseBaseline, type ReportSnapshot} from '../src/thread/report-delta';
import {
  markReportsShown,
  readReportSnapshots,
  readTurnEnds,
} from '../src/thread/report-snapshots';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead} from '../src/thread/session-bead';
import {appendNote} from '../src/thread/session-marks';
import {
  REPORT_BY_MOD_LINE,
  runThreadStatus,
} from '../src/thread/session-report';
import {decideStopCheck, runThreadStopCheck} from '../src/thread/stop-check';
import {decideTrimGuard} from '../src/thread/trim-guard';
import {captureWriteStdout} from './capture-stdout';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox, type Sandbox} from './sandbox';

const SLOW = 60_000;
const SESSION = '5e551011-cccc-4ccc-8ccc-0123456789ab';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function at(minute: number): Date {
  return new Date(Date.UTC(2030, 0, 1, 9, minute));
}

// ---------------------------------------------------------------------------
// The decision (pure), row by row
// ---------------------------------------------------------------------------

/** Reads that pass every step; a test overrides one. Each counts its calls. */
function reads(overrides: Partial<ModReportReads> = {}): {
  calls: string[];
  reads: ModReportReads;
} {
  const calls: string[] = [];
  const base: ModReportReads = {
    handoffSince: () => ({kind: 'none'}),
    mode: () => ({on: true}),
    sessionBead: () => ({kind: 'found'}),
    statusRunsSince: () => ({count: 2, kind: 'found'}),
  };
  const merged = {...base, ...overrides};
  return {
    calls,
    reads: {
      handoffSince: () => (calls.push('handoff'), merged.handoffSince()),
      mode: () => (calls.push('mode'), merged.mode()),
      sessionBead: () => (calls.push('bead'), merged.sessionBead()),
      statusRunsSince: () => (calls.push('runs'), merged.statusRunsSince()),
    },
  };
}

/**
 * decideReportByModMode's input with every read passing (the mod alive, no
 * pending.json); a test overrides one. Each read records its name in `calls`.
 */
function modeInput(
  overrides: Partial<Parameters<typeof decideReportByModMode>[0]> = {},
  calls: string[] = [],
): Parameters<typeof decideReportByModMode>[0] {
  const base: Parameters<typeof decideReportByModMode>[0] = {
    knob: true,
    marker: () => ({kind: 'found', seenAt: at(30).toISOString()}),
    markerPath: '/x/loaded.json',
    pending: () => ({kind: 'none'}),
    pendingPath: '/x/pending.json',
    turnEnds: () => ({
      ends: [at(29).toISOString(), at(20).toISOString()],
      kind: 'found',
    }),
    viewMarker: () => ({kind: 'found', seenAt: at(30).toISOString()}),
    viewMarkerPath: '/x/view-loaded.json',
  };
  const merged = {...base, ...overrides};
  return {
    ...merged,
    marker: () => (calls.push('marker'), merged.marker()),
    pending: () => (calls.push('pending'), merged.pending()),
    turnEnds: () => (calls.push('turnEnds'), merged.turnEnds()),
    viewMarker: () => (calls.push('viewMarker'), merged.viewMarker()),
  };
}

describe('decideModReport, in order (item 3)', () => {
  test('row 1a: the knob off is none, and nothing past the mode is read', () => {
    const modeCalls: string[] = [];
    const r = reads({
      mode: () => decideReportByModMode(modeInput({knob: false}, modeCalls)),
    });
    expect(decideModReport(r.reads)).toEqual({
      kind: 'none',
      why: 'not in mod mode: componentConfig.thread.reportByMod is off',
    });
    expect(r.calls).toEqual(['mode']);
    expect(modeCalls).toEqual([]);
  });

  test('row 1b: the knob on and no marker is none (D4)', () => {
    const modeCalls: string[] = [];
    const r = reads({
      mode: () =>
        decideReportByModMode(
          modeInput({marker: () => ({kind: 'none'})}, modeCalls),
        ),
    });
    const decision = decideModReport(r.reads);
    expect(decision.kind).toBe('none');
    expect(decision.kind === 'none' && decision.why).toContain(
      'did not record that it loaded in this session (no /x/loaded.json)',
    );
    expect(r.calls).toEqual(['mode']);
    // No transcript is read for a session that never loaded the mod.
    expect(modeCalls).toEqual(['marker']);
  });

  test('F8 row 1c: a mode that could not be checked is failed, never none; a mod not running is none', () => {
    const unknown = reads({
      mode: () =>
        decideReportByModMode(
          modeInput({
            turnEnds: () => ({kind: 'failed', reason: 'transcript gone'}),
          }),
        ),
    });
    expect(decideModReport(unknown.reads)).toEqual({
      kind: 'failed',
      why: 'could not tell whether this session is in mod mode: could not tell when the last turn ended: transcript gone',
    });
    expect(unknown.calls).toEqual(['mode']);
    const notAlive = reads({
      mode: () =>
        decideReportByModMode(
          modeInput({
            marker: () => ({kind: 'found', seenAt: at(28).toISOString()}),
          }),
        ),
    });
    const decision = decideModReport(notAlive.reads);
    expect(decision.kind).toBe('none');
    expect(decision.kind === 'none' && decision.why).toContain(
      'not in mod mode: it did not run then',
    );
  });

  test('row 2: no session bead is none; a failed lookup is failed', () => {
    const none = reads({sessionBead: () => ({kind: 'none', reason: 'gone'})});
    expect(decideModReport(none.reads)).toEqual({
      kind: 'none',
      why: 'no session bead: gone',
    });
    expect(none.calls).toEqual(['mode', 'bead']);
    const failed = reads({
      sessionBead: () => ({kind: 'failed', reason: 'index unreadable'}),
    });
    expect(decideModReport(failed.reads).kind).toBe('failed');
  });

  test('row 3: a handoff this turn is none, saying the summary replaces it', () => {
    const r = reads({
      handoffSince: () => ({
        at: '2030-01-01T09:05:00.000Z',
        kind: 'found',
        via: 'the handoff block file',
      }),
    });
    const decision = decideModReport(r.reads);
    expect(decision.kind).toBe('none');
    expect(decision.kind === 'none' && decision.why).toContain(
      'the handoff summary replaces the report',
    );
    expect(r.calls).toEqual(['mode', 'bead', 'handoff']);
  });

  test('row 4: no thread status run this turn is none (question-only)', () => {
    const r = reads({statusRunsSince: () => ({kind: 'none'})});
    expect(decideModReport(r.reads)).toEqual({
      kind: 'none',
      why: NONE_QUESTION_ONLY,
    });
    const failed = reads({
      statusRunsSince: () => ({kind: 'failed', reason: 'unreadable'}),
    });
    expect(decideModReport(failed.reads).kind).toBe('failed');
  });

  test('row 5: otherwise a report, after every read', () => {
    const r = reads();
    expect(decideModReport(r.reads)).toEqual({kind: 'report'});
    expect(r.calls).toEqual(['mode', 'bead', 'handoff', 'runs']);
  });
});

describe('F8: mod mode needs the mod shown running at the end of the previous turn', () => {
  test('F8 alive: a marker written at or after the previous turn end is mod mode', () => {
    expect(decideReportByModMode(modeInput())).toEqual({on: true});
    // The boundary: written in the same millisecond still counts (the runner
    // writes 16 to 19 ms after the turn_duration record, measured).
    expect(
      decideReportByModMode(
        modeInput({
          marker: () => ({kind: 'found', seenAt: at(29).toISOString()}),
        }),
      ),
    ).toEqual({on: true});
  });

  test('F8 stale marker: written before the previous turn ended is not mod mode, said loudly', () => {
    const mode = decideReportByModMode(
      modeInput({
        marker: () => ({
          kind: 'found',
          seenAt: new Date(at(29).getTime() - 1).toISOString(),
        }),
      }),
    );
    expect(mode).toEqual({
      kind: 'notAlive',
      on: false,
      why: `it did not run then (its marker /x/loaded.json was last written at ${new Date(at(29).getTime() - 1).toISOString()}; that turn ended at ${at(29).toISOString()})`,
    });
    expect(modModeFallbackLine(mode)).toBe(
      `⚠️ The status-report mod did not report at the end of the last turn, so this report is pasted as usual: ${mode.on ? '' : mode.why}.`,
    );
  });

  test('F8 no previous turn: no turn end counts as alive, and pending.json is not read', () => {
    const calls: string[] = [];
    expect(
      decideReportByModMode(
        modeInput({turnEnds: () => ({kind: 'none'})}, calls),
      ),
    ).toEqual({on: true});
    expect(calls).toEqual(['marker', 'viewMarker', 'turnEnds']);
  });

  test('F8 untaken pending: one written during the previous turn is not mod mode, said loudly', () => {
    const mode = decideReportByModMode(
      modeInput({
        pending: () => ({at: at(25).toISOString(), kind: 'found'}),
      }),
    );
    expect(mode).toEqual({
      kind: 'notAlive',
      on: false,
      why: `it did not make that turn's report (/x/pending.json, written at ${at(25).toISOString()}, was never taken up)`,
    });
    expect(modModeFallbackLine(mode)).toContain(
      'did not report at the end of the last turn, so this report is pasted as usual',
    );
    // With only one turn ended, any pending.json before it counts.
    expect(
      decideReportByModMode(
        modeInput({
          pending: () => ({at: at(5).toISOString(), kind: 'found'}),
          turnEnds: () => ({ends: [at(29).toISOString()], kind: 'found'}),
        }),
      ).on,
    ).toBe(false);
  });

  test('F8 older pending: one from before the turn before is not counted again, so the session recovers', () => {
    expect(
      decideReportByModMode(
        modeInput({
          pending: () => ({at: at(15).toISOString(), kind: 'found'}),
        }),
      ),
    ).toEqual({on: true});
    // This turn's own pending.json (after the previous turn ended) is fine.
    expect(
      decideReportByModMode(
        modeInput({
          pending: () => ({at: at(31).toISOString(), kind: 'found'}),
        }),
      ),
    ).toEqual({on: true});
  });

  test('F8 could not tell: an unreadable marker, transcript or pending.json is not mod mode, said loudly', () => {
    const cases = [
      modeInput({marker: () => ({kind: 'failed', reason: 'bad json'})}),
      modeInput({turnEnds: () => ({kind: 'failed', reason: 'no transcript'})}),
      modeInput({pending: () => ({kind: 'failed', reason: 'unreadable'})}),
      modeInput({turnEnds: () => ({ends: ['soon'], kind: 'found'})}),
    ];
    for (const input of cases) {
      const mode = decideReportByModMode(input);
      expect(mode.on).toBe(false);
      expect(!mode.on && mode.kind).toBe('unknown');
      expect(modModeFallbackLine(mode)).toStartWith(
        '⚠️ Could not tell whether the status-report mod is running, so this report is pasted as usual: ',
      );
    }
  });

  test('F8: the knob off and no marker say nothing (no loud line)', () => {
    expect(
      modModeFallbackLine(decideReportByModMode(modeInput({knob: false}))),
    ).toBeNull();
    expect(
      modModeFallbackLine(
        decideReportByModMode(modeInput({marker: () => ({kind: 'none'})})),
      ),
    ).toBeNull();
    expect(modModeFallbackLine({on: true})).toBeNull();
  });

  test("F8 readModMarker: seenAt, else an older runner's loadedAt; absent is none; neither is failed", () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const env = {JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state')};
    expect(readModMarker(SESSION, env)).toEqual({kind: 'none'});
    const path = modLoadedMarkerPath(SESSION, env);
    mkdirSync(join(path, '..'), {recursive: true});
    writeFileSync(
      path,
      JSON.stringify({
        loadedAt: at(1).toISOString(),
        seenAt: at(9).toISOString(),
      }),
    );
    expect(readModMarker(SESSION, env)).toEqual({
      kind: 'found',
      seenAt: at(9).toISOString(),
    });
    writeFileSync(path, JSON.stringify({loadedAt: at(1).toISOString()}));
    expect(readModMarker(SESSION, env)).toEqual({
      kind: 'found',
      seenAt: at(1).toISOString(),
    });
    writeFileSync(path, '{}\n');
    expect(readModMarker(SESSION, env).kind).toBe('failed');
  });

  test('F8 readTurnEnds: the two newest, or the two newest before a time', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const path = join(sb.path, 't.jsonl');
    const end = (minute: number): string =>
      `${JSON.stringify({subtype: 'turn_duration', timestamp: at(minute).toISOString(), type: 'system'})}\n`;
    writeFileSync(path, '{"type":"user"}\n');
    expect(readTurnEnds(path, {beforeMs: null, count: 2})).toEqual({
      kind: 'none',
    });
    writeFileSync(path, `${end(1)}{"type":"user"}\n${end(5)}${end(9)}`);
    expect(readTurnEnds(path, {beforeMs: null, count: 2})).toEqual({
      ends: [at(9).toISOString(), at(5).toISOString()],
      kind: 'found',
    });
    expect(readTurnEnds(path, {beforeMs: at(9).getTime(), count: 2})).toEqual({
      ends: [at(5).toISOString(), at(1).toISOString()],
      kind: 'found',
    });
    expect(readTurnEnds(path, {beforeMs: at(2).getTime(), count: 2})).toEqual({
      ends: [at(1).toISOString()],
      kind: 'found',
    });
    // A small first window grows until it has both.
    expect(readTurnEnds(path, {beforeMs: null, count: 2}, 8)).toEqual({
      ends: [at(9).toISOString(), at(5).toISOString()],
      kind: 'found',
    });
  });
});

describe('5igc3.83: mod mode needs the view mod too', () => {
  test('5igc3.83 view missing: the runner without the view is not mod mode, said loudly', () => {
    const calls: string[] = [];
    const mode = decideReportByModMode(
      modeInput({viewMarker: () => ({kind: 'none'})}, calls),
    );
    expect(mode).toEqual({
      kind: 'viewNotLoaded',
      on: false,
      why: 'the status-report-view mod did not record that it loaded in this session (no /x/view-loaded.json)',
    });
    expect(modModeFallbackLine(mode)).toBe(
      '⚠️ The status-report-view mod did not record that it loaded in this session (no /x/view-loaded.json), so this report is pasted as usual.',
    );
    // Decided before the transcript is read.
    expect(calls).toEqual(['marker', 'viewMarker']);
    // Even with no turn ended yet (a session's first turn).
    expect(
      decideReportByModMode(
        modeInput({
          turnEnds: () => ({kind: 'none'}),
          viewMarker: () => ({kind: 'none'}),
        }),
      ).on,
    ).toBe(false);
  });

  test('5igc3.83 view order: the runner is judged first, so a session with neither mod still says nothing', () => {
    const calls: string[] = [];
    const neither = decideReportByModMode(
      modeInput(
        {
          marker: () => ({kind: 'none'}),
          viewMarker: () => ({kind: 'none'}),
        },
        calls,
      ),
    );
    expect(!neither.on && neither.kind).toBe('notLoaded');
    expect(modModeFallbackLine(neither)).toBeNull();
    expect(calls).toEqual(['marker']);
    const runnerUnreadable = decideReportByModMode(
      modeInput({
        marker: () => ({kind: 'failed', reason: 'bad json'}),
        viewMarker: () => ({kind: 'none'}),
      }),
    );
    expect(!runnerUnreadable.on && runnerUnreadable.kind).toBe('unknown');
    // Both stale: the runner's why, the runner's line.
    const bothStale = decideReportByModMode(
      modeInput({
        marker: () => ({kind: 'found', seenAt: at(28).toISOString()}),
        viewMarker: () => ({kind: 'found', seenAt: at(28).toISOString()}),
      }),
    );
    expect(bothStale).toMatchObject({kind: 'notAlive', on: false});
    expect(modModeFallbackLine(bothStale)).toStartWith(
      '⚠️ The status-report mod did not report at the end of the last turn',
    );
  });

  test('5igc3.83 view unreadable: not mod mode, said loudly as could not tell', () => {
    const mode = decideReportByModMode(
      modeInput({viewMarker: () => ({kind: 'failed', reason: 'bad json'})}),
    );
    expect(mode).toEqual({
      kind: 'unknown',
      on: false,
      why: "the status-report-view mod's marker could not be read: bad json",
    });
    expect(modModeFallbackLine(mode)).toStartWith(
      '⚠️ Could not tell whether the status-report mod is running, so this report is pasted as usual: ',
    );
  });

  test('5igc3.83 view stale: a view marker written before the previous turn ended is not mod mode, said loudly', () => {
    const seenAt = new Date(at(29).getTime() - 1).toISOString();
    const mode = decideReportByModMode(
      modeInput({viewMarker: () => ({kind: 'found', seenAt})}),
    );
    expect(mode).toEqual({
      kind: 'notAlive',
      mod: 'view',
      on: false,
      why: `it did not run then (its marker /x/view-loaded.json was last written at ${seenAt}; that turn ended at ${at(29).toISOString()})`,
    });
    expect(modModeFallbackLine(mode)).toBe(
      `⚠️ The status-report-view mod did not run at the end of the last turn, so this report is pasted as usual: it did not run then (its marker /x/view-loaded.json was last written at ${seenAt}; that turn ended at ${at(29).toISOString()}).`,
    );
    // The boundary: written in the same millisecond as the turn end counts
    // (measured: 5 to 468 ms after it, never before).
    expect(
      decideReportByModMode(
        modeInput({
          viewMarker: () => ({kind: 'found', seenAt: at(29).toISOString()}),
        }),
      ),
    ).toEqual({on: true});
  });

  test("5igc3.83 readModViewMarker: the view mod writes the runner's shape; absent is none", () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const env = {JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state')};
    expect(readModViewMarker(SESSION, env)).toEqual({kind: 'none'});
    const path = modViewLoadedMarkerPath(SESSION, env);
    expect(path).toBe(
      join(modLoadedMarkerPath(SESSION, env), '..', 'view-loaded.json'),
    );
    mkdirSync(join(path, '..'), {recursive: true});
    writeFileSync(
      path,
      JSON.stringify({
        loadedAt: at(1).toISOString(),
        plugin: 'status-report-view',
        seenAt: at(9).toISOString(),
        sessionId: SESSION,
      }),
    );
    expect(readModViewMarker(SESSION, env)).toEqual({
      kind: 'found',
      seenAt: at(9).toISOString(),
    });
    // The runner's marker is a different file.
    expect(readModMarker(SESSION, env)).toEqual({kind: 'none'});
    writeFileSync(path, '{}\n');
    expect(readModViewMarker(SESSION, env).kind).toBe('failed');
  });
});

describe('the handoff and status-run reads (pure)', () => {
  const start = at(10).getTime();

  test('F9: the compaction route of thread handoff is read as a handoff (the note it writes, by the note writer it uses)', () => {
    // handoff-compaction.ts step 1 writes this note through compact.ts
    // realCompactDeps.appendBeadNote, which is session-marks.ts appendNote;
    // its step 2 saves the block to <state>/handoffs/<id>.md, the file
    // handoffSinceOf's caller stats first.
    const notes = appendNote(
      '- 2029-12-31 08:00: an older line',
      'handed off by compaction — finish the F8 notes',
      new Date(start + 30_000),
    );
    expect(
      handoffSinceOf({blockFileMtimeMs: null, notes, turnStartedMs: start}),
    ).toMatchObject({kind: 'found', via: "the session bead's note"});
    expect(
      appendNote(null, 'handed off by compaction', new Date(start)),
    ).toMatch(/: handed off by compaction$/);
    expect(
      handoffSinceOf({
        blockFileMtimeMs: null,
        notes: appendNote(null, 'handed off by compaction', new Date(start)),
        turnStartedMs: start,
      }).kind,
    ).toBe('found');
  });

  test('the handoff block file at or after the turn start counts; before it does not', () => {
    expect(
      handoffSinceOf({
        blockFileMtimeMs: start,
        notes: null,
        turnStartedMs: start,
      }).kind,
    ).toBe('found');
    expect(
      handoffSinceOf({
        blockFileMtimeMs: start - 1,
        notes: null,
        turnStartedMs: start,
      }).kind,
    ).toBe('none');
  });

  test('a "handed off" note in or after the start minute counts; an older one does not', () => {
    const local = new Date(start);
    const two = (n: number): string => String(n).padStart(2, '0');
    const stamp = (d: Date): string =>
      `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
    const same = `- ${stamp(local)}: handed off — note`;
    const older = `- ${stamp(new Date(start - 120_000))}: handed off by compaction — x`;
    expect(
      handoffSinceOf({
        blockFileMtimeMs: null,
        notes: same,
        turnStartedMs: start,
      }).kind,
    ).toBe('found');
    expect(
      handoffSinceOf({
        blockFileMtimeMs: null,
        notes: `${older}\n- ${stamp(local)}: something else`,
        turnStartedMs: start,
      }).kind,
    ).toBe('none');
  });

  test("Claude's runs since the start count; a mod-report snapshot never does", () => {
    const snap = (minute: number, turn?: boolean): ReportSnapshot => ({
      at: at(minute).toISOString(),
      block: null,
      items: {},
      message: null,
      shownAt: null,
      ...(turn === true
        ? {
            turn: {
              endedAt: at(11).toISOString(),
              startedAt: at(10).toISOString(),
            },
          }
        : {}),
    });
    expect(
      statusRunsSinceOf(
        {kind: 'found', snapshots: [snap(9), snap(12, true)]},
        start,
      ),
    ).toEqual({kind: 'none'});
    expect(
      statusRunsSinceOf({kind: 'found', snapshots: [snap(9), snap(10)]}, start),
    ).toEqual({count: 1, kind: 'found'});
    expect(statusRunsSinceOf({kind: 'unknown', reason: 'r'}, start).kind).toBe(
      'failed',
    );
  });
});

// ---------------------------------------------------------------------------
// The baseline (item 4)
// ---------------------------------------------------------------------------

describe('chooseBaseline counts a mod snapshot by its turn (item 4)', () => {
  const shown = (
    minute: number,
    turn?: {ended: number; started: number},
  ): ReportSnapshot => ({
    at: at(minute).toISOString(),
    block: {digest: 'd', lines: 1},
    items: {[`r:${minute}`]: 'f'},
    message: null,
    shownAt: at(minute).toISOString(),
    ...(turn == null
      ? {}
      : {
          turn: {
            endedAt: at(turn.ended).toISOString(),
            startedAt: at(turn.started).toISOString(),
          },
        }),
  });
  const endAt = (minute: number) => () =>
    ({at: at(minute).toISOString(), kind: 'found'}) as const;

  test("the mod's snapshot, saved after its turn ended, is the last report", () => {
    // Turn 10 to 20; the transcript says it ended at 20; the mod saved at 21.
    const mod = shown(21, {ended: 20, started: 10});
    const chosen = chooseBaseline(
      {kind: 'found', snapshots: [shown(5), mod]},
      endAt(20),
    );
    expect(chosen.kind === 'found' && chosen.snapshot).toBe(mod);
  });

  test("the mod's clock a little after the transcript's turn end still counts", () => {
    const mod: ReportSnapshot = {
      ...shown(21, {ended: 20, started: 10}),
      turn: {
        endedAt: new Date(at(20).getTime() + 40).toISOString(),
        startedAt: at(10).toISOString(),
      },
    };
    const chosen = chooseBaseline({kind: 'found', snapshots: [mod]}, endAt(20));
    expect(chosen.kind === 'found' && chosen.snapshot).toBe(mod);
  });

  test('a paste-path snapshot works as before: at or before the turn end', () => {
    const pasted = shown(19);
    const late = shown(22);
    const chosen = chooseBaseline(
      {kind: 'found', snapshots: [pasted, late]},
      endAt(20),
    );
    expect(chosen.kind === 'found' && chosen.snapshot).toBe(pasted);
  });

  test('a mod snapshot for a later turn is not chosen', () => {
    const earlier = shown(5);
    const later = shown(31, {ended: 30, started: 25});
    const chosen = chooseBaseline(
      {kind: 'found', snapshots: [earlier, later]},
      endAt(20),
    );
    expect(chosen.kind === 'found' && chosen.snapshot).toBe(earlier);
  });
});

// ---------------------------------------------------------------------------
// The Stop-time checks (item 6), pure
// ---------------------------------------------------------------------------

describe('Stop-time checks never send a mod-mode session back (item 6)', () => {
  const base = {
    agentId: null,
    archive: {kind: 'none'} as const,
    enforce: true,
    lastAssistantMessage: '## Answers\n\nDone.',
    lastUserMessageAt: at(0).getTime(),
    markerExists: false,
    mode: 'workTurns' as const,
    sessionId: SESSION,
    stopHookActive: false,
    turn: {commits: 2, minutes: 40},
  };

  test("enforce workTurns: mod mode passes with this turn's pending.json; outside it, the same turn blocks as today", () => {
    expect(
      decideStopCheck({
        ...base,
        modPendingAt: at(1).getTime(),
        reportByMod: true,
      }).why,
    ).toBe('reportByMod');
    expect(
      decideStopCheck({
        ...base,
        modPendingAt: at(0).getTime(),
        reportByMod: true,
      }).why,
    ).toBe('reportByMod');
    expect(decideStopCheck(base).action).toBe('block');
  });

  test('F2: mod mode with no pending.json this turn blocks a committing work turn as today', () => {
    for (const modPendingAt of [null, undefined, Number.NaN]) {
      expect(
        decideStopCheck({...base, modPendingAt, reportByMod: true}),
      ).toEqual(decideStopCheck(base));
    }
    expect(decideStopCheck(base).why).toBe('workTurnCommitted');
  });

  test("F2: a pending.json from before this turn's start is stale: blocks as today", () => {
    const stale = decideStopCheck({
      ...base,
      lastUserMessageAt: at(5).getTime(),
      modPendingAt: at(4).getTime(),
      reportByMod: true,
    });
    expect([stale.action, stale.why]).toEqual(['block', 'workTurnCommitted']);
  });

  test('enforce reportShaped: a final message with no block passes either way', () => {
    expect(
      decideStopCheck({...base, mode: 'reportShaped', reportByMod: true}).why,
    ).toBe('notAReport');
  });

  test('the trim guard passes a final message with no block', () => {
    expect(
      decideTrimGuard({
        agentId: null,
        braked: false,
        lastAssistantMessage: '## Answers\n\nDone.',
        saved: {kind: 'none'},
        sessionId: SESSION,
        stopHookActive: false,
      }).why,
    ).toBe('trimGuardNoBlock');
  });

  test('markReportsShown reads nothing for a reply with no block', () => {
    expect(
      markReportsShown({
        now: at(1),
        reply: '## Answers\n\nDone.',
        sessionId: SESSION,
      }),
    ).toEqual({kind: 'noBlock'});
  });
});

// ---------------------------------------------------------------------------
// The real thing: thread status in mod mode and thread mod-report
// ---------------------------------------------------------------------------

interface World {
  env: Record<string, string | undefined>;
  repo: string;
  root: string;
  transcript: string;
  writeConfig: (thread: Record<string, unknown>) => void;
}

async function world(): Promise<World> {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  const writeConfig = (thread: Record<string, unknown>): void =>
    writeFileSync(
      join(xdg, 'justin-sdk', 'config.json'),
      JSON.stringify({
        componentConfig: {
          thread: {enabled: true, sessionBeads: true, ...thread},
        },
      }),
    );
  writeConfig({});
  const env: Record<string, string | undefined> = {
    CHORES_STATE_DIR: join(sb.path, 'chores-state'),
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_REPO_DIR: join(sb.path, 'threads-repo'),
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    VITALS_STATE_DIR: join(sb.path, 'vitals-state'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'repo-m', {'README.md': '# m\n'});
  const init = runBr(repo, ['init', '--prefix', 'm', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: at(0).toISOString(), text: 'Report by mod'},
    now: at(0),
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  const request = await fileRequest({
    bead: null,
    cwd: repo,
    doneWhen: null,
    env,
    here: false,
    now: at(0),
    sessionId: null,
    title:
      'Show the report by mod [TEST_DATA_DELETABLE 40A7E1D8-B732-4CB3-AC4A-99AF254D2E6F ]',
  });
  if (request.kind !== 'filed') throw new Error('request not filed');
  const dir = join(sb.path, 'projects', 'repo-m');
  mkdirSync(dir, {recursive: true});
  const transcript = join(dir, `${SESSION}.jsonl`);
  writeFileSync(
    transcript,
    `${JSON.stringify({cwd: repo, message: {content: 'Report by mod', role: 'user'}, sessionId: SESSION, timestamp: at(0).toISOString(), type: 'user'})}\n`,
  );
  return {env, repo, root: sb.path, transcript, writeConfig};
}

/**
 * The runner's marker, as it writes it (home-base-eoesm.6 F8: `seenAt` is its
 * newest sign of life), and the view mod's beside it with the same `seenAt`,
 * as both mods write theirs at the same moments (home-base-5igc3.83); `view:
 * null` leaves the view's out. The world's transcript has no turn end until a
 * test adds one, so any `seenAt` is alive.
 */
function writeMarker(
  w: World,
  seenAt: Date = at(0),
  options: {view?: Date | null} = {},
): void {
  const path = modLoadedMarkerPath(SESSION, w.env);
  mkdirSync(join(path, '..'), {recursive: true});
  writeFileSync(
    path,
    `${JSON.stringify({loadedAt: at(0).toISOString(), plugin: 'status-report', seenAt: seenAt.toISOString(), sessionId: SESSION})}\n`,
  );
  const view = options.view === undefined ? seenAt : options.view;
  if (view == null) return;
  writeFileSync(
    modViewLoadedMarkerPath(SESSION, w.env),
    `${JSON.stringify({loadedAt: at(0).toISOString(), plugin: 'status-report-view', seenAt: view.toISOString(), sessionId: SESSION})}\n`,
  );
}

/** A main-loop turn end in the world's transcript, as Claude Code writes it. */
function endTurn(w: World, when: Date): void {
  appendFileSync(
    w.transcript,
    `${JSON.stringify({durationMs: 1000, subtype: 'turn_duration', timestamp: when.toISOString(), type: 'system'})}\n`,
  );
}

interface Run {
  code: number;
  stderr: string;
  stdout: string;
}

async function captured(body: () => Promise<number>): Promise<Run> {
  const printed: string[] = [];
  const errors: string[] = [];
  const spy = captureWriteStdout((text) => printed.push(text));
  const errorSpy = spyOn(console, 'error').mockImplementation(
    (...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    },
  );
  try {
    const code = await body();
    return {code, stderr: errors.join('\n'), stdout: printed.join('')};
  } finally {
    spy.mockRestore();
    errorSpy.mockRestore();
  }
}

interface StatusFlags {
  changes?: boolean;
  /** Replaces the world's env (a `--session <other>` run). */
  env?: Record<string, string | undefined>;
  full?: boolean;
  message?: string;
  reportFile?: string;
  sessionId?: string;
}

/** home-base-5igc3.124 TL5: how often a run looked its links up. */
let lookups = 0;
const countLookup = (): Promise<null> => {
  lookups += 1;
  return Promise.resolve(null);
};

async function status(
  w: World,
  now: Date,
  flags: StatusFlags = {},
): Promise<Run> {
  return await captured(
    async () =>
      await runThreadStatus({
        changes: flags.changes ?? false,
        cwd: w.repo,
        env: flags.env ?? w.env,
        full: flags.full ?? false,
        message: flags.message ?? null,
        now,
        reportFile: flags.reportFile ?? null,
        sessionId: flags.sessionId ?? null,
        style: PLAIN_STYLE,
        timeZone: 'UTC',
        triageLinks: countLookup,
      }),
  );
}

async function modReport(
  w: World,
  now: Date,
  args: {answer?: null | string; ended?: string; started?: string},
): Promise<Run> {
  return await captured(
    async () =>
      await runThreadModReport({
        answerFile:
          args.answer === undefined ? join(w.root, 'answer.md') : args.answer,
        cwd: w.repo,
        env: {...w.env, CLAUDE_CODE_SESSION_ID: undefined},
        now,
        sessionId: SESSION,
        // home-base-eoesm.6 F10: the zone status() pins. Without it the report
        // took the process's zone, which is UTC under bun test until an
        // earlier file in a serial run sets and deletes process.env.TZ
        // (quiet-hook.test.ts), after which it is the machine's.
        timeZone: 'UTC',
        triageLinks: countLookup,
        turnEnded: args.ended ?? at(6).toISOString(),
        turnStarted: args.started ?? at(1).toISOString(),
      }),
  );
}

describe('pending.json (conductor addition)', () => {
  test('pending.json at or after the start is the evidence; snapshots are the fallback', () => {
    const start = at(10).getTime();
    const noSnapshots = () => ({kind: 'none'}) as const;
    expect(
      statusRanSinceOf({
        pending: {at: at(12).toISOString(), kind: 'found'},
        snapshots: noSnapshots,
        turnStartedMs: start,
      }).kind,
    ).toBe('found');
    expect(
      statusRanSinceOf({
        pending: {at: at(8).toISOString(), kind: 'found'},
        snapshots: noSnapshots,
        turnStartedMs: start,
      }).kind,
    ).toBe('none');
    expect(
      statusRanSinceOf({
        pending: {kind: 'failed', reason: 'bad json'},
        snapshots: noSnapshots,
        turnStartedMs: start,
      }).kind,
    ).toBe('failed');
  });

  test(
    'thread status in mod mode writes pending.json, bare and flagged; mod-report retires it after a report',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      await status(w, at(3));
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
      writeMarker(w);
      await status(w, at(3), {changes: true});
      expect(
        JSON.parse(readFileSync(modReportPendingPath(SESSION, w.env), 'utf8')),
      ).toEqual({at: at(3).toISOString(), cwd: w.repo, sessionId: SESSION});
      await status(w, at(4));
      expect(readModPending(SESSION, w.env)).toEqual({
        at: at(4).toISOString(),
        kind: 'found',
      });
      writeFileSync(join(w.root, 'answer.md'), 'Done.\n');
      lookups = 0;
      const run = await modReport(w, at(7), {});
      // home-base-5igc3.124 TL4: once, for the file and the block together.
      expect(lookups).toBe(1);
      expect(JSON.parse(run.stdout)).toMatchObject({kind: 'report'});
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
      expect(
        JSON.parse(
          readFileSync(modReportPendingDonePath(SESSION, w.env), 'utf8'),
        ),
      ).toEqual({at: at(4).toISOString(), cwd: w.repo, sessionId: SESSION});
      // A second report, a turn later, retires that turn's pending.json.
      await status(w, at(8));
      const later = await modReport(w, at(9), {
        ended: at(9).toISOString(),
        started: at(8).toISOString(),
      });
      expect(JSON.parse(later.stdout)).toMatchObject({kind: 'report'});
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
    },
    SLOW,
  );

  test(
    'mod-report retires pending.json after a none',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      // No marker: not mod mode, so none.
      writeModPending({
        at: at(10),
        cwd: w.repo,
        env: w.env,
        sessionId: SESSION,
      });
      writeFileSync(join(w.root, 'answer.md'), 'Done.\n');
      const none = await modReport(w, at(11), {
        ended: at(11).toISOString(),
        started: at(10).toISOString(),
      });
      expect(JSON.parse(none.stdout)).toMatchObject({kind: 'none'});
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
      expect(
        JSON.parse(
          readFileSync(modReportPendingDonePath(SESSION, w.env), 'utf8'),
        ),
      ).toEqual({at: at(10).toISOString(), cwd: w.repo, sessionId: SESSION});
    },
    SLOW,
  );
});

describe('thread status in mod mode (item 5)', () => {
  test(
    'outside mod mode the output is byte for byte the same; in it, the mode line and steps replace Part 1',
    async () => {
      const w = await world();
      const off = await status(w, at(5));
      w.writeConfig({reportByMod: true});
      const knobOnly = await status(w, at(5));
      expect(knobOnly.stdout).toBe(off.stdout);
      expect(off.stdout.startsWith('SESSION BEADS: ENABLED\n\n🛑')).toBe(true);

      writeMarker(w);
      const on = await status(w, at(5));
      const lines = on.stdout.split('\n');
      expect(lines[0]).toBe('SESSION BEADS: ENABLED');
      expect(lines[1]).toBe(REPORT_BY_MOD_LINE);
      expect(on.stdout).not.toContain(PART_ONE_RULE);
      expect(on.stdout).toContain('Do not paste the status block.');
      expect(on.stdout).toContain('If you stop now the inbox will say:');
      expect(on.stdout).toMatch(/What to mark|Nothing to mark\./);
      // Part 1 is still computed and saved.
      const saved = readReportSnapshots(SESSION, w.env);
      expect(saved.kind === 'found' && saved.snapshots.length).toBe(3);

      // --changes prints what it always did, in mod mode too.
      const changesOn = await status(w, at(5), {changes: true});
      rmSync(modLoadedMarkerPath(SESSION, w.env));
      const changesOff = await status(w, at(5), {changes: true});
      expect(changesOn.stdout).toBe(changesOff.stdout);
      expect(changesOn.stdout).toContain(PART_ONE_RULE);
    },
    SLOW,
  );

  test(
    "F5: the session's own run with --message or --report-file in mod mode is a plain run: the steps, no report file, pending.json written, exit 0",
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      writeMarker(w);
      const answer = join(w.root, 'answer.md');
      writeFileSync(answer, '## Answers\n\n- **Answer:** done.\n');
      lookups = 0;
      const plain = await status(w, at(5));
      expect(plain.code).toBe(0);
      expect(plain.stdout.split('\n').slice(0, 2)).toEqual([
        'SESSION BEADS: ENABLED',
        REPORT_BY_MOD_LINE,
      ]);
      expect(plain.stdout).not.toContain(PART_ONE_RULE);
      expect(plain.stdout).toContain('If you stop now the inbox will say:');
      // What a run saved for the mod's later run: its block and its message.
      const newestSaved = (): {block: unknown; message: null | string} => {
        const saved = readReportSnapshots(SESSION, w.env);
        const newest = saved.kind === 'found' ? saved.snapshots.at(-1) : null;
        return {block: newest?.block, message: newest?.message ?? null};
      };
      const plainSaved = newestSaved();
      expect(plainSaved.message).toBeNull();

      // Every form with --message or --report-file, the habitual one first.
      const forms: {flags: StatusFlags; name: string}[] = [
        {
          flags: {changes: true, message: answer, reportFile: 'r'},
          name: '--changes --message --report-file',
        },
        {flags: {message: answer}, name: '--message'},
        {flags: {reportFile: 'r'}, name: '--report-file'},
        {
          flags: {message: answer, reportFile: 'r'},
          name: '--message --report-file',
        },
        {flags: {changes: true, message: answer}, name: '--changes --message'},
        {
          flags: {changes: true, reportFile: 'r'},
          name: '--changes --report-file',
        },
        {flags: {full: true, message: answer}, name: '--full --message'},
        {flags: {full: true, reportFile: 'r'}, name: '--full --report-file'},
      ];
      for (const [index, form] of forms.entries()) {
        const file = join(w.root, `report-${index}.md`);
        rmSync(modReportPendingPath(SESSION, w.env), {force: true});
        const run = await status(w, at(5), {
          ...form.flags,
          ...(form.flags.reportFile == null ? {} : {reportFile: file}),
        });
        expect({
          code: run.code,
          form: form.name,
          stderr: run.stderr,
          stdout: run.stdout,
        }).toEqual({
          code: 0,
          form: form.name,
          stderr: plain.stderr,
          stdout: plain.stdout,
        });
        expect({file: existsSync(file), form: form.name}).toEqual({
          file: false,
          form: form.name,
        });
        expect({
          form: form.name,
          pending: readModPending(SESSION, w.env),
        }).toEqual({
          form: form.name,
          pending: {at: at(5).toISOString(), kind: 'found'},
        });
        // Saved as a plain run saves: the full block, no message.
        expect({form: form.name, saved: newestSaved()}).toEqual({
          form: form.name,
          saved: plainSaved,
        });
      }

      // home-base-5igc3.124 TL5: none of these prints a question.
      expect(lookups).toBe(0);

      // --full alone prints the full block in mod mode, as outside it.
      const fullOn = await status(w, at(5), {full: true});
      expect(fullOn.stdout).toContain(PART_ONE_RULE);

      // A `--session <other>` run keeps every flag: the block, the file, and
      // no pending.json, since it is not the session's own run.
      rmSync(modReportPendingPath(SESSION, w.env), {force: true});
      const otherFile = join(w.root, 'other.md');
      const other = await status(w, at(5), {
        changes: true,
        env: {...w.env, CLAUDE_CODE_SESSION_ID: 'not-this-session'},
        message: answer,
        reportFile: otherFile,
        sessionId: SESSION,
      });
      expect(other.code).toBe(0);
      expect(other.stdout).toContain(PART_ONE_RULE);
      expect(other.stdout).toContain('Answer:** done.');
      expect(readFileSync(otherFile, 'utf8')).toContain(PART_ONE_RULE);
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});

      // Outside mod mode (the marker gone) every form prints the block and
      // writes the file, as it always did, and --full alone is unchanged.
      rmSync(modLoadedMarkerPath(SESSION, w.env));
      const fullOff = await status(w, at(5), {full: true});
      expect(fullOn.stdout).toBe(fullOff.stdout);
      const outside: Run[] = [];
      for (const [index, form] of forms.entries()) {
        const file = join(w.root, `outside-${index}.md`);
        const run = await status(w, at(5), {
          ...form.flags,
          ...(form.flags.reportFile == null ? {} : {reportFile: file}),
        });
        outside.push(run);
        expect({
          block: run.stdout.includes(PART_ONE_RULE),
          code: run.code,
          file: form.flags.reportFile == null ? null : existsSync(file),
          form: form.name,
          modLine: run.stdout.includes(REPORT_BY_MOD_LINE),
        }).toEqual({
          block: true,
          code: 0,
          file: form.flags.reportFile == null ? null : true,
          form: form.name,
          modLine: false,
        });
      }
      // ...and byte for byte what it prints with the knob off.
      w.writeConfig({});
      const habitual = forms[0]?.flags ?? {};
      const knobOff = await status(w, at(5), {
        ...habitual,
        reportFile: join(w.root, 'knob-off.md'),
      });
      expect(knobOff.stdout).toBe(outside[0]?.stdout ?? '');
      expect(readFileSync(join(w.root, 'knob-off.md'), 'utf8')).toBe(
        readFileSync(join(w.root, 'outside-0.md'), 'utf8'),
      );
    },
    SLOW,
  );
});

describe('thread mod-report (item 3)', () => {
  test(
    'none for each reason, one JSON line, exit 0; usage errors print nothing, exit 2',
    async () => {
      const w = await world();
      writeFileSync(join(w.root, 'answer.md'), '## Answers\n\nDone.\n');
      const lineOf = (run: Run): {kind: string; why?: string} => {
        // captureWriteStdout hands over the text; one JSON line and no more.
        expect(run.stdout.trim().split('\n')).toHaveLength(1);
        return JSON.parse(run.stdout) as {kind: string; why?: string};
      };
      const knobOff = await modReport(w, at(7), {});
      expect([knobOff.code, lineOf(knobOff).kind]).toEqual([0, 'none']);
      w.writeConfig({reportByMod: true});
      const noMarker = await modReport(w, at(7), {});
      expect(lineOf(noMarker).why).toContain('did not record that it loaded');
      writeMarker(w);
      const questionOnly = await modReport(w, at(7), {});
      expect(lineOf(questionOnly)).toEqual({
        kind: 'none',
        why: NONE_QUESTION_ONLY,
      });

      await status(w, at(3));
      const handoffs = join(w.env.JUSTIN_THREADS_STATE_DIR ?? '', 'handoffs');
      mkdirSync(handoffs, {recursive: true});
      const block = join(handoffs, `${SESSION}.md`);
      writeFileSync(
        block,
        'handoff block [TEST_DATA_DELETABLE 40A7E1D8-B732-4CB3-AC4A-99AF254D2E6F ]\n',
      );
      utimesSync(block, at(4), at(4));
      const handedOff = await modReport(w, at(7), {});
      expect(lineOf(handedOff).why).toContain(
        'the handoff summary replaces the report',
      );
      utimesSync(block, at(0), at(0));

      const usage = await modReport(w, at(7), {started: 'not a time'});
      expect([usage.code, usage.stdout]).toEqual([2, '']);
      const missing = await modReport(w, at(7), {answer: null});
      expect([missing.code, missing.stdout]).toEqual([2, '']);

      const unreadable = await modReport(w, at(7), {
        answer: join(w.root, 'nope.md'),
      });
      expect([unreadable.code, lineOf(unreadable).kind]).toEqual([1, 'failed']);
      writeFileSync(join(w.root, 'bad.md'), 'text\n🛑🛑🛑🛑🛑🛑\n');
      const bad = await modReport(w, at(7), {answer: join(w.root, 'bad.md')});
      expect([bad.code, lineOf(bad).kind]).toEqual([1, 'failed']);
    },
    SLOW,
  );

  test(
    'a report equals thread status --changes --message --report-file, latest.json names it, and it is marked shown with its turn',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      const answer = join(w.root, 'answer.md');
      writeFileSync(answer, '## Answers\n\n- **Answer:** done.\n');
      const expectedPath = join(w.root, 'expected.md');
      // Before the marker: in mod mode this run writes no file (F5).
      const viaStatus = await status(w, at(5), {
        changes: true,
        message: answer,
        reportFile: expectedPath,
      });
      expect(viaStatus.code).toBe(0);
      writeMarker(w);

      const run = await modReport(w, at(5), {});
      expect(run.code).toBe(0);
      const line = JSON.parse(run.stdout) as {
        chars: number;
        file: string;
        kind: string;
      };
      expect(line.kind).toBe('report');
      const written = readFileSync(line.file, 'utf8');
      expect(written).toBe(readFileSync(expectedPath, 'utf8'));
      expect(line.chars).toBe(written.length);
      expect(line.file).toMatch(
        /mod-reports\/.+\/report-\d{4}-\d{2}-\d{2}-\d{6}\.md$/,
      );
      const latest = JSON.parse(
        readFileSync(modReportLatestPath(SESSION, w.env), 'utf8'),
      ) as {
        chars: number;
        file: string;
        turnEnded: string;
        turnStarted: string;
      };
      expect(latest).toMatchObject({
        chars: line.chars,
        file: line.file,
        turnEnded: at(6).toISOString(),
        turnStarted: at(1).toISOString(),
      });
      // home-base-5igc3.54: the changes block beside it is exactly the block
      // the paste path printed for the same world, and not the full report.
      const blockPath = (latest as {block?: unknown}).block;
      expect(typeof blockPath).toBe('string');
      expect(String(blockPath)).toMatch(
        /mod-reports\/.+\/changes-\d{4}-\d{2}-\d{2}-\d{6}\.md$/,
      );
      const pastedBlock = partOneBlockOf(viaStatus.stdout);
      expect(pastedBlock).not.toBeNull();
      const blockText = readFileSync(String(blockPath), 'utf8');
      expect(blockText).toBe(`${pastedBlock}\n`);
      expect(blockText).not.toBe(written);
      expect(blockText).toContain('**Answer:** done.');
      const saved = readReportSnapshots(SESSION, w.env);
      const newest = saved.kind === 'found' ? saved.snapshots.at(-1) : null;
      expect(newest?.shownAt).toBe(at(5).toISOString());
      expect(newest?.turn).toEqual({
        endedAt: at(6).toISOString(),
        startedAt: at(1).toISOString(),
      });

      // An empty answer still gets its Part 1.
      writeFileSync(answer, '');
      const empty = await modReport(w, at(5), {});
      expect(JSON.parse(empty.stdout)).toMatchObject({kind: 'report'});
    },
    SLOW,
  );

  test(
    'F1: a pasted status block is left out of the report, which is still made, with one block and the rest of the answer under From Claude',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      writeMarker(w);
      // The block a session would paste: what thread status --changes prints.
      const printed = await status(w, at(3), {changes: true});
      const block = partOneBlockOf(printed.stdout);
      expect(block).not.toBeNull();
      writeFileSync(
        join(w.root, 'answer.md'),
        `Intro line.\n\n${block}\n\n## Answers\n\nMy own part.\n`,
      );
      const run = await modReport(w, at(7), {});
      expect(run.code).toBe(0);
      const line = JSON.parse(run.stdout) as {
        file: string;
        kind: string;
        stripped?: boolean;
      };
      expect(line).toMatchObject({kind: 'report', stripped: true});
      expect(run.stderr).toContain(STRIPPED_WORDS);
      const written = readFileSync(line.file, 'utf8');
      const rules = written.split('\n').filter((l) => isRuleLine(l));
      expect(rules).toHaveLength(1);
      expect(written).toContain('Intro line.');
      expect(written).toContain('My own part.');

      // An answer with no block: no "stripped" key, the text as it came.
      writeFileSync(join(w.root, 'answer.md'), 'Plain answer.\n');
      await status(w, at(8));
      const plain = await modReport(w, at(9), {
        ended: at(9).toISOString(),
        started: at(8).toISOString(),
      });
      expect(JSON.parse(plain.stdout)).not.toHaveProperty('stripped');
    },
    SLOW,
  );

  test('F1, pure: only a real Part 1 is stripped; an answer without one comes back as it was', () => {
    const block = `${PART_ONE_RULE}\n\n- **Session:** x\n\n${PART_ONE_SEPARATOR}`;
    expect(answerWithoutPastedBlock(`${block}\n\nMine.\r\n`)).toEqual({
      stripped: true,
      text: 'Mine.',
    });
    const emphasis = 'Heads up:\n🛑🛑🛑\nImportant.\r\n';
    expect(answerWithoutPastedBlock(emphasis)).toEqual({
      stripped: false,
      text: emphasis,
    });
  });

  test(
    'the Stop hook passes a mod-mode workTurns turn whose thread status wrote pending.json, and blocks it without that pending.json or without the marker',
    async () => {
      const w = await world();
      w.writeConfig({
        enforce: true,
        enforceMode: 'workTurns',
        reportByMod: true,
      });
      writeMarker(w);
      appendFileSync(
        w.transcript,
        `${JSON.stringify({message: {content: [{input: {command: "git commit -m 'x'"}, name: 'Bash', type: 'tool_use'}]}, timestamp: at(2).toISOString(), type: 'assistant'})}\n`,
      );
      const stop = () =>
        runThreadStopCheck({
          env: w.env,
          now: at(30),
          stdin: JSON.stringify({
            cwd: w.repo,
            last_assistant_message: '## Answers\n\nDone.',
            prompt_id: `p-${Math.random()}`,
            session_id: SESSION,
            stop_hook_active: false,
            transcript_path: w.transcript,
          }),
        });
      // F2: no thread status run this turn (no pending.json): blocks as today.
      const noPending = stop();
      expect([noPending.exitCode, noPending.decision.why]).toEqual([
        2,
        'workTurnCommitted',
      ]);
      // A pending.json from before the turn began: blocks as today.
      writeModPending({
        at: at(-1),
        cwd: w.repo,
        env: w.env,
        sessionId: SESSION,
      });
      const stale = stop();
      expect([stale.exitCode, stale.decision.why]).toEqual([
        2,
        'workTurnCommitted',
      ]);
      // This turn's thread status wrote it: the mod reports, so it passes.
      writeModPending({at: at(1), cwd: w.repo, env: w.env, sessionId: SESSION});
      expect(stop().decision.why).toBe('reportByMod');
      rmSync(modLoadedMarkerPath(SESSION, w.env));
      const outside = stop();
      expect([outside.exitCode, outside.decision.why]).toEqual([
        2,
        'workTurnCommitted',
      ]);
    },
    SLOW,
  );
});

describe('F8 through thread status, the Stop hook and mod-report', () => {
  test(
    'F8 thread status: a stale marker prints the block with the loud line and writes no pending.json; a fresh one is mod mode',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      const off = await status(w, at(5));
      endTurn(w, at(3));
      // The runner last wrote its marker before the previous turn ended.
      writeMarker(w, at(2));
      const stale = await status(w, at(5));
      const lines = stale.stdout.split('\n');
      expect(lines[0]).toBe('SESSION BEADS: ENABLED');
      expect(lines[1]).toBe(
        `⚠️ The status-report mod did not report at the end of the last turn, so this report is pasted as usual: it did not run then (its marker ${modLoadedMarkerPath(SESSION, w.env)} was last written at ${at(2).toISOString()}; that turn ended at ${at(3).toISOString()}).`,
      );
      expect(stale.stdout).not.toContain(REPORT_BY_MOD_LINE);
      // Everything below the line is the paste path's output.
      expect(stale.stdout).toContain(`\n\n${PART_ONE_RULE}`);
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
      // The --message --report-file run keeps its flags and writes its file.
      writeFileSync(join(w.root, 'msg.md'), 'Mine.\n');
      const file = join(w.root, 'report.md');
      const flagged = await status(w, at(5), {
        changes: true,
        message: join(w.root, 'msg.md'),
        reportFile: file,
      });
      expect(flagged.code).toBe(0);
      expect(existsSync(file)).toBe(true);
      expect(flagged.stdout.split('\n')[1]).toStartWith(
        '⚠️ The status-report mod did not report',
      );
      // Refreshed at the previous turn's end: mod mode.
      writeMarker(w, new Date(at(3).getTime() + 18));
      const alive = await status(w, at(5));
      expect(alive.stdout.split('\n').slice(0, 2)).toEqual([
        'SESSION BEADS: ENABLED',
        REPORT_BY_MOD_LINE,
      ]);
      expect(readModPending(SESSION, w.env)).toEqual({
        at: at(5).toISOString(),
        kind: 'found',
      });
      // The knob without the marker still says nothing (D4): byte for byte.
      rmSync(modLoadedMarkerPath(SESSION, w.env));
      const knobOnly = await status(w, at(5));
      expect(knobOnly.stdout.split('\n')[1]).toBe('');
      expect(off.stdout.split('\n')[1]).toBe('');
    },
    SLOW,
  );

  test(
    "F8 thread status: the previous turn's pending.json left untaken prints the loud line; a turn later the session is back in mod mode",
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      endTurn(w, at(3));
      writeMarker(w, at(4));
      // Written during the turn that ended at 3, never taken up.
      writeModPending({at: at(2), cwd: w.repo, env: w.env, sessionId: SESSION});
      const untaken = await status(w, at(5));
      expect(untaken.stdout.split('\n')[1]).toBe(
        `⚠️ The status-report mod did not report at the end of the last turn, so this report is pasted as usual: it did not make that turn's report (${modReportPendingPath(SESSION, w.env)}, written at ${at(2).toISOString()}, was never taken up).`,
      );
      expect(readModPending(SESSION, w.env)).toEqual({
        at: at(2).toISOString(),
        kind: 'found',
      });
      // The next turn: the mod ran at its end (marker), the old pending.json
      // was judged a turn ago, so the session is back in mod mode.
      endTurn(w, at(6));
      writeMarker(w, at(7));
      const later = await status(w, at(8));
      expect(later.stdout.split('\n')[1]).toBe(REPORT_BY_MOD_LINE);
    },
    SLOW,
  );

  test(
    'F8 thread status: a transcript that cannot be found is said loudly, and the report pasted',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      writeMarker(w, at(4));
      rmSync(w.transcript);
      const run = await status(w, at(5));
      expect(run.stdout.split('\n')[1]).toStartWith(
        '⚠️ Could not tell whether the status-report mod is running, so this report is pasted as usual: could not tell when the last turn ended: ',
      );
      expect(run.stdout).toContain(PART_ONE_RULE);
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
    },
    SLOW,
  );

  test(
    "F8 mod-report: run after its own turn's turn_duration, it judges the turn before, and reports",
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      endTurn(w, at(1));
      writeMarker(w, at(1));
      await status(w, at(3));
      // The turn ends at 6: its record is written, then the runner refreshes
      // its marker, then mod-report runs.
      endTurn(w, at(6));
      writeMarker(w, new Date(at(6).getTime() + 18));
      writeFileSync(join(w.root, 'answer.md'), 'Done.\n');
      const run = await modReport(w, at(7), {
        ended: at(6).toISOString(),
        started: at(2).toISOString(),
      });
      expect(JSON.parse(run.stdout)).toMatchObject({kind: 'report'});
    },
    SLOW,
  );

  test(
    'F8 mod-report: a transcript that cannot be found is failed, never none',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      writeMarker(w, at(1));
      writeModPending({at: at(3), cwd: w.repo, env: w.env, sessionId: SESSION});
      rmSync(w.transcript);
      writeFileSync(join(w.root, 'answer.md'), 'Done.\n');
      const run = await modReport(w, at(7), {
        ended: at(6).toISOString(),
        started: at(2).toISOString(),
      });
      expect(run.code).toBe(1);
      const line = JSON.parse(run.stdout) as {kind: string; why: string};
      expect(line.kind).toBe('failed');
      expect(line.why).toStartWith(
        'could not tell whether this session is in mod mode: could not tell when the last turn ended: no transcript',
      );
      // Not retired: a failed run keeps it.
      expect(readModPending(SESSION, w.env).kind).toBe('found');
    },
    SLOW,
  );

  test(
    'F8 the Stop hook: a stale marker is not mod mode, so a committing work turn blocks as today; a fresh one passes',
    async () => {
      const w = await world();
      w.writeConfig({
        enforce: true,
        enforceMode: 'workTurns',
        reportByMod: true,
      });
      writeFileSync(
        w.transcript,
        [
          {
            durationMs: 1000,
            subtype: 'turn_duration',
            timestamp: at(-2).toISOString(),
            type: 'system',
          },
          {
            cwd: w.repo,
            message: {content: 'Report by mod', role: 'user'},
            sessionId: SESSION,
            timestamp: at(0).toISOString(),
            type: 'user',
          },
          {
            message: {
              content: [
                {
                  input: {command: "git commit -m 'x'"},
                  name: 'Bash',
                  type: 'tool_use',
                },
              ],
            },
            timestamp: at(2).toISOString(),
            type: 'assistant',
          },
        ]
          .map((record) => `${JSON.stringify(record)}\n`)
          .join(''),
      );
      writeModPending({at: at(1), cwd: w.repo, env: w.env, sessionId: SESSION});
      const stop = () =>
        runThreadStopCheck({
          env: w.env,
          now: at(30),
          stdin: JSON.stringify({
            cwd: w.repo,
            last_assistant_message: '## Answers\n\nDone.',
            prompt_id: `p-${Math.random()}`,
            session_id: SESSION,
            stop_hook_active: false,
            transcript_path: w.transcript,
          }),
        });
      writeMarker(w, at(-3));
      const stale = stop();
      expect([stale.exitCode, stale.decision.why]).toEqual([
        2,
        'workTurnCommitted',
      ]);
      writeMarker(w, at(-2));
      expect(stop().decision.why).toBe('reportByMod');
    },
    SLOW,
  );
});

describe('5igc3.83 through thread status, the Stop hook and mod-report', () => {
  test(
    '5igc3.83 thread status: the runner without the view prints the block with the loud line and writes no pending.json; with it, mod mode',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      writeMarker(w, at(0), {view: null});
      const missing = await status(w, at(5));
      const lines = missing.stdout.split('\n');
      expect(lines[0]).toBe('SESSION BEADS: ENABLED');
      expect(lines[1]).toBe(
        `⚠️ The status-report-view mod did not record that it loaded in this session (no ${modViewLoadedMarkerPath(SESSION, w.env)}), so this report is pasted as usual.`,
      );
      expect(missing.stdout).not.toContain(REPORT_BY_MOD_LINE);
      expect(missing.stdout).toContain(`\n\n${PART_ONE_RULE}`);
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
      // The view's marker written: mod mode.
      writeMarker(w, at(0));
      const both = await status(w, at(5));
      expect(both.stdout.split('\n')[1]).toBe(REPORT_BY_MOD_LINE);
    },
    SLOW,
  );

  test(
    '5igc3.83 thread status: a view marker older than the previous turn end prints the loud line, naming the view mod',
    async () => {
      const w = await world();
      w.writeConfig({reportByMod: true});
      endTurn(w, at(3));
      writeMarker(w, new Date(at(3).getTime() + 18), {view: at(2)});
      const stale = await status(w, at(5));
      expect(stale.stdout.split('\n')[1]).toBe(
        `⚠️ The status-report-view mod did not run at the end of the last turn, so this report is pasted as usual: it did not run then (its marker ${modViewLoadedMarkerPath(SESSION, w.env)} was last written at ${at(2).toISOString()}; that turn ended at ${at(3).toISOString()}).`,
      );
      expect(stale.stdout).toContain(PART_ONE_RULE);
      expect(readModPending(SESSION, w.env)).toEqual({kind: 'none'});
      // Written 8 ms after the turn end, as measured: mod mode.
      writeMarker(w, new Date(at(3).getTime() + 18), {
        view: new Date(at(3).getTime() + 8),
      });
      const alive = await status(w, at(5));
      expect(alive.stdout.split('\n')[1]).toBe(REPORT_BY_MOD_LINE);
    },
    SLOW,
  );

  test(
    '5igc3.83 mod-report and the Stop hook: the runner without the view is none, and a committing work turn blocks as today',
    async () => {
      const w = await world();
      w.writeConfig({
        enforce: true,
        enforceMode: 'workTurns',
        reportByMod: true,
      });
      writeMarker(w, at(0), {view: null});
      writeFileSync(join(w.root, 'answer.md'), 'Done.\n');
      const run = await modReport(w, at(7), {});
      expect(run.code).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual({
        kind: 'none',
        why: `not in mod mode: the status-report-view mod did not record that it loaded in this session (no ${modViewLoadedMarkerPath(SESSION, w.env)})`,
      });

      appendFileSync(
        w.transcript,
        `${JSON.stringify({message: {content: [{input: {command: "git commit -m 'x'"}, name: 'Bash', type: 'tool_use'}]}, timestamp: at(2).toISOString(), type: 'assistant'})}\n`,
      );
      writeModPending({at: at(1), cwd: w.repo, env: w.env, sessionId: SESSION});
      const stop = () =>
        runThreadStopCheck({
          env: w.env,
          now: at(30),
          stdin: JSON.stringify({
            cwd: w.repo,
            last_assistant_message: '## Answers\n\nDone.',
            prompt_id: `p-${Math.random()}`,
            session_id: SESSION,
            stop_hook_active: false,
            transcript_path: w.transcript,
          }),
        });
      const blocked = stop();
      expect([blocked.exitCode, blocked.decision.why]).toEqual([
        2,
        'workTurnCommitted',
      ]);
      writeMarker(w, at(0));
      expect(stop().decision.why).toBe('reportByMod');
    },
    SLOW,
  );
});
