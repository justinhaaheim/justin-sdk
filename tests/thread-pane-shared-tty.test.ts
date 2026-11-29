/**
 * home-base-9fp8c.1 A: two tabs on one tty. cmux keeps an exited tab's old
 * tty, so `cmux tree` can list one tty on two surfaces (measured 2026-11-28:
 * ttys052 on the live surface:1000000191 and on surface:1000000100, a HEALTH
 * tab whose claude had exited). The join must place the session on the tab
 * the hook store names, whatever the tree's order, and on none when the hook
 * store does not settle it: unknown, never a guess (critical rule 7).
 *
 * Fake cmux, ps and hook store only: nothing here reaches the real cmux, ps
 * or ~/.cmuxterm.
 *
 * NEGATIVE CONTROL: recorded in home-base-9fp8c.1's notes.
 */

import type {
  CmuxRunner,
  HookStore,
  LiveSurface,
  ProcessRunner,
} from '../src/thread/pane-join';
import type {Sandbox} from './sandbox';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {join} from 'path';

import {
  attributeSessions,
  lookupPanes,
  parseProcessList,
  SHARED_TTY_REASON,
} from '../src/thread/pane-join';
import {paneFactOf} from '../src/thread/session-card';
import {createSandbox} from './sandbox';

const SESSION = '16a124c5-0000-4000-8000-000000000001';

const PS = [
  '  PID  PPID TTY      ELAPSED COMMAND',
  ' 5566     1 ttys052    01:00 /Users/x/.local/bin/claude --resume a',
].join('\n');

const LIVE_TAB: LiveSurface = {
  id: '82BB8082-35C3-4499-A2C6-F9B2C2DF4621',
  paneRef: 'pane:1',
  ref: 'surface:1000000191',
  title: '[HOME] Session names match in the inbox, cmux and the Claude app',
  tty: 'ttys052',
  type: 'terminal',
  workspaceId: '72EB49CF-E3E8-4CF4-9E2E-3688BB73E395',
  workspaceRef: 'workspace:1000000112',
  workspaceTitle:
    '[HOME] Session names match in the inbox, cmux and the Claude app',
};

const EXITED_TAB: LiveSurface = {
  id: '590BCE77-DDEB-4B0A-ABEC-085B67AC9294',
  paneRef: 'pane:2',
  ref: 'surface:1000000100',
  title: '✳ [HEALTH] Get the battery-saving Live Activity',
  tty: 'ttys052',
  type: 'terminal',
  workspaceId: '6BB75431-A7CC-4320-858B-BE04612E5838',
  workspaceRef: 'workspace:1000000060',
  workspaceTitle:
    '[HEALTH] Live Activities stop showing seconds, merged and built for me to try',
};

function store(surfaceId: string | null): HookStore {
  return {
    sessions: {
      [SESSION]: {
        pid: 5566,
        sessionId: SESSION,
        surfaceId,
        workspaceId: LIVE_TAB.workspaceId,
      },
    },
  };
}

function placed(surfaceId: string | null, surfaces: LiveSurface[]) {
  const [only] = attributeSessions(
    store(surfaceId),
    parseProcessList(PS),
    surfaces,
  );
  if (only == null) throw new Error('no session attributed');
  return only;
}

describe('home-base-9fp8c.1 A: a tty two tabs report (pure)', () => {
  test('the hook store names one of the two tabs: the session goes on that one, whatever their order in the tree', () => {
    for (const order of [
      [LIVE_TAB, EXITED_TAB],
      [EXITED_TAB, LIVE_TAB],
    ]) {
      expect(placed(LIVE_TAB.id ?? null, order)).toMatchObject({
        alive: true,
        sharedTtyRefs: null,
        surfaceRef: 'surface:1000000191',
        tty: 'ttys052',
      });
    }
    // A uuid's case carries nothing.
    expect(
      placed((LIVE_TAB.id ?? '').toLowerCase(), [LIVE_TAB, EXITED_TAB])
        .surfaceRef,
    ).toBe('surface:1000000191');
  });

  test('the hook store names neither tab, or names no tab, or both tabs carry its uuid: the tty join places it nowhere and names both', () => {
    const both = ['surface:1000000191', 'surface:1000000100'];
    for (const surfaceId of [
      'AAAAAAAA-0000-4000-8000-00000000000A',
      null,
      '',
    ]) {
      expect(placed(surfaceId, [LIVE_TAB, EXITED_TAB])).toMatchObject({
        alive: true,
        sharedTtyRefs: both,
        surfaceRef: null,
      });
    }
    const twin: LiveSurface = {...EXITED_TAB, id: LIVE_TAB.id ?? null};
    expect(placed(LIVE_TAB.id ?? null, [LIVE_TAB, twin])).toMatchObject({
      alive: true,
      sharedTtyRefs: both,
      surfaceRef: null,
    });
  });

  test('a tty one tab reports places the session on it exactly as before, whatever the hook store says', () => {
    for (const surfaceId of [
      LIVE_TAB.id ?? null,
      'AAAAAAAA-0000-4000-8000-00000000000A',
      null,
    ]) {
      expect(placed(surfaceId, [LIVE_TAB])).toMatchObject({
        alive: true,
        sharedTtyRefs: null,
        surfaceRef: 'surface:1000000191',
      });
    }
  });
});

