/**
 * `thread focus` (home-base-9uzxw.1, epic D-FOCUS): the decision core over
 * fake readers. No test reaches ps or cmux: a live focus would switch
 * Justin's screen, and the session guard refuses focus-panel anyway. The
 * dfilh.10 tests build their head's labels and notes with real br in a
 * $TMPDIR workspace (refused-handoff-fixture.ts), then hand them to the fake
 * readers; no test reaches Justin's beads.
 */

import type {CmuxCall} from '../src/thread/cmux';
import type {
  ContinuingRead,
  FocusBead,
  FocusBeadRead,
  FocusReaders,
  FocusRefusal,
  FocusResult,
  PickupFailuresRead,
  SessionLookup,
} from '../src/thread/focus';
import type {PaneFact} from '../src/thread/session-card';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';

import {
  FOCUS_EXIT,
  FOCUS_LOOKUP_ELSEWHERE,
  FOCUS_REFUSALS,
  focusJsonOf,
  focusText,
  handedOffSignOf,
  resolveFocus,
  runThreadFocus,
} from '../src/thread/focus';
import {focusCommandOf} from '../src/thread/focus-command';
import {CHAIN_WALK_LIMIT} from '../src/thread/handoff-chain';
import {paneLineParts} from '../src/thread/session-card';
import {noteStamp} from '../src/thread/session-marks';
import {captureWriteStdout} from './capture-stdout';
import {
  addLabels,
  defer,
  handOffHere,
  refuse,
  REFUSED_NOW,
  REFUSED_SID,
  refusedHandoffWorld,
  sessionBeadNow,
} from './refused-handoff-fixture';

