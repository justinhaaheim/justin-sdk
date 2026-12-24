/**
 * D20 (home-base-4k2kc.2; the parent's design K6, and F1 from the review of
 * dispatch 1).
 *
 * K6: a run that BOOTS from a picked-up handoff bead, whose newest ledger row
 * for the bead's `from` says `stopOutcome: 'kept'`, reads `claude agents` before
 * its first quota read and its first spawn, and refuses unless that session is
 * verified absent. Until --keep-final-session (D19) every session was stopped
 * before its run ended, so no run ever had to check this.
 *
 * F1: an `ended` whose row VANISHED from the listing is already gone, so it is
 * never kept: it takes today's stopAndVerify path and reads `already-gone`.
 *
 * Every world here is the fake one in ./justin-loop-world.ts: nothing spawns a
 * process and nothing writes to the real state directory. Each test's negative
 * control is in scripts/keep-final-session-controls.ts (NC18 on).
 */

import {describe, expect, test} from 'bun:test';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {stripAnsi} from '../src/check-runner';
import {
  type AgentRow,
  type LedgerRow,
  readLedgerSessionId,
  type UsageRead,
} from '../src/justin-loop/runner';
import {
  beadFrom,
  idlessRows,
  type LedgerSeedRow,
  type LoopResult,
  runLoop,
  spawns,
} from './justin-loop-world';

const KEPT_FULL = 'kept0001-34c4-435b-b21f-4289486061a0';
const KEPT_SHORT = 'kept0001';
const RERUN = 'bun run justin-sdk justin-loop --pickup --label the-arc';

/** The row `claude agents` lists for a session an earlier run kept. */
function keptAgentRow(over: Partial<AgentRow> = {}): AgentRow {
  return {
    id: KEPT_SHORT,
    name: '2026-12-17 09:00 the-arc-1',
    pid: 7001,
    sessionId: KEPT_FULL,
    state: 'done',
    status: 'idle',
    waitingFor: null,
    ...over,
  };
}

/** The ledger row that earlier run wrote for it. */
function keptSeed(over: Partial<LedgerSeedRow> = {}): LedgerSeedRow {
  return {
    fullSessionId: KEPT_FULL,
    label: 'the-arc-1',
    sessionId: KEPT_SHORT,
    stopOutcome: 'kept',
    ...over,
  };
}

/** A readable `/usage` well under every gate. */
const USAGE_OK: UsageRead = {
  kind: 'ok',
  usage: {
    isSubscription: true,
    raw: 'fixture',
    sessionPct: 5,
    sessionResetsAt: null,
    weekPct: 10,
    weekResetsAt: null,
  },
};

/**
 * `--pickup --label the-arc` with the-arc-1's `continue` bead waiting, the
 * usage gate ON with a readable `/usage` (so a refusal that came after the
 * gate would show as a quota read), and one session that writes a done
 * handoff. Without the guard this run spawns exactly one session.
 */
function pickupRun(
  over: Partial<Parameters<typeof runLoop>[0]> = {},
): Promise<LoopResult> {
  const {opts, ...rest} = over;
  return runLoop({
    ledgerSeed: [keptSeed()],
    scans: [
      [beadFrom('hoff-1', {from: 'the-arc-1'})],
      [beadFrom('hoff-2', {disposition: 'done', from: 'the-arc-2'})],
    ],
    usage: [USAGE_OK],
    ...rest,
    opts: {
      label: 'the-arc',
      maxSessions: 1,
      pickup: true,
      usageGate: true,
      ...opts,
    },
  });
}

/** The run summary's `stopped` line, colour removed, whitespace collapsed. */
function stoppedLine(r: LoopResult): string {
  const line =
    stripAnsi(r.stdout)
      .split('\n')
      .find((l) => l.startsWith('  stopped')) ?? '';
  return line.replace(/\s+/g, ' ').trim();
}

/** Lookups made before anything was dispatched: the guard's, and only its. */
function lookupsBeforeSpawn(r: LoopResult): string[] {
  return r.agentsLookups
    .filter((l) => l.dispatchesBefore === 0)
    .map((l) => l.id);
}