const TREE = {
  windows: [
    {
      ref: 'window:1',
      workspaces: [LIVE_TAB, EXITED_TAB].map((tab) => ({
        id: tab.workspaceId,
        panes: [
          {
            ref: tab.paneRef,
            surfaces: [
              {
                id: tab.id,
                ref: tab.ref,
                title: tab.title,
                tty: tab.tty,
                type: tab.type,
              },
            ],
          },
        ],
        ref: tab.workspaceRef,
        title: tab.workspaceTitle,
      })),
    },
  ],
};

/** The tree, and a shell prompt (no Claude status line) on every screen. */
function fakeCmux(): CmuxRunner & {screens: string[]} {
  const screens: string[] = [];
  const run = (args: readonly string[]) => {
    if (args.includes('tree')) {
      return Promise.resolve({
        kind: 'ok' as const,
        stdout: JSON.stringify(TREE),
      });
    }
    screens.push(args[args.indexOf('--surface') + 1] ?? '?');
    return Promise.resolve({kind: 'ok' as const, stdout: 'jhaa@mac ~ % '});
  };
  return Object.assign(run, {screens});
}

const okPs: ProcessRunner = () =>
  Promise.resolve({kind: 'ok', stdout: PS} as const);

let sb: Sandbox;
let sessionFilePath: string;

beforeAll(() => {
  sb = createSandbox();
  sessionFilePath = join(sb.path, 'session-com.cmuxterm.app.json');
  sb.writeFile('session-com.cmuxterm.app.json', JSON.stringify({windows: []}));
});

afterAll(() => {
  sb.cleanup();
});

async function lookupWith(surfaceId: string | null) {
  const name = `store-${surfaceId ?? 'none'}.json`;
  sb.writeFile(name, JSON.stringify(store(surfaceId)));
  const cmux = fakeCmux();
  const lookup = await lookupPanes({
    cmux,
    hookStorePath: join(sb.path, name),
    ps: okPs,
    sessionFilePath,
  });
  if (!lookup.ok) throw new Error(lookup.reason);
  return {cmux, lookup};
}

describe('home-base-9fp8c.1 A: lookupPanes on a tty two tabs report', () => {
  test('the hook store names the live tab: the card selects its workspace, not the exited tab’s', async () => {
    const {cmux, lookup} = await lookupWith(LIVE_TAB.id ?? null);
    expect(lookup.bySession.get(SESSION)).toEqual({
      source: 'hook-store',
      surfaceId: '82BB8082-35C3-4499-A2C6-F9B2C2DF4621',
      workspaceId: '72EB49CF-E3E8-4CF4-9E2E-3688BB73E395',
    });
    expect(paneFactOf(lookup, SESSION, null)).toEqual({
      kind: 'live',
      surfaceId: '82BB8082-35C3-4499-A2C6-F9B2C2DF4621',
      workspaceId: '72EB49CF-E3E8-4CF4-9E2E-3688BB73E395',
    });
    expect(lookup.statusLine.unknownSessions.has(SESSION)).toBe(false);
    // The exited tab still reports a Claude tty, so its screen is checked.
    expect(cmux.screens).toEqual(['surface:1000000100']);
  });

  test('the hook store names neither tab and no status line confirms it: unknown with the tty reason, never none and never a tab', async () => {
    const {cmux, lookup} = await lookupWith(null);
    expect(lookup.bySession.has(SESSION)).toBe(false);
    const why = lookup.statusLine.unknownSessions.get(SESSION) ?? '';
    expect(why.startsWith(SHARED_TTY_REASON)).toBe(true);
    expect(why).toContain('surface:1000000191, surface:1000000100');
    expect(why).toContain('pid 5566');
    const fact = paneFactOf(lookup, SESSION, null);
    expect(fact).toEqual({kind: 'unknown', reason: why, recorded: null});
    // Both tabs went to the status line, which could place neither.
    expect([...cmux.screens].sort()).toEqual([
      'surface:1000000100',
      'surface:1000000191',
    ]);
  });
});