const SURFACE = '312CECAD-F1A2-4176-930A-AD7BBCFB18C0';
const WORKSPACE = '29A160E5-340C-4A1C-8082-4CFD9AB6B306';
const LIVE: PaneFact = {
  kind: 'live',
  surfaceId: SURFACE,
  workspaceId: WORKSPACE,
};
const sid = (n: number): string =>
  `aaaa1111-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface FakeBead {
  labels: string[];
  notes?: string;
}

interface Fake {
  calls: {pane: string[]; run: (readonly string[])[]; show: string[]};
  readers: FocusReaders;
}

/** Fake readers over a map of beads; `continuing` reads the same map. */
function fake(
  beads: Record<string, FakeBead | 'failed'>,
  options: {
    checkouts?: Record<string, string>;
    continuing?: ContinuingRead;
    lookup?: Record<string, SessionLookup>;
    pane?: PaneFact;
    /** Each session's own pane, by session id; else `pane`, else LIVE. */
    panes?: Record<string, PaneFact>;
    pickups?: PickupFailuresRead;
    run?: CmuxCall;
  } = {},
): Fake {
  const calls: Fake['calls'] = {pane: [], run: [], show: []};
  const showBead = (id: string): FocusBeadRead => {
    calls.show.push(id);
    const bead = beads[id];
    if (bead === 'failed') {
      return {kind: 'failed', reason: 'br exited 2: database is locked'};
    }
    if (bead == null) return {kind: 'notFound', reason: 'not in db'};
    return {
      bead: {
        db: 'db',
        id,
        labels: bead.labels,
        notes: bead.notes ?? null,
        title: `title of ${id}`,
      },
      kind: 'found',
    };
  };
  return {
    calls,
    readers: {
      checkoutOf: (sessionId) => options.checkouts?.[sessionId] ?? null,
      continuing: (head) =>
        options.continuing ?? {
          ids: Object.entries(beads)
            .filter(
              ([, bead]) =>
                bead !== 'failed' && bead.labels.includes(`continues:${head}`),
            )
            .map(([id]) => id),
          kind: 'read',
        },
      lookupSession: (sessionId) =>
        options.lookup?.[sessionId] ?? {kind: 'untracked'},
      pane: (sessionId) => {
        calls.pane.push(sessionId);
        return Promise.resolve(
          options.panes?.[sessionId] ?? options.pane ?? LIVE,
        );
      },
      pickupFailures: () => options.pickups ?? {failures: [], kind: 'read'},
      run: (args) => {
        calls.run.push(args);
        return Promise.resolve(options.run ?? {kind: 'ok', stdout: 'OK'});
      },
      showBead,
    },
  };
}

const dry = {dryRun: true};

function refusedReason(result: FocusResult): string {
  if (result.kind !== 'refused') {
    throw new Error(`expected a refusal, got ${result.kind}`);
  }
  return result.reason;
}

describe('thread focus: the walk', () => {
  test('no successor and a live pane: the focus-panel argv for its own pane', async () => {
    const {calls, readers} = fake({'hb-a': {labels: [`sid:${sid(1)}`]}});
    const result = await resolveFocus('hb-a', readers, dry);
    expect(result.kind).toBe('dryRun');
    expect(focusJsonOf(result).argv).toEqual([
      'cmux',
      'focus-panel',
      '--panel',
      SURFACE,
      '--workspace',
      WORKSPACE,
    ]);
    expect(calls.pane).toEqual([sid(1)]);
    // --dry-run sends nothing to cmux.
    expect(calls.run).toEqual([]);
  });

  test('without --dry-run it runs focus-panel and nothing else', async () => {
    const {calls, readers} = fake({'hb-a': {labels: [`sid:${sid(1)}`]}});
    const result = await resolveFocus('hb-a', readers, {dryRun: false});
    expect(result.kind).toBe('focused');
    expect(calls.run).toEqual([
      ['focus-panel', '--panel', SURFACE, '--workspace', WORKSPACE],
    ]);
  });

  test('a two-step chain A to B to C resolves to C', async () => {
    const {calls, readers} = fake({
      'hb-a': {labels: ['continued-by:hb-b', `sid:${sid(1)}`]},
      'hb-b': {
        labels: ['continues:hb-a', 'continued-by:hb-c', `sid:${sid(2)}`],
      },
      'hb-c': {labels: ['continues:hb-b', `sid:${sid(3)}`]},
    });
    const result = await resolveFocus('hb-a', readers, dry);
    expect(result.kind).toBe('dryRun');
    if (result.kind !== 'dryRun') return;
    expect(result.chain).toEqual(['hb-a', 'hb-b', 'hb-c']);
    expect(result.head.beadId).toBe('hb-c');
    expect(result.head.sessionId).toBe(sid(3));
    expect(calls.pane).toEqual([sid(3)]);
  });

  test('a session id is turned into its bead through the sessions index', async () => {
    const {readers} = fake(
      {
        'hb-a': {labels: ['continued-by:hb-b', `sid:${sid(1)}`]},
        'hb-b': {labels: ['continues:hb-a', `sid:${sid(2)}`]},
      },
      {lookup: {[sid(1)]: {beadId: 'hb-a', checkout: '/c', kind: 'tracked'}}},
    );
    const result = await resolveFocus(sid(1), readers, dry);
    expect(result.kind).toBe('dryRun');
    if (result.kind === 'dryRun') expect(result.head.beadId).toBe('hb-b');
  });

  test('a sessions index that cannot be read refuses', async () => {
    const {calls, readers} = fake(
      {},
      {lookup: {[sid(1)]: {kind: 'failed', reason: 'EACCES'}}},
    );
    const reason = refusedReason(await resolveFocus(sid(1), readers, dry));
    expect(reason).toContain(`session ${sid(1)}`);
    expect(reason).toContain('EACCES');
    expect(calls.pane).toEqual([]);
  });

  test('a successor bead that cannot be found refuses, names it, and never falls back to the old pane', async () => {
    const {calls, readers} = fake({
      'hb-a': {labels: ['continued-by:hb-gone', `sid:${sid(1)}`]},
    });
    const result = await resolveFocus('hb-a', readers, dry);
    const reason = refusedReason(result);
    expect(reason).toContain('hb-a names continued-by:hb-gone');
    expect(reason).toContain('hb-gone could not be found');
    expect(calls.pane).toEqual([]);
    expect(focusJsonOf(result).resume).toBeNull();
    expect(focusJsonOf(result).exitCode).toBe(3);
  });

  test('a successor bead that cannot be read refuses and names it', async () => {
    const {calls, readers} = fake({
      'hb-a': {labels: ['continued-by:hb-b', `sid:${sid(1)}`]},
      'hb-b': 'failed',
    });
    const reason = refusedReason(await resolveFocus('hb-a', readers, dry));
    expect(reason).toContain('hb-b could not be read');
    expect(reason).toContain('database is locked');
    expect(calls.pane).toEqual([]);
  });

  test('two continued-by: labels refuse', async () => {
    const {calls, readers} = fake({
      'hb-a': {
        labels: ['continued-by:hb-b', 'continued-by:hb-c', `sid:${sid(1)}`],
      },
      'hb-b': {labels: [`sid:${sid(2)}`]},
      'hb-c': {labels: [`sid:${sid(3)}`]},
    });
    const reason = refusedReason(await resolveFocus('hb-a', readers, dry));
    expect(reason).toContain('hb-a names 2 successors');
    expect(calls.pane).toEqual([]);
  });

  test('a loop refuses', async () => {
    const {calls, readers} = fake({
      'hb-a': {labels: ['continued-by:hb-b', `sid:${sid(1)}`]},
      'hb-b': {labels: ['continued-by:hb-a', `sid:${sid(2)}`]},
    });
    const reason = refusedReason(await resolveFocus('hb-a', readers, dry));
    expect(reason).toContain('loops back to hb-a');
    expect(calls.pane).toEqual([]);
  });

  test('a chain past CHAIN_WALK_LIMIT refuses', async () => {
    const beads: Record<string, FakeBead> = {};
    const total = CHAIN_WALK_LIMIT + 2;
    for (let n = 0; n < total; n += 1) {
      beads[`hb-${n}`] = {
        labels: [
          ...(n + 1 < total ? [`continued-by:hb-${n + 1}`] : []),
          `sid:${sid(n)}`,
        ],
      };
    }
    const {calls, readers} = fake(beads);
    const reason = refusedReason(await resolveFocus('hb-0', readers, dry));
    expect(reason).toContain(`longer than ${CHAIN_WALK_LIMIT} sessions`);
    expect(calls.pane).toEqual([]);
  });

  test('a half-written link (only continues:<head> exists) is followed, and said', async () => {
    const {readers} = fake({
      'hb-a': {labels: [`sid:${sid(1)}`]},
      'hb-b': {labels: ['continues:hb-a', `sid:${sid(2)}`]},
    });
    const result = await resolveFocus('hb-a', readers, dry);
    expect(result.kind).toBe('dryRun');
    if (result.kind !== 'dryRun') return;
    expect(result.head.beadId).toBe('hb-b');
    expect(result.notes.join('\n')).toContain('half-written link followed');
  });

  test('two beads that continue the head refuse', async () => {
    const {readers} = fake({
      'hb-a': {labels: [`sid:${sid(1)}`]},
      'hb-b': {labels: ['continues:hb-a', `sid:${sid(2)}`]},
      'hb-c': {labels: ['continues:hb-a', `sid:${sid(3)}`]},
    });
    const reason = refusedReason(await resolveFocus('hb-a', readers, dry));
    expect(reason).toContain('2 session beads say they continue hb-a');
  });

  test('a reverse query that fails refuses (never read as "no successor")', async () => {
    const {calls, readers} = fake(
      {'hb-a': {labels: [`sid:${sid(1)}`]}},
      {continuing: {kind: 'failed', reason: 'br exited 2'}},
    );
    const reason = refusedReason(await resolveFocus('hb-a', readers, dry));
    expect(reason).toContain(
      'could not check for a session that continues hb-a',
    );
    expect(calls.pane).toEqual([]);
  });
});

describe('thread focus: a head whose handoff ran', () => {
  const checkouts = {[sid(1)]: '/Users/demo/Dev/home base'};
  const resume = `cd '/Users/demo/Dev/home base' && claude --resume ${sid(1)}`;

  test('handed off with no successor linked: refused, with the resume command', async () => {
    const {calls, readers} = fake(
      {'hb-a': {labels: ['handed-off', `sid:${sid(1)}`]}},
      {checkouts},
    );
    const result = await resolveFocus('hb-a', readers, dry);
    expect(refusedReason(result)).toContain(
      'hb-a handed off, successor not linked yet',
    );
    expect(focusJsonOf(result).resume).toBe(resume);
    expect(calls.pane).toEqual([]);
  });

  test('the handed-off note line alone counts too', async () => {
    const {readers} = fake({
      'hb-a': {
        labels: [`sid:${sid(1)}`],
        notes: '- 2026-11-07 14:00: handed off — next: the pull preflight',
      },
    });
    expect(refusedReason(await resolveFocus('hb-a', readers, dry))).toContain(
      'successor not linked yet',
    );
  });

  // home-base-zoaly D8: no longer refused (it was, as handoffStopped, until
  // 2026-12-03). The real records are tested in the D8 describes below.
  test('a refused handoff with no successor is the live session: its pane is looked up (D8)', async () => {
    const {calls, readers} = fake(
      {
        'hb-a': {
          labels: ['handoff-refused', `sid:${sid(1)}`],
          notes:
            '- 2026-11-07 14:00: handoff refused: too-many-sessions — 9 open',
        },
      },
      {checkouts},
    );
    const result = await resolveFocus('hb-a', readers, dry);
    expect(result.kind).toBe('dryRun');
    expect(calls.pane).toEqual([sid(1)]);
    expect(focusJsonOf(result).notes).toEqual([
      "hb-a's handoff was refused (too-many-sessions) on 2026-11-07 14:00, and no successor started, so it is still the live session",
    ]);
  });

  test('a refused handoff whose note line cannot be read says so in its note (rule 7)', async () => {
    const {readers} = fake({
      'hb-a': {labels: ['handoff-refused', `sid:${sid(1)}`]},
    });
    const result = await resolveFocus('hb-a', readers, dry);
    expect(result.kind).toBe('dryRun');
    expect(focusJsonOf(result).notes).toEqual([
      "hb-a's handoff was refused (reason not recorded) at an unknown time, and no successor started, so it is still the live session",
    ]);
  });

  test("a successor's recorded pickup failure naming the head is refused", async () => {
    const {readers} = fake(
      {'hb-a': {labels: [`sid:${sid(1)}`]}},
      {
        pickups: {
          failures: [
            {
              predecessorBeadId: 'hb-a',
              reason: 'br update failed',
              sessionId: sid(9),
            },
          ],
          kind: 'read',
        },
      },
    );
    expect(refusedReason(await resolveFocus('hb-a', readers, dry))).toContain(
      `session ${sid(9)} tried to pick up hb-a's handoff and failed`,
    );
  });

  test('pickup records that cannot be read refuse', async () => {
    const {readers} = fake(
      {'hb-a': {labels: [`sid:${sid(1)}`]}},
      {pickups: {kind: 'failed', reason: 'x.json is not JSON'}},
    );
    expect(refusedReason(await resolveFocus('hb-a', readers, dry))).toContain(
      'x.json is not JSON',
    );
  });
});