/** A refused run: exit 2, nothing dispatched, no quota read, nothing stopped. */
function expectRefusedBeforeAnything(r: LoopResult): void {
  expect(r.exitCode).toBe(2);
  expect(r.dispatches).toEqual([]);
  expect(r.usageReads).toBe(0);
  expect(r.stopCalls).toEqual([]);
  expect(r.signals).toEqual([]);
  expect(r.ledger).toEqual([]);
  // Only the start-of-run scan: no session ran, so no bead was read after it.
  expect(r.events).toEqual(['br:list']);
  expect(stoppedLine(r)).toContain('REFUSING TO SPAWN: the-arc-1 was kept by');
  expect(stoppedLine(r)).toContain(`then re-run: ${RERUN}`);
  expect(stripAnsi(r.stdout)).toContain('  sessions    0');
}

describe('D20 K6: a kept predecessor still in claude agents refuses the run', () => {
  test('kept and present: exit 2, no dispatch, the summary names it and how to stop it', async () => {
    const r = await pickupRun({agentsAtStart: [keptAgentRow()]});
    expectRefusedBeforeAnything(r);
    // ONE listing call, for the short id the earlier run watched it by, made
    // before any dispatch and any quota read.
    expect(r.agentsLookups).toEqual([
      {dispatchesBefore: 0, id: KEPT_SHORT, usageReadsBefore: 0},
    ]);
    const stopped = stoppedLine(r);
    expect(stopped).toContain(
      `the-arc-1 was kept by --keep-final-session (session ${KEPT_FULL}) and is still in \`claude agents\` (state=done)`,
    );
    expect(stopped).toContain(`Stop it with: claude stop ${KEPT_FULL};`);
    expect(stopped).toContain('you may be talking in it');
    expect(stripAnsi(r.stdout)).not.toContain('kept predecessor');
  });

  test('kept and present while working: refused just the same', async () => {
    const r = await pickupRun({
      agentsAtStart: [keptAgentRow({state: 'working'})],
    });
    expectRefusedBeforeAnything(r);
    expect(stoppedLine(r)).toContain('(state=working)');
  });

  test('kept and absent: spawns as today, after one line saying it is gone', async () => {
    const r = await pickupRun();
    expect(r.exitCode).toBe(0);
    expect(spawns(r.dispatches)).toHaveLength(1);
    expect(lookupsBeforeSpawn(r)).toEqual([KEPT_SHORT]);
    expect(r.agentsLookups[0]).toEqual({
      dispatchesBefore: 0,
      id: KEPT_SHORT,
      usageReadsBefore: 0,
    });
    const out = stripAnsi(r.stdout);
    expect(
      out.split('\n').filter((l) => l.includes('kept predecessor the-arc-1')),
    ).toEqual([
      `handoff kept predecessor the-arc-1 (session ${KEPT_FULL}) is gone from \`claude agents\` — proceeding`,
    ]);
    expect(out).not.toContain('REFUSING');
    // The run itself is today's: it boots the-arc-2 off hoff-1, and the done
    // handoff ends it.
    expect(r.ledger.map((row) => row.label)).toEqual(['the-arc-2']);
    expect(r.ledger[0]?.stopOutcome).toBe('stopped');
  });

  test('kept and absent while the listing holds 86 id-less interactive rows: absent, spawns', async () => {
    const r = await pickupRun({
      extraRowsAt: (poll) => (poll === 1 ? idlessRows(86) : []),
    });
    expect(r.exitCode).toBe(0);
    expect(spawns(r.dispatches)).toHaveLength(1);
    expect(lookupsBeforeSpawn(r)).toEqual([KEPT_SHORT]);
    expect(stripAnsi(r.stdout)).toContain(
      'kept predecessor the-arc-1 (session',
    );
  });

  test('kept, with an id-less BACKGROUND row in the listing: not provably absent, refused', async () => {
    // One other session with an id keeps the listing readable, so this is the
    // MIXED case malformedBlocksAbsence exists for, not an unreadable one.
    const r = await pickupRun({
      extraRowsAt: (poll) =>
        poll === 1
          ? [
              {
                ...keptAgentRow({id: 'other001', sessionId: null}),
                kind: 'background',
              },
              ...idlessRows(1, 'background'),
            ]
          : [],
    });
    expectRefusedBeforeAnything(r);
    const stopped = stoppedLine(r);
    expect(stopped).toContain('could not be checked');
    expect(stopped).toContain('skipped 1 row with no id');
    expect(stopped).toContain(`claude stop ${KEPT_FULL}`);
  });

  test('kept, and the listing is unreadable: refused, saying it could not be checked', async () => {
    const r = await pickupRun({
      agentsAtStart: [],
      agentsReadable: (poll) => poll !== 1,
    });
    expectRefusedBeforeAnything(r);
    const stopped = stoppedLine(r);
    expect(stopped).toContain(
      'could not be checked: `claude agents` could not be read (claude agents --json exited 1)',
    );
    expect(stopped).toContain(`claude stop ${KEPT_FULL}`);
  });

  test('kept, but the row carries no fullSessionId: refused without a listing call', async () => {
    const r = await pickupRun({
      agentsAtStart: [],
      ledgerSeed: [keptSeed({fullSessionId: null})],
    });
    expectRefusedBeforeAnything(r);
    expect(r.agentsLookups).toEqual([]);
    const stopped = stoppedLine(r);
    expect(stopped).toContain('could not be checked');
    expect(stopped).toContain('carries no fullSessionId');
    // Never an empty id: the short one the earlier run stopped it by.
    expect(stopped).toContain(`claude stop ${KEPT_SHORT};`);
  });
});