describe('thread focus: the pane and the sid label', () => {
  const checkouts = {[sid(1)]: '/Users/demo/Dev/app'};

  test('a pane that is none refuses and prints the resume command', async () => {
    const {calls, readers} = fake(
      {'hb-a': {labels: [`sid:${sid(1)}`]}},
      {checkouts, pane: {kind: 'none'}},
    );
    const result = await resolveFocus('hb-a', readers, {dryRun: false});
    expect(refusedReason(result)).toContain('is in no live cmux pane');
    expect(focusJsonOf(result).resume).toBe(
      `cd /Users/demo/Dev/app && claude --resume ${sid(1)}`,
    );
    expect(calls.run).toEqual([]);
  });

  test('a pane that is unknown refuses, and the recorded pane is NOT used', async () => {
    const {calls, readers} = fake(
      {
        'hb-a': {
          labels: [
            `sid:${sid(1)}`,
            'cmux-ws:STALE-WORKSPACE',
            'cmux-surface:STALE-SURFACE',
          ],
        },
      },
      {
        checkouts,
        pane: {
          kind: 'unknown',
          reason: 'ps refused: Operation not permitted',
          recorded: {surface: 'STALE-SURFACE', workspace: 'STALE-WORKSPACE'},
        },
      },
    );
    const result = await resolveFocus('hb-a', readers, {dryRun: false});
    const json = focusJsonOf(result);
    expect(refusedReason(result)).toContain('pane is unknown: ps refused');
    expect(json.argv).toBeNull();
    expect(json.resume).toBe(
      `cd /Users/demo/Dev/app && claude --resume ${sid(1)}`,
    );
    expect(JSON.stringify(json)).not.toContain('STALE-WORKSPACE');
    expect(calls.run).toEqual([]);
  });

  test('a head with no sid: label refuses', async () => {
    const {calls, readers} = fake({'hb-a': {labels: []}});
    expect(refusedReason(await resolveFocus('hb-a', readers, dry))).toContain(
      'hb-a has no sid: label',
    );
    expect(calls.pane).toEqual([]);
  });

  test('a head with two sid: labels refuses', async () => {
    const {calls, readers} = fake({
      'hb-a': {labels: [`sid:${sid(1)}`, `sid:${sid(2)}`]},
    });
    expect(refusedReason(await resolveFocus('hb-a', readers, dry))).toContain(
      'hb-a has 2 sid: labels',
    );
    expect(calls.pane).toEqual([]);
  });

  test('an untracked session with a live pane is focused, and says its links are not recorded', async () => {
    const {calls, readers} = fake({}, {lookup: {}});
    const result = await resolveFocus(sid(5), readers, {dryRun: false});
    expect(result.kind).toBe('focused');
    if (result.kind !== 'focused') return;
    expect(result.head.beadId).toBeNull();
    expect(result.notes.join('\n')).toContain(
      'its handoff links are not recorded',
    );
    expect(calls.show).toEqual([]);
    expect(calls.run).toEqual([
      ['focus-panel', '--panel', SURFACE, '--workspace', WORKSPACE],
    ]);
  });

  test('an untracked session with no live pane refuses', async () => {
    const {readers} = fake({}, {pane: {kind: 'none'}});
    expect(
      refusedReason(await resolveFocus(sid(5), readers, {dryRun: false})),
    ).toContain(`session ${sid(5)} is in no live cmux pane`);
  });

  test('the cmux call failing is exit 1', async () => {
    const {readers} = fake(
      {'hb-a': {labels: [`sid:${sid(1)}`]}},
      {run: {kind: 'failed', reason: 'no such panel', timedOut: false}},
    );
    const result = await resolveFocus('hb-a', readers, {dryRun: false});
    expect(result.kind).toBe('cmuxFailed');
    expect(FOCUS_EXIT[result.kind]).toBe(1);
    expect(focusText(result)).toContain('cmux focus-panel');
    expect(focusText(result)).toContain('no such panel');
  });

  test('a timed-out cmux call says the outcome is unknown', async () => {
    const {readers} = fake(
      {'hb-a': {labels: [`sid:${sid(1)}`]}},
      {run: {kind: 'failed', reason: 'Command timed out', timedOut: true}},
    );
    const result = await resolveFocus('hb-a', readers, {dryRun: false});
    expect(result.kind).toBe('cmuxFailed');
    if (result.kind === 'cmuxFailed') {
      expect(result.reason).toContain(
        'whether the tab came forward is unknown',
      );
    }
  });

  test('a target that is neither a session id nor a bead id is usage, exit 2', async () => {
    const {readers} = fake({});
    const result = await resolveFocus('not_an_id', readers, dry);
    expect(result.kind).toBe('usage');
    expect(FOCUS_EXIT.usage).toBe(2);
  });
});

describe("thread focus: the command a handed-off session's card prints (home-base-9fp8c.9, home-base-zoaly D4)", () => {
  // Both sessions of a chain keep a tab in ONE cmux workspace, and the OLD
  // session's tab is the selected one. The Pane line before home-base-zoaly
  // was `cmux select-workspace --workspace <ws>`, which brings forward that
  // workspace's selected tab: the old one. The card now prints the focus
  // command, whose target walks forward to the live head when it runs.
  const OLD_SURFACE = '0A0A0A0A-1111-4111-8111-000000000001';
  const NEW_SURFACE = '0B0B0B0B-2222-4222-8222-000000000002';
  const root = {kind: 'found' as const, root: '/Users/demo/Dev/home-base'};
  const paneOf = (surfaceId: string): PaneFact => ({
    kind: 'live',
    surfaceId,
    workspaceId: WORKSPACE,
  });

  test("the bead id on the old session's Pane line brings forward the live head's surface, not the old tab", async () => {
    // The old session's card: its own live pane is the old (selected) tab.
    const card = paneLineParts(
      paneOf(OLD_SURFACE),
      focusCommandOf('hb-old', root),
    );
    expect(card.command).toBe(
      'bun run --cwd /Users/demo/Dev/home-base justin-sdk thread focus hb-old',
    );
    // The target is the last word of the printed command, as Justin runs it.
    const target = card.command?.split(' ').at(-1) ?? '';
    expect(target).toBe('hb-old');

    const {calls, readers} = fake(
      {
        'hb-new': {labels: ['continues:hb-old', `sid:${sid(2)}`]},
        'hb-old': {labels: ['continued-by:hb-new', `sid:${sid(1)}`]},
      },
      {panes: {[sid(1)]: paneOf(OLD_SURFACE), [sid(2)]: paneOf(NEW_SURFACE)}},
    );
    const result = await resolveFocus(target, readers, {dryRun: false});
    expect(result.kind).toBe('focused');
    expect(focusJsonOf(result).argv).toEqual([
      'cmux',
      'focus-panel',
      '--panel',
      NEW_SURFACE,
      '--workspace',
      WORKSPACE,
    ]);
    expect(calls.run).toEqual([
      ['focus-panel', '--panel', NEW_SURFACE, '--workspace', WORKSPACE],
    ]);
    // Only the head's pane is looked up; the old tab is never a candidate.
    expect(calls.pane).toEqual([sid(2)]);
    expect(JSON.stringify(focusJsonOf(result))).not.toContain(OLD_SURFACE);
  });
});

describe('thread focus: runThreadFocus', () => {
  test('--json prints one object and returns the exit code', async () => {
    const {readers} = fake({
      'hb-a': {labels: ['continued-by:hb-b', `sid:${sid(1)}`]},
      'hb-b': {labels: ['continues:hb-a', 'handed-off', `sid:${sid(2)}`]},
    });
    const printed: string[] = [];
    const capture = captureWriteStdout((text) => printed.push(text));
    let code: number;
    try {
      code = await runThreadFocus({
        dryRun: true,
        json: true,
        readers,
        target: 'hb-a',
      });
    } finally {
      capture.mockRestore();
    }
    expect(code).toBe(3);
    const json = JSON.parse(printed.join('\n')) as {
      chain: string[];
      exitCode: number;
      kind: string;
    };
    expect(json.kind).toBe('refused');
    expect(json.exitCode).toBe(3);
    expect(json.chain).toEqual(['hb-a', 'hb-b']);
  });

  // home-base-9ihcl.4: --json carries where the time went, one phase per
  // reader call; the answer itself is the same object with `timings` added.
  // NEGATIVE CONTROL (2026-11-10): with runThreadFocus not wrapping the
  // readers, this failed (the phase names were []); restored, it passed.
  test('--json carries a timings field with a phase per reader call', async () => {
    const run = async (
      json: boolean,
    ): Promise<{code: number; printed: string}> => {
      const {readers} = fake({
        'hb-a': {labels: ['continued-by:hb-b', `sid:${sid(1)}`]},
        'hb-b': {labels: ['continues:hb-a', 'handed-off', `sid:${sid(2)}`]},
      });
      const printed: string[] = [];
      const capture = captureWriteStdout((text) => printed.push(text));
      try {
        const code = await runThreadFocus({
          dryRun: true,
          json,
          readers,
          target: 'hb-a',
        });
        return {code, printed: printed.join('')};
      } finally {
        capture.mockRestore();
      }
    };
    const withJson = await run(true);
    const parsed = JSON.parse(withJson.printed) as Record<string, unknown> & {
      timings: {phases: {name: string; spawns: unknown}[]; totalMs: number};
    };
    expect(parsed.timings.phases.map((phase) => phase.name)).toEqual([
      'bead read hb-a',
      'bead read hb-b',
      'reverse links hb-b',
      'checkout lookup',
    ]);
    const {timings: _timings, ...answer} = parsed;
    const {readers} = fake({
      'hb-a': {labels: ['continued-by:hb-b', `sid:${sid(1)}`]},
      'hb-b': {labels: ['continues:hb-a', 'handed-off', `sid:${sid(2)}`]},
    });
    const result = await resolveFocus('hb-a', readers, dry);
    expect(answer).toEqual(
      JSON.parse(JSON.stringify(focusJsonOf(result))) as Record<
        string,
        unknown
      >,
    );
    // Text output stays as it was: no timings in it.
    const text = await run(false);
    expect(text.code).toBe(withJson.code);
    expect(text.printed).not.toContain('timings');
  });
});