describe('D20 K6: a row that does not say kept changes nothing', () => {
  for (const [name, seed] of [
    ['stopped', keptSeed({stopOutcome: 'stopped'})],
    ['unverified', keptSeed({stopOutcome: 'unverified'})],
    [
      'a row with no stopOutcome field',
      {fullSessionId: KEPT_FULL, label: 'the-arc-1', sessionId: KEPT_SHORT},
    ],
  ] as const) {
    test(`not kept (${name}): no listing call before the spawn, no new output`, async () => {
      // The predecessor is even LISTED: a row that does not say kept is not
      // checked at all, so nothing here may refuse (home-base-3hlhq is the
      // older gap for `unverified`).
      const r = await pickupRun({
        agentsAtStart: [keptAgentRow()],
        ledgerSeed: [seed],
      });
      expect(r.exitCode).toBe(0);
      expect(spawns(r.dispatches)).toHaveLength(1);
      expect(lookupsBeforeSpawn(r)).toEqual([]);
      expect(r.agentsLookups.map((l) => l.id)).not.toContain(KEPT_SHORT);
      const out = stripAnsi(r.stdout);
      expect(out).not.toContain('kept predecessor');
      expect(out).not.toContain('was kept by');
      expect(out).not.toContain('REFUSING');
    });
  }

  test('an older KEPT row behind a newer stopped row with the same label: not kept', async () => {
    const r = await pickupRun({
      agentsAtStart: [keptAgentRow()],
      ledgerSeed: [keptSeed(), keptSeed({stopOutcome: 'stopped'})],
    });
    expect(r.exitCode).toBe(0);
    expect(spawns(r.dispatches)).toHaveLength(1);
    expect(lookupsBeforeSpawn(r)).toEqual([]);
  });

  test('a run that starts fresh never looks, even with a kept row in the ledger', async () => {
    const r = await runLoop({
      agentsAtStart: [keptAgentRow()],
      ledgerSeed: [keptSeed()],
      opts: {label: 'the-arc', maxSessions: 1},
      scans: [[], [beadFrom('h', {disposition: 'done', from: 'the-arc-1'})]],
    });
    expect(r.exitCode).toBe(0);
    expect(lookupsBeforeSpawn(r)).toEqual([]);
    expect(stripAnsi(r.stdout)).not.toContain('was kept by');
  });
});

describe('D20 K6: the dry run', () => {
  test('dry run, kept row: one line, and no listing call', async () => {
    const r = await pickupRun({
      agentsAtStart: [keptAgentRow()],
      opts: {dryRun: true, usageGate: false},
    });
    expect(r.exitCode).toBe(0);
    expect(r.agentsLookups).toEqual([]);
    expect(r.dispatches).toEqual([]);
    const lines = stripAnsi(r.stdout)
      .split('\n')
      .filter((l) => l.includes('was kept by --keep-final-session'));
    expect(lines).toEqual([
      'handoff the-arc-1 was kept by --keep-final-session: a real run checks `claude agents` for it before spawning anything, and refuses while it is still running',
    ]);
  });

  test('dry run, row not kept: nothing new', async () => {
    const r = await pickupRun({
      ledgerSeed: [keptSeed({stopOutcome: 'stopped'})],
      opts: {dryRun: true, usageGate: false},
    });
    expect(r.exitCode).toBe(0);
    expect(r.agentsLookups).toEqual([]);
    expect(stripAnsi(r.stdout)).not.toContain('was kept by');
  });
});