// home-base-9uzxw.5 F9: every refusal carries its own code in --json, so the
// dashboard decides from the code, never from the reason's words.
// NEGATIVE CONTROL (2026-11-07): with the pane `none` refusal given the code
// 'paneUnknown', the paneNone row failed (Expected "paneNone", Received
// "paneUnknown"); restored.
describe('thread focus: refusal codes (F9)', () => {
  const live = (labels: string[], notes?: string): FakeBead =>
    notes == null ? {labels} : {labels, notes};
  const chainBeads = (n: number): Record<string, FakeBead> => {
    const beads: Record<string, FakeBead> = {};
    for (let i = 0; i < n; i += 1) {
      beads[`hb-${i}`] = live([
        ...(i > 0 ? [`continues:hb-${i - 1}`] : []),
        ...(i < n - 1 ? [`continued-by:hb-${i + 1}`] : []),
        `sid:${sid(i + 1)}`,
      ]);
    }
    return beads;
  };
  const cases: [
    string,
    () => {readers: FocusReaders; target: string},
    FocusRefusal,
  ][] = [
    [
      'the sessions index cannot be read',
      () => ({
        readers: fake(
          {},
          {lookup: {[sid(1)]: {kind: 'failed', reason: 'EACCES'}}},
        ).readers,
        target: sid(1),
      }),
      'indexFailed',
    ],
    [
      'the target bead is not found',
      () => ({readers: fake({}).readers, target: 'hb-a'}),
      'beadNotFound',
    ],
    [
      'the target bead cannot be read',
      () => ({readers: fake({'hb-a': 'failed'}).readers, target: 'hb-a'}),
      'beadUnreadable',
    ],
    [
      'two continued-by: labels',
      () => ({
        readers: fake({
          'hb-a': live(['continued-by:hb-b', 'continued-by:hb-c']),
        }).readers,
        target: 'hb-a',
      }),
      'twoSuccessors',
    ],
    [
      'the reverse query fails',
      () => ({
        readers: fake(
          {'hb-a': live([`sid:${sid(1)}`])},
          {continuing: {kind: 'failed', reason: 'br exited 2'}},
        ).readers,
        target: 'hb-a',
      }),
      'reverseFailed',
    ],
    [
      'two beads continue the head',
      () => ({
        readers: fake({
          'hb-a': live([`sid:${sid(1)}`]),
          'hb-b': live(['continues:hb-a', `sid:${sid(2)}`]),
          'hb-c': live(['continues:hb-a', `sid:${sid(3)}`]),
        }).readers,
        target: 'hb-a',
      }),
      'reverseAmbiguous',
    ],
    [
      'a loop',
      () => ({
        readers: fake({
          'hb-a': live(['continued-by:hb-b', `sid:${sid(1)}`]),
          'hb-b': live(['continued-by:hb-a', `sid:${sid(2)}`]),
        }).readers,
        target: 'hb-a',
      }),
      'loop',
    ],
    [
      'a chain past the limit',
      () => ({
        readers: fake(chainBeads(CHAIN_WALK_LIMIT + 2)).readers,
        target: 'hb-0',
      }),
      'chainTooLong',
    ],
    [
      'a successor that is not found',
      () => ({
        readers: fake({'hb-a': live(['continued-by:hb-gone'])}).readers,
        target: 'hb-a',
      }),
      'successorMissing',
    ],
    [
      'a successor that cannot be read',
      () => ({
        readers: fake({
          'hb-a': live(['continued-by:hb-b']),
          'hb-b': 'failed',
        }).readers,
        target: 'hb-a',
      }),
      'successorUnreadable',
    ],
    [
      'handed off, no successor linked',
      () => ({
        readers: fake({'hb-a': live(['handed-off', `sid:${sid(1)}`])}).readers,
        target: 'hb-a',
      }),
      'handedOffUnlinked',
    ],
    // home-base-zoaly D8: a refused or deferred handoff is no refusal now
    // (its code, handoffStopped, is gone): the D8 describes below.
    [
      'pickup records cannot be read',
      () => ({
        readers: fake(
          {'hb-a': live([`sid:${sid(1)}`])},
          {pickups: {kind: 'failed', reason: 'x.json is not JSON'}},
        ).readers,
        target: 'hb-a',
      }),
      'pickupsUnreadable',
    ],
    [
      "a successor's pickup failed",
      () => ({
        readers: fake(
          {'hb-a': live([`sid:${sid(1)}`])},
          {
            pickups: {
              failures: [
                {predecessorBeadId: 'hb-a', reason: 'x', sessionId: sid(9)},
              ],
              kind: 'read',
            },
          },
        ).readers,
        target: 'hb-a',
      }),
      'pickupFailed',
    ],
    [
      'no sid: label',
      () => ({readers: fake({'hb-a': live([])}).readers, target: 'hb-a'}),
      'sidMissing',
    ],
    [
      'two sid: labels',
      () => ({
        readers: fake({'hb-a': live([`sid:${sid(1)}`, `sid:${sid(2)}`])})
          .readers,
        target: 'hb-a',
      }),
      'sidAmbiguous',
    ],
    [
      'the pane lookup throws',
      () => {
        const {readers} = fake({'hb-a': live([`sid:${sid(1)}`])});
        return {
          readers: {
            ...readers,
            pane: () => Promise.reject(new Error('lsof crashed')),
          },
          target: 'hb-a',
        };
      },
      'paneLookupFailed',
    ],
    [
      'no live pane',
      () => ({
        readers: fake({'hb-a': live([`sid:${sid(1)}`])}, {pane: {kind: 'none'}})
          .readers,
        target: 'hb-a',
      }),
      'paneNone',
    ],
    [
      'an unknown pane',
      () => ({
        readers: fake(
          {'hb-a': live([`sid:${sid(1)}`])},
          {pane: {kind: 'unknown', reason: 'ps refused', recorded: null}},
        ).readers,
        target: 'hb-a',
      }),
      'paneUnknown',
    ],
  ];

  test('the table covers every code once', () => {
    expect(cases.map(([, , code]) => code).sort()).toEqual(
      [...FOCUS_REFUSALS].sort(),
    );
  });

  for (const [name, setup, code] of cases) {
    test(`${name}: refusal ${code}`, async () => {
      const {readers, target} = setup();
      const json = focusJsonOf(await resolveFocus(target, readers, dry));
      expect(json.kind).toBe('refused');
      expect(json.refusal).toBe(code);
    });
  }

  test('anything but a refusal has refusal null', async () => {
    const {readers} = fake({'hb-a': live([`sid:${sid(1)}`])});
    expect(
      focusJsonOf(await resolveFocus('hb-a', readers, dry)).refusal,
    ).toBeNull();
    expect(
      focusJsonOf(await resolveFocus('not a target', readers, dry)).refusal,
    ).toBeNull();
  });
});

// home-base-dfilh.10: a head whose `thread handoff` the gate refused or
// deferred, with no successor, from the bead the real handOff() and
// recordRefusal / recordDeferral leave behind (real br in $TMPDIR). It
// carries handed-off and the "handed off" note line too, which once read as
// handed off here.
//
// home-base-zoaly D8 (2026-12-03): that head is the live session, so its pane
// is looked up like any head's, and the result carries one note saying so.
// Until D8 it was refused as handoffStopped before any pane lookup, with
// "Resume it instead" (dfilh.10's criterion 2, retracted).
// NEGATIVE CONTROLS (2026-12-03, each restored and re-run green):
// (1) the old handoffStopped refusal put back in resolveFocus: every live,
// none, unknown and lookup-failed test here failed (kind "refused" where
// "dryRun" was expected; refusal "handoffStopped" where "paneNone",
// "paneUnknown" or "paneLookupFailed" was expected), and the successor-started
// test stayed green; (2) the note never pushed: the same tests failed on
// their notes (Received []); (3) handoffStopFocusNote always saying
// "refused": the deferred test failed on its note; (4) D5's
// PANE_NOT_LOOKED_UP without paneUnknown: the unknown-pane test here and the
// 5igc3 one failed (D5's words missing).
describe('thread focus: a refused or deferred handoff, from the real records (dfilh.10, zoaly D8)', () => {
  const sandboxes: Sandbox[] = [];
  afterEach(() => {
    for (const sb of sandboxes.splice(0)) sb.cleanup();
  });

  async function headAfter(
    verdict: 'deferred' | 'refused',
    extra: string[] = [],
  ): Promise<FocusBead> {
    const w = await refusedHandoffWorld(sandboxes);
    await handOffHere(w);
    if (verdict === 'refused') refuse(w);
    else defer(w);
    if (extra.length > 0) addLabels(w, extra);
    const now = sessionBeadNow(w);
    return {
      db: w.db,
      id: w.beadId,
      labels: now.labels,
      notes: now.notes,
      title: now.title,
    };
  }

  const CHECKOUT = '/Users/demo/Dev/refused-repo';
  const RESUME = `cd ${CHECKOUT} && claude --resume ${REFUSED_SID}`;
  /** The stamp recordRefusal and recordDeferral wrote, in this machine's zone. */
  const STAMP = noteStamp(REFUSED_NOW);
  const refusedNote = (id: string): string =>
    `${id}'s handoff was refused (usageHigh) on ${STAMP}, and no successor started, so it is still the live session`;

  /** Fake readers over the real bead, with a fake pane reader (live unless `pane`). */
  function fakeFor(bead: FocusBead, pane?: PaneFact): Fake {
    return fake(
      {[bead.id]: {labels: [...bead.labels], notes: bead.notes ?? undefined}},
      {
        checkouts: {[REFUSED_SID]: CHECKOUT},
        ...(pane == null ? {} : {pane}),
      },
    );
  }

  function readersFor(bead: FocusBead): FocusReaders {
    return fakeFor(bead).readers;
  }

  test('refused, no successor, a live tab: focused, with one note saying why it is the live session', async () => {
    const head = await headAfter('refused');
    expect(head.labels).toContain('handed-off');
    expect(head.labels).toContain('handoff-refused');
    expect(head.notes ?? '').toMatch(/: handed off — /u);
    const {calls, readers} = fakeFor(head);
    const result = await resolveFocus(head.id, readers, dry);
    const json = focusJsonOf(result);
    expect(json.kind).toBe('dryRun');
    expect(json.refusal).toBeNull();
    expect(json.argv).toEqual([
      'cmux',
      'focus-panel',
      '--panel',
      SURFACE,
      '--workspace',
      WORKSPACE,
    ]);
    expect(calls.pane).toEqual([REFUSED_SID]);
    expect(json.notes).toEqual([refusedNote(head.id)]);
    const text = focusText(result);
    expect(text).toContain(
      `Would run: cmux focus-panel --panel ${SURFACE} --workspace ${WORKSPACE}`,
    );
    expect(text).toContain(`  Note: ${refusedNote(head.id)}`);
    expect(text).not.toContain('Resume it instead');
  });

  test('refused, no successor, a live tab, not a dry run: focus-panel runs on its tab', async () => {
    const head = await headAfter('refused');
    const {calls, readers} = fakeFor(head);
    const result = await resolveFocus(head.id, readers, {dryRun: false});
    expect(result.kind).toBe('focused');
    expect(calls.run).toEqual([
      ['focus-panel', '--panel', SURFACE, '--workspace', WORKSPACE],
    ]);
    expect(focusJsonOf(result).notes).toEqual([refusedNote(head.id)]);
  });

  test('deferred, no successor, a live tab: focused too, and the note says deferred', async () => {
    const head = await headAfter('deferred');
    expect(head.labels).toContain('handoff-deferred');
    const result = await resolveFocus(head.id, readersFor(head), dry);
    const json = focusJsonOf(result);
    expect(json.kind).toBe('dryRun');
    expect(json.notes).toEqual([
      `${head.id}'s handoff was deferred (cmuxSlow) on ${STAMP}, and no successor started, so it is still the live session`,
    ]);
  });

  test('refused, no successor, no tab: paneNone with its resume line, and the note', async () => {
    const head = await headAfter('refused');
    const result = await resolveFocus(
      head.id,
      fakeFor(head, {kind: 'none'}).readers,
      dry,
    );
    const json = focusJsonOf(result);
    expect(json.refusal).toBe('paneNone');
    expect(json.resume).toBe(RESUME);
    expect(json.notes).toEqual([refusedNote(head.id)]);
    const text = focusText(result);
    expect(text).toContain(`  Resume it instead: ${RESUME}`);
    expect(text).not.toContain(FOCUS_LOOKUP_ELSEWHERE);
  });

  test('refused, no successor, an unknown pane: D5 words, no resume line, and the note', async () => {
    const head = await headAfter('refused');
    const result = await resolveFocus(
      head.id,
      fakeFor(head, {kind: 'unknown', reason: 'ps refused', recorded: null})
        .readers,
      dry,
    );
    expect(focusJsonOf(result).refusal).toBe('paneUnknown');
    expect(focusJsonOf(result).notes).toEqual([refusedNote(head.id)]);
    const text = focusText(result);
    expect(text).toContain(`  ${FOCUS_LOOKUP_ELSEWHERE}`);
    expect(text).not.toContain('Resume it instead');
    expect(text).not.toContain('claude --resume');
  });

  test('refused, no successor, the pane lookup fails: D5 words, no resume line, and the note', async () => {
    const head = await headAfter('refused');
    const {readers} = fakeFor(head);
    const result = await resolveFocus(
      head.id,
      {...readers, pane: () => Promise.reject(new Error('lsof crashed'))},
      dry,
    );
    expect(focusJsonOf(result).refusal).toBe('paneLookupFailed');
    expect(focusJsonOf(result).notes).toEqual([refusedNote(head.id)]);
    const text = focusText(result);
    expect(text).toContain(`  ${FOCUS_LOOKUP_ELSEWHERE}`);
    expect(text).not.toContain('claude --resume');
  });

  test('refused, then a real handoff (successor-started, dfilh.9 D3): handedOffUnlinked, as before', async () => {
    const head = await headAfter('refused', ['successor-started']);
    const result = await resolveFocus(head.id, readersFor(head), dry);
    expect(focusJsonOf(result).refusal).toBe('handedOffUnlinked');
  });

  test('handedOffSignOf: none on the refused or deferred head; handed-off once a successor started', async () => {
    expect(handedOffSignOf(await headAfter('refused'))).toBeNull();
    expect(handedOffSignOf(await headAfter('deferred'))).toBeNull();
    expect(
      handedOffSignOf(await headAfter('refused', ['successor-started'])),
    ).toBe('handed-off');
  });
});