describe('D20: readLedgerSessionId returns the NEWEST row’s stopOutcome', () => {
  function ledger(lines: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'justin-loop-kept-ledger-'));
    const path = join(dir, 'runs.jsonl');
    writeFileSync(path, lines.map((l) => `${l}\n`).join(''));
    return path;
  }

  function rowJson(over: Partial<LedgerRow>): string {
    return JSON.stringify({
      contextTokens: null,
      demands: 0,
      endedAt: '2026-12-17T09:30:00.000Z',
      fullSessionId: KEPT_FULL,
      handoffBead: 'hoff-1',
      label: 'the-arc-1',
      listingExcusedPolls: 0,
      lostSight: null,
      n: 1,
      name: '2026-12-17 09:00 the-arc-1',
      outcome: 'continue',
      progressed: true,
      runId: '202612170900-the-arc',
      schemaVersion: 4,
      sessionId: KEPT_SHORT,
      startedAt: '2026-12-17T09:00:00.000Z',
      stopOutcome: 'kept',
      ...over,
    });
  }

  test('the newest row’s stopOutcome and short id come back beside its full id', () => {
    expect(readLedgerSessionId(ledger([rowJson({})]), 'the-arc-1')).toEqual({
      agentsId: KEPT_SHORT,
      kind: 'found',
      sessionId: KEPT_FULL,
      stopOutcome: 'kept',
    });
  });

  test('an older kept row behind a newer stopped row with the same label is NOT reported as kept', () => {
    const newer = 'newer001-34c4-435b-b21f-4289486061a0';
    const read = readLedgerSessionId(
      ledger([
        rowJson({}),
        rowJson({
          fullSessionId: newer,
          sessionId: 'newer001',
          stopOutcome: 'stopped',
        }),
      ]),
      'the-arc-1',
    );
    expect(read).toEqual({
      agentsId: 'newer001',
      kind: 'found',
      sessionId: newer,
      stopOutcome: 'stopped',
    });
  });

  test('a kept row with no fullSessionId still says kept, beside its detail', () => {
    const read = readLedgerSessionId(
      ledger([rowJson({fullSessionId: null})]),
      'the-arc-1',
    );
    expect(read.kind).toBe('no-session-id');
    expect(read.kind === 'no-session-id' ? read.stopOutcome : null).toBe(
      'kept',
    );
    expect(read.kind === 'no-session-id' ? read.agentsId : null).toBe(
      KEPT_SHORT,
    );
  });

  test('a row with no stopOutcome field, or a null one, reads as null', () => {
    const old = JSON.parse(rowJson({})) as Record<string, unknown>;
    delete old.stopOutcome;
    const absent = readLedgerSessionId(
      ledger([JSON.stringify(old)]),
      'the-arc-1',
    );
    expect(absent.kind === 'found' ? absent.stopOutcome : 'wrong kind').toBe(
      null,
    );
    const nulled = readLedgerSessionId(
      ledger([rowJson({stopOutcome: null})]),
      'the-arc-1',
    );
    expect(nulled.kind === 'found' ? nulled.stopOutcome : 'wrong kind').toBe(
      null,
    );
  });
});

describe('D20 F1: a session whose row VANISHED is never kept', () => {
  test('flag on, last allowed, the row vanishes instead of reaching done: stopAndVerify, already-gone, no kept line', async () => {
    const r = await runLoop({
      opts: {keepFinalSession: true, label: 'the-arc', maxSessions: 1},
      // The facts that WOULD keep a session seen done: the last allowed
      // session, with a done handoff.
      scans: [[], [beadFrom('h', {disposition: 'done', from: 'the-arc-1'})]],
      sessions: [{vanishes: true}],
    });
    // No early read: the start scan, the spawn, then the one read after the
    // stop ladder (which found it already gone, so made no `claude stop`).
    expect(r.events).toEqual([
      'br:list',
      'dispatch:spawn',
      'br:list',
      'br:close',
    ]);
    // The watch's one poll, then stopAndVerify's own look: the ladder RAN.
    expect(r.agentsLookups.map((l) => l.id)).toEqual(['sess-1', 'sess-1']);
    expect(r.ledger.map((row) => row.stopOutcome)).toEqual(['already-gone']);
    const out = stripAnsi(r.stdout);
    expect(out).toContain('sess-1 was already absent from `claude agents`');
    expect(out).not.toContain('left running by --keep-final-session');
    expect(out).not.toContain('  kept  ');
    expect(r.exitCode).toBe(0);
  });
});