// home-base-zoaly D8: the case D8 fixes. home-base-5igc3 is the live mayor
// (Scorpio-28). On 2026-12-01 the gate refused its `thread spawn` (usageHigh),
// which labels the caller handoff-refused, with no handed-off label. On
// 2026-12-03 `thread focus` refused it as handoffStopped and printed "Resume
// it instead" without looking up its tab. The labels below are br's for
// home-base-5igc3 and its predecessor home-base-13h2s on 2026-12-03,
// verbatim. The notes are 5igc3's, verbatim except that the third line's text
// after "Mayor H28 to H29." is cut; that line is kept because "handed off by
// compaction" must not read as `thread handoff`'s "handed off" line.
// NEGATIVE CONTROLS (2026-12-03, each restored and re-run green):
// (1) the old handoffStopped refusal put back: live, chain, none, unknown
// and pickup failed (refusal "handoffStopped" where null, "paneNone",
// "paneUnknown" or "pickupFailed" was expected); (2) handedOffSignOf
// returning null for `awaiting`: the real-handoff test failed (refusal null
// where "handedOffUnlinked" was expected: it would have been focused); (3)
// the note pushed before the pickup check: the pickup test failed on its
// notes (the note where [] was expected).
describe('thread focus: home-base-5igc3, the live mayor whose spawn was refused (zoaly D8)', () => {
  const MAYOR = 'home-base-5igc3';
  const MAYOR_SID = 'e62720a3-0f99-4f74-9411-c34ecaf6edbe';
  const MAYOR_LABELS = [
    'chain:Scorpio',
    'cmux-surface:16784EEF-E8D7-48F7-9256-E4E964B76FBE',
    'cmux-ws:AD40790F-826E-4636-ACE7-8C1C244AD16D',
    'continues:home-base-13h2s',
    'handoff-number:28',
    'handoff-refused',
    'picked-up',
    'session',
    'session-role:mayor',
    `sid:${MAYOR_SID}`,
    'spawned:home-base-3piee',
    'spawned:home-base-j54ig',
    'spawned:home-base-t6f4o',
    'spawned:voice-recorder-9d5i',
    'title-set:2026-12-01T04:53:57Z',
  ];
  const MAYOR_NOTES = [
    '- 2026-11-30 20:56: picked up by home-base-5igc3: 50 requests, 18 questions carried over',
    '- 2026-12-01 16:13: handoff refused: usageHigh — thread spawn: the week window is at 93 % (ceiling 90 %), sampled 2026-12-01T23:57:11.140Z',
    '- 2026-12-02 23:29: handed off by compaction — Mayor H28 to H29.',
    '- 2026-12-02 23:31: continued by compaction #1 (manual)',
  ].join('\n');
  const PREDECESSOR = 'home-base-13h2s';
  const PREDECESSOR_LABELS = [
    'chain:Scorpio',
    'cmux-surface:E46D674B-008B-4C8B-B6AE-537DFBC5DEDC',
    'cmux-ws:AD40790F-826E-4636-ACE7-8C1C244AD16D',
    'continued-by:home-base-5igc3',
    'continues:home-base-rouqt',
    'handed-off',
    'handoff-number:27',
    'picked-up',
    'pickup-expected',
    'session',
    'session-role:mayor',
    'sid:cf3e1124-23f8-4dcb-b9e2-fd6f4d8edc40',
    'spawned:home-base-ej8ag',
    'spawned:home-base-gko2v',
    'spawned:home-base-np9ui',
    'spawned:home-base-sxw75',
    'spawned:home-base-xxtlj',
    'successor-started',
    'title-set:2026-11-29T11:36:50Z',
  ];
  const CHECKOUT = '/Users/jhaa/Dev/home-base';
  const NOTE = `${MAYOR}'s handoff was refused (usageHigh) on 2026-12-01 16:13, and no successor started, so it is still the live session`;

  function mayorFake(
    options: {
      extra?: string[];
      pane?: PaneFact;
      pickups?: PickupFailuresRead;
    } = {},
  ): Fake {
    return fake(
      {
        [MAYOR]: {
          labels: [...MAYOR_LABELS, ...(options.extra ?? [])],
          notes: MAYOR_NOTES,
        },
        [PREDECESSOR]: {labels: PREDECESSOR_LABELS},
      },
      {
        checkouts: {[MAYOR_SID]: CHECKOUT},
        ...(options.pane == null ? {} : {pane: options.pane}),
        ...(options.pickups == null ? {} : {pickups: options.pickups}),
      },
    );
  }

  test('a live tab: focused, the note says why, and the text is exactly this', async () => {
    const {calls, readers} = mayorFake();
    const result = await resolveFocus(MAYOR, readers, dry);
    expect(focusJsonOf(result).refusal).toBeNull();
    expect(calls.pane).toEqual([MAYOR_SID]);
    expect(focusText(result)).toBe(
      [
        `Dry run: would focus ${MAYOR} (session ${MAYOR_SID}): "title of ${MAYOR}"`,
        `  Would run: cmux focus-panel --panel ${SURFACE} --workspace ${WORKSPACE}`,
        `  Note: ${NOTE}`,
      ].join('\n\n') + '\n',
    );
  });

  test('the chain from its predecessor home-base-13h2s (the Scorpio chain) ends on its tab', async () => {
    const {calls, readers} = mayorFake();
    const result = await resolveFocus(PREDECESSOR, readers, dry);
    expect(result.kind).toBe('dryRun');
    if (result.kind !== 'dryRun') return;
    expect(result.chain).toEqual([PREDECESSOR, MAYOR]);
    expect(result.head.beadId).toBe(MAYOR);
    expect(result.argv).toEqual([
      'focus-panel',
      '--panel',
      SURFACE,
      '--workspace',
      WORKSPACE,
    ]);
    expect(calls.pane).toEqual([MAYOR_SID]);
    expect(result.notes).toEqual([NOTE]);
  });

  test('no tab: paneNone with its resume line, and the note; the text is exactly this', async () => {
    const result = await resolveFocus(
      MAYOR,
      mayorFake({pane: {kind: 'none'}}).readers,
      dry,
    );
    expect(focusJsonOf(result).refusal).toBe('paneNone');
    expect(focusText(result)).toBe(
      [
        `Refused: ${MAYOR} (session ${MAYOR_SID}) is in no live cmux pane (none found by the pid/tty join or the status line)`,
        `  Head: ${MAYOR} (session ${MAYOR_SID}): "title of ${MAYOR}"`,
        `  Resume it instead: cd ${CHECKOUT} && claude --resume ${MAYOR_SID}`,
        `  Note: ${NOTE}`,
      ].join('\n\n') + '\n',
    );
  });

  test('an unknown pane: D5 words, no resume line, and the note', async () => {
    const result = await resolveFocus(
      MAYOR,
      mayorFake({
        pane: {
          kind: 'unknown',
          reason: 'the Claude Code sandbox refused ps',
          recorded: null,
        },
      }).readers,
      dry,
    );
    expect(focusJsonOf(result).refusal).toBe('paneUnknown');
    const text = focusText(result);
    expect(text).toContain(`  ${FOCUS_LOOKUP_ELSEWHERE}`);
    expect(text).not.toContain('claude --resume');
    expect(text).toContain(`  Note: ${NOTE}`);
  });

  test('awaiting a successor: once it hands off for real (handed-off, successor-started), handedOffUnlinked, and no pane is looked up', async () => {
    const {calls, readers} = mayorFake({
      extra: ['handed-off', 'successor-started'],
    });
    const result = await resolveFocus(MAYOR, readers, dry);
    expect(focusJsonOf(result).refusal).toBe('handedOffUnlinked');
    expect(calls.pane).toEqual([]);
    expect(focusJsonOf(result).notes).toEqual([]);
  });

  test('a recorded pickup failure naming it: pickupFailed, without the note (a successor did start)', async () => {
    const {calls, readers} = mayorFake({
      pickups: {
        failures: [
          {
            predecessorBeadId: MAYOR,
            reason: 'its bead could not be read',
            sessionId: sid(9),
          },
        ],
        kind: 'read',
      },
    });
    const result = await resolveFocus(MAYOR, readers, dry);
    expect(focusJsonOf(result).refusal).toBe('pickupFailed');
    expect(focusJsonOf(result).notes).toEqual([]);
    expect(calls.pane).toEqual([]);
  });
});

// home-base-9uzxw.5 F10: what the dashboard's y re-read refuses on.
describe('handedOffSignOf (F10)', () => {
  test('continued-by:, handed-off and the note line each count; nothing else does', () => {
    expect(
      handedOffSignOf({labels: ['continued-by:hb-b', 'sid:x'], notes: null}),
    ).toBe('continued-by:hb-b');
    expect(handedOffSignOf({labels: ['handed-off'], notes: null})).toBe(
      'handed-off',
    );
    expect(
      handedOffSignOf({
        labels: [],
        notes: '- 2026-11-07 14:00: handed off — next: the pull preflight',
      }),
    ).toBe('a "handed off" note');
    expect(
      handedOffSignOf({
        labels: ['continues:hb-a', 'sid:x'],
        notes: '- 2026-11-07: answered',
      }),
    ).toBeNull();
  });
});
