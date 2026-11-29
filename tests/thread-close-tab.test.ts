/**
 * `thread close --tab` and `--handed-off` (home-base-v8z8d.2.1). The same
 * kind of fake world as thread-close.test.ts (a tiny cmux model, fake ps,
 * kill, clock, hook store and transcripts), with workspaces that hold more
 * than one tab and a fake `close-surface`. Every outside effect is appended to
 * one event log, so the tests assert ORDER and what was NOT touched. No test
 * reaches the real cmux, ps, br or any process (D-NO-LIVE-RUNS).
 */

import type {
  CloseDeps,
  CloseLogLine,
  CloseOptions,
  HandedOffCandidate,
  HandedOffRead,
  HandedOffUnread,
} from '../src/thread/close';
import type {CmuxCall} from '../src/thread/cmux';
import type {RestoredTtys} from '../src/thread/cmux-session-file';
import type {LiveSession} from '../src/thread/live-sessions';
import type {HookStore, RawTree} from '../src/thread/pane-join';
import type {PidCommand} from '../src/thread/workspace-close';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {basename, dirname, join} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {
  closesLogPath,
  closeSurfaceArgs,
  closeWorkspaces,
  handedOffSelection,
  selectHandedOff,
} from '../src/thread/close';
import {joinLiveSessions} from '../src/thread/live-sessions';
import {
  flattenTree,
  NO_BREAK_SPACE,
  parseProcessList,
} from '../src/thread/pane-join';
import {serializeSighting} from '../src/thread/session-index';
import {ttyProofOf} from '../src/thread/stale-tty';
import {NO_RESTORED_TTYS, restoredTtys} from './stale-tty-fixtures';

const CLAUDE = '/Users/jhaa/.local/bin/claude';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function sid(n: number): string {
  return `${`0000000${n}`.slice(-8)}-1111-4222-8333-000000000000`;
}
function wsId(n: number): string {
  return `C${`000000${n}`.slice(-7)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA`;
}
function winId(n: number): string {
  return `B${`000000${n}`.slice(-7)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA`;
}
function surfId(n: number): string {
  return `E${`000000${n}`.slice(-7)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA`;
}

const RULE = '─'.repeat(40);

function idleClaude(session: string): string {
  return [
    '⏺ Done: the tests pass.',
    '',
    '✻ Cooked for 3m 2s',
    '',
    RULE,
    `❯${NO_BREAK_SPACE}`,
    RULE,
    `  ◈ v2.1.302   ⌗ ${session}`,
  ].join('\n');
}

function draftClaude(session: string, typed: string): string {
  return idleClaude(session).replace(`❯${NO_BREAK_SPACE}`, `❯ ${typed}`);
}

function workingClaude(session: string): string {
  return idleClaude(session).replace(
    '✻ Cooked for 3m 2s',
    '✢ Inferring… (2m 40s · ↓ 9.8k tokens)',
  );
}

interface Pane {
  id: string;
  /**
   * home-base-kwand.28: the tab's `isPinned` in cmux's session file;
   * undefined is false, null leaves the key out, 'unlisted' leaves the
   * whole panel out of the file.
   */
  pinnedTab?: boolean | null | 'unlisted';
  /** What a failed read-screen says (default "surface not ready"). */
  readError?: string;
  ref: string;
  /** One screen per read; the last one repeats. null = cmux cannot read it. */
  screens: (string | null)[];
  tty: string | null;
  /**
   * cmux tree's surface `type` (home-base-v8z8d.2.3): undefined is
   * 'terminal'; null leaves the key out of the tree.
   */
  type?: string | null;
}

interface Workspace {
  id: string;
  panes: Pane[];
  /** cmux tree's `pinned` (home-base-kwand.13); absent means false. */
  pinned?: boolean;
  ref: string;
  title: string;
}

interface Model {
  windows: {id: string; ref: string; workspaces: Workspace[]}[];
}

interface Proc {
  command: string;
  onTerm: 'exit' | 'ignore';
  pid: number;
  tty: string;
}

/** A tab (pane n, surface n, tty ttys0n) showing `screens`. */
function tab(
  n: number,
  screens: (string | null)[],
  more: {
    id?: string;
    readError?: string;
    tty?: string | null;
    type?: string | null;
  } = {},
): Pane {
  return {
    id: more.id ?? surfId(n),
    ...(more.readError == null ? {} : {readError: more.readError}),
    ref: `surface:${n}`,
    screens,
    tty: more.tty === undefined ? `ttys0${n}` : more.tty,
    ...(more.type === undefined ? {} : {type: more.type}),
  };
}

/** One window holding the given workspaces (number → tabs). */
function windowOf(workspaces: {n: number; tabs: Pane[]}[]): Model {
  return {
    windows: [
      {
        id: winId(1),
        ref: 'window:1',
        workspaces: workspaces.map((entry) => ({
          id: wsId(entry.n),
          panes: entry.tabs,
          ref: `workspace:${entry.n}`,
          title: `[A] title ${entry.n}`,
        })),
      },
    ],
  };
}

/** `claude --session-id <sid(n)>` on ttys0<n>, the way cmux starts panes. */
function claudeProc(n: number): Proc {
  return {
    command: `${CLAUDE} --session-id ${sid(n)} --settings x`,
    onTerm: 'exit',
    pid: 1000 + n,
    tty: `ttys0${n}`,
  };
}

/**
 * A successor started by a handoff: no session id on its command line, so
 * only the hook store names it (as a real handoff successor is).
 */
function successorProc(n: number): Proc {
  return {
    command: `${CLAUDE} --permission-mode auto --name x go`,
    onTerm: 'exit',
    pid: 1000 + n,
    tty: `ttys0${n}`,
  };
}

function hookStoreOf(entries: [string, number][]): HookStore {
  return {
    sessions: Object.fromEntries(
      entries.map(([session, pid]) => [session, {pid, sessionId: session}]),
    ),
  };
}

interface World {
  deps: Partial<CloseDeps>;
  events: string[];
  logPath: string;
  model: Model;
  options: CloseOptions;
  stateDir: string;
}

/** The fake --handed-off read: a live session's bead is the one whose sid: names it. */
function fakeHandedOff(
  beads: readonly {id: string; labels: string[]; title: string}[],
  liveIds: readonly string[],
): HandedOffRead {
  const candidates: HandedOffCandidate[] = [];
  const unread: HandedOffUnread[] = [];
  for (const sessionId of liveIds) {
    const bead = beads.find((entry) =>
      entry.labels.includes(`sid:${sessionId}`),
    );
    if (bead == null) {
      unread.push({
        beadId: null,
        reason: 'no session bead in the fixture',
        repo: null,
        sessionId,
        title: null,
      });
      continue;
    }
    candidates.push({
      ...bead,
      beadsDir: '/fake/.beads',
      repo: 'repo-a',
      sessionId,
    });
  }
  return {candidates, kind: 'read', unread};
}

function readLog(path: string): CloseLogLine[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as CloseLogLine);
}

function world(input: {
  env?: Record<string, string>;
  handedOff?: {id: string; labels: string[]; title: string}[];
  hookStore?: HookStore;
  model: Model;
  options?: Partial<CloseOptions>;
  /** home-base-ruaep.1: cmux's `-previous` layout; default lists no tab. */
  previous?: RestoredTtys;
  procs: Proc[];
  /** home-base-v8z8d.2.2: use the real --handed-off read (index and exports). */
  realHandedOff?: boolean;
  /** home-base-kwand.28: cmux's session file cannot be read. */
  sessionFileUnreadable?: boolean;
}): World {
  const root = mkdtempSync(join(tmpdir(), 'thread-close-tab-'));
  dirs.push(root);
  const stateDir = join(root, 'state');
  const env = {
    CMUX_SOCKET_PATH: '/tmp/thread-close-tab-test/cmux.sock',
    HOME: '/nonexistent',
    JUSTIN_THREADS_STATE_DIR: stateDir,
    ...input.env,
  };
  const logPath = closesLogPath(env);
  const events: string[] = [];
  const procs = new Map(input.procs.map((proc) => [proc.pid, {...proc}]));
  const terminated = new Set<number>();
  const reads = new Map<string, number>();
  let clock = Date.parse('2026-11-11T12:00:00.000Z');

  const allPanes = (): Pane[] =>
    input.model.windows.flatMap((window) =>
      window.workspaces.flatMap((entry) => entry.panes),
    );
  const value = (args: readonly string[], flag: string): string =>
    args[args.indexOf(flag) + 1] ?? '';
  const rawTree = (): RawTree & {windows: {id: string}[]} => ({
    windows: input.model.windows.map((window) => ({
      id: window.id,
      ref: window.ref,
      workspaces: window.workspaces.map((entry) => ({
        id: entry.id,
        panes: entry.panes.map((pane) => ({
          ref: `pane:${pane.ref}`,
          surfaces: [
            {
              id: pane.id,
              ref: pane.ref,
              title: 'x',
              tty: pane.tty,
              ...(pane.type === null ? {} : {type: pane.type ?? 'terminal'}),
            },
          ],
        })),
        pinned: entry.pinned ?? false,
        ref: entry.ref,
        title: entry.title,
      })),
    })),
  });
  const screenOf = (pane: Pane, peek: boolean): string | null => {
    const index = reads.get(pane.ref) ?? 0;
    if (!peek) reads.set(pane.ref, index + 1);
    return pane.screens[Math.min(index, pane.screens.length - 1)] ?? null;
  };

  const run = (args: readonly string[]): Promise<CmuxCall> => {
    const respond = (): CmuxCall => {
      if (args[0] === 'ping') return {kind: 'ok', stdout: 'PONG\n'};
      if (args.includes('tree')) {
        return {kind: 'ok', stdout: JSON.stringify(rawTree())};
      }
      if (args[0] === 'read-screen') {
        const target = value(args, '--surface');
        const pane = allPanes().find(
          (entry) => entry.ref === target || entry.id === target,
        );
        events.push(`read ${target}`);
        const screen = pane == null ? null : screenOf(pane, false);
        return screen == null
          ? {
              kind: 'failed',
              reason: pane?.readError ?? 'surface not ready',
              timedOut: false,
            }
          : {kind: 'ok', stdout: screen};
      }
      if (args[0] === 'close-workspace') {
        events.push(`close-workspace ${value(args, '--workspace')}`);
        const target = value(args, '--workspace');
        for (const window of input.model.windows) {
          window.workspaces = window.workspaces.filter(
            (entry) => entry.id !== target,
          );
        }
        input.model.windows = input.model.windows.filter(
          (window) => window.workspaces.length > 0,
        );
        return {kind: 'ok', stdout: 'OK\n'};
      }
      if (args[0] === 'close-surface') {
        events.push(`close-surface ${args.slice(1).join(' ')}`);
        const surface = value(args, '--surface');
        for (const window of input.model.windows) {
          for (const entry of window.workspaces) {
            entry.panes = entry.panes.filter((pane) => pane.id !== surface);
          }
        }
        return {kind: 'ok', stdout: 'OK\n'};
      }
      events.push(`unexpected cmux ${args.join(' ')}`);
      return {kind: 'failed', reason: 'unknown to the fake', timedOut: false};
    };
    return Promise.resolve(respond());
  };

  const psText = (): string => {
    const lines = ['  PID  PPID TTY      ELAPSED COMMAND'];
    for (const proc of procs.values()) {
      if (terminated.has(proc.pid) && proc.onTerm !== 'ignore') continue;
      lines.push(`${proc.pid} 1 ${proc.tty} 01:00 ${proc.command}`);
    }
    return `${lines.join('\n')}\n`;
  };

  const commandOf = (pid: number): Promise<PidCommand> => {
    const proc = procs.get(pid);
    if (proc == null) return Promise.resolve({kind: 'gone'});
    if (terminated.has(pid) && proc.onTerm === 'exit') {
      return Promise.resolve({kind: 'gone'});
    }
    return Promise.resolve({command: proc.command, kind: 'running'});
  };

  const hookStore = input.hookStore ?? {};
  const previous = input.previous ?? NO_RESTORED_TTYS;
  const deps: Partial<CloseDeps> = {
    appendLog: (line) => {
      events.push(
        `log ${line.surfaceId ?? line.workspaceId} ${line.outcome.split(':')[0]}`,
      );
      mkdirSync(stateDir, {recursive: true});
      appendFileSync(logPath, `${JSON.stringify(line)}\n`);
      return null;
    },
    commandOf,
    exitTimeoutMs: 15_000,
    kill: (pid) => {
      events.push(`kill ${pid}`);
      terminated.add(pid);
      return null;
    },
    nowMs: () => clock,
    ps: () => Promise.resolve({kind: 'ok', stdout: psText()}),
    // home-base-v8z8d.2.2 D7: each live session's bead is the fixture bead
    // whose sid: names it. `realHandedOff` leaves the seam out, so the real
    // read runs against the index and exports a test writes (see below).
    ...(input.realHandedOff === true
      ? {}
      : {
          readHandedOff: (liveIds: readonly string[]) =>
            fakeHandedOff(input.handedOff ?? [], liveIds),
        }),
    readHookStore: () => ({ok: true, value: hookStore}),
    readLive: () =>
      Promise.resolve({
        kind: 'read' as const,
        ...joinLiveSessions({
          agents: [],
          procs: parseProcessList(psText()),
          screens: new Map(
            allPanes().map((pane) => {
              const text = screenOf(pane, true);
              return [
                pane.ref,
                text == null
                  ? {kind: 'unreadable' as const, reason: 'not ready'}
                  : {kind: 'read' as const, text},
              ];
            }),
          ),
          store: hookStore,
          surfaces: flattenTree(rawTree()),
          ttyProof: ttyProofOf(flattenTree(rawTree()), previous),
        }),
      }),
    readLiveSessionFile: () =>
      input.sessionFileUnreadable === true
        ? {ok: false, reason: 'no cmux session file at /fake/session.json'}
        : {
            ok: true,
            value: {
              windows: input.model.windows.map((window) => ({
                tabManager: {
                  workspaces: window.workspaces.map((entry) => ({
                    panels: entry.panes
                      .filter((pane) => pane.pinnedTab !== 'unlisted')
                      .map((pane) => ({
                        id: pane.id,
                        ...(pane.pinnedTab === null
                          ? {}
                          : {isPinned: pane.pinnedTab === true}),
                      })),
                    workspaceId: entry.id,
                  })),
                },
              })),
            },
          },
    readRestoredTtys: () => previous,
    resumeOf: (sessionId) => ({
      checkout: '/Users/x/Dev/repo-a',
      command: `cd '/Users/x/Dev/repo-a' && claude --resume ${sessionId}`,
      kind: 'found',
      repo: 'repo-a',
      warning: null,
    }),
    run,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    windowGoneTimeoutMs: 5000,
  };
  const options: CloseOptions = {
    dryRun: false,
    env,
    json: false,
    sessions: [],
    style: PLAIN_STYLE,
    tab: true,
    workspaces: [],
    ...input.options,
  };
  return {deps, events, logPath, model: input.model, options, stateDir};
}

const kills = (w: World): string[] =>
  w.events.filter((event) => event.startsWith('kill'));
const closeCalls = (w: World): string[] =>
  w.events.filter((event) => event.startsWith('close-'));
const writes = (w: World): string[] =>
  w.events.filter(
    (event) =>
      event.startsWith('log') ||
      event.startsWith('kill') ||
      event.startsWith('close-'),
  );

/**
 * The common case (2026-11-11 mayor run): workspace 1 holds the handed-off
 * session sid(1) in tab 1 and its successor sid(2) in tab 2, started by the
 * handoff (only the hook store names it).
 */
function handoffPair(
  successorScreens: (string | null)[] = [idleClaude(sid(2))],
): {hookStore: HookStore; model: Model; procs: Proc[]} {
  return {
    hookStore: hookStoreOf([
      [sid(1), 1001],
      [sid(2), 1002],
    ]),
    model: windowOf([
      {n: 1, tabs: [tab(1, [idleClaude(sid(1))]), tab(2, successorScreens)]},
    ]),
    procs: [claudeProc(1), successorProc(2)],
  };
}

describe('--tab: one tab closes, its sibling keeps running', () => {
  test('closing line, SIGTERM to the tab’s Claude only, close-surface with both ids, outcome line', async () => {
    const w = world({...handoffPair(), options: {sessions: [sid(1)]}});
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([
      `log ${surfId(1)} closing`,
      'kill 1001',
      `close-surface --surface ${surfId(1)} --workspace ${wsId(1)}`,
      `log ${surfId(1)} closed`,
    ]);
    // The workspace and the successor's tab stay open.
    expect(w.model.windows[0]?.workspaces[0]?.panes.map((p) => p.ref)).toEqual([
      'surface:2',
    ]);
    const [closing] = readLog(w.logPath);
    expect(closing?.outcome).toBe('closing');
    expect(closing?.surfaceId).toBe(surfId(1));
    expect(closing?.resumeCommand).toBe(
      `cd '/Users/x/Dev/repo-a' && claude --resume ${sid(1)}`,
    );
    expect(result.output).toContain(
      'only this tab; the workspace stays open with its other tab',
    );
    expect(result.output).toContain('Closed 1, kept 0');
  });

  test('a sibling that is working and has unsent text is never gated, signalled or stored', async () => {
    const pair = handoffPair([
      draftClaude(sid(2), 'half a thought'),
      workingClaude(sid(2)),
    ]);
    const w = world({...pair, options: {sessions: [sid(1)]}});
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(kills(w)).toEqual(['kill 1001']);
    expect(closeCalls(w)).toEqual([
      `close-surface --surface ${surfId(1)} --workspace ${wsId(1)}`,
    ]);
    expect(result.state?.kept).toEqual([]);
    expect(existsSync(join(w.stateDir, 'input-drafts'))).toBe(false);
  });

  test('the dry run plans the tab and writes, signals and closes nothing', async () => {
    const w = world({
      ...handoffPair(),
      options: {dryRun: true, sessions: [sid(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.planned.map((entry) => entry.tab?.surfaceId)).toEqual([
      surfId(1),
    ]);
    expect(result.output).toContain(`surface:1 (${surfId(1)}) in workspace:1`);
  });
});

describe('--tab: D2 keeps the tab', () => {
  test('the tab shows a different session than the one named (a /clear since)', async () => {
    // Tab 1's process was started for sid(1); its screen now shows sid(3),
    // and the hook store names that pid for sid(3) too, so every per-pane
    // check passes: only D2's "the tab shows the requested session" keeps it.
    const w = world({
      hookStore: hookStoreOf([
        [sid(3), 1001],
        [sid(2), 1002],
      ]),
      model: windowOf([
        {
          n: 1,
          tabs: [tab(1, [idleClaude(sid(3))]), tab(2, [idleClaude(sid(2))])],
        },
      ]),
      options: {sessions: [sid(1)]},
      procs: [claudeProc(1), successorProc(2)],
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.kept.map((entry) => entry.reasons)).toEqual([
      [`surface:1 shows session ${sid(3)}, not ${sid(1)}`],
    ]);
  });

  test('another tab of the workspace shows the same session: kept', async () => {
    const w = world({
      ...handoffPair([idleClaude(sid(1))]),
      options: {sessions: [sid(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.kept.map((entry) => entry.reasons)).toEqual([
      [
        `the other tab surface:2 shows session ${sid(1)} too, so which tab holds it cannot be told`,
      ],
    ]);
  });

  test('two tabs report one terminal: kept, nothing signalled or closed', async () => {
    // Tab 3, a dead surface, still reports tab 1's tty.
    const w = world({
      hookStore: hookStoreOf([
        [sid(1), 1001],
        [sid(2), 1002],
      ]),
      model: windowOf([
        {
          n: 1,
          tabs: [
            tab(1, [idleClaude(sid(1))]),
            tab(2, [idleClaude(sid(2))]),
            tab(3, [''], {tty: 'ttys01'}),
          ],
        },
      ]),
      options: {sessions: [sid(1)]},
      procs: [claudeProc(1), successorProc(2)],
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.planned).toEqual([]);
    const reasons = (result.state?.unresolved ?? []).map((e) => e.reason);
    expect(reasons).toEqual([
      '2 tabs report its terminal ttys01 (surface:1, surface:3), so which tab holds it cannot be told',
    ]);
    expect(result.output).toContain('Kept: its one tab could not be told (1)');
  });

  test('an empty surface id is refused before anything: close-surface is never called', async () => {
    const pair = handoffPair();
    const first = pair.model.windows[0]?.workspaces[0]?.panes[0];
    if (first == null) throw new Error('no tab');
    first.id = '';
    const w = world({...pair, options: {sessions: [sid(1)]}});
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect((result.state?.unresolved ?? []).map((e) => e.reason)).toEqual([
      `its tab's surface id "" is not a uuid, so close-surface could act on another tab`,
    ]);
  });

  test('D3: close-surface is built only with two uuids', () => {
    expect(closeSurfaceArgs(surfId(1), wsId(1))).toEqual({
      args: ['close-surface', '--surface', surfId(1), '--workspace', wsId(1)],
      kind: 'ok',
    });
    for (const [surface, workspace] of [
      [null, wsId(1)],
      ['', wsId(1)],
      [undefined, wsId(1)],
      ['surface:1', wsId(1)],
      [surfId(1), null],
      [surfId(1), ''],
    ] as const) {
      expect(closeSurfaceArgs(surface, workspace).kind).toBe('refused');
    }
  });

  test('the command’s own tab is kept, and the run goes on', async () => {
    const w = world({
      ...handoffPair(),
      env: {CMUX_SURFACE_ID: surfId(1)},
      options: {sessions: [sid(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect((result.state?.unresolved ?? [])[0]?.reason).toContain(
      "this command's own tab",
    );
  });

  test('in its own workspace, the command closes a sibling tab as usual (home-base-hg6lz.4 R1)', async () => {
    // The handoff case: this command runs in the successor's tab 2 and closes
    // the predecessor's tab 1 of the same workspace.
    const w = world({
      ...handoffPair(),
      env: {CMUX_SURFACE_ID: surfId(2), CMUX_WORKSPACE_ID: wsId(1)},
      options: {sessions: [sid(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(closeCalls(w)).toEqual([
      `close-surface --surface ${surfId(1)} --workspace ${wsId(1)}`,
    ]);
  });
});

describe('--tab: D4, the only tab in its workspace', () => {
  test('closes the whole workspace with close-workspace, and says so', async () => {
    const w = world({
      hookStore: hookStoreOf([[sid(1), 1001]]),
      model: windowOf([
        {n: 1, tabs: [tab(1, [idleClaude(sid(1))])]},
        {n: 5, tabs: [tab(5, ['% '])]},
      ]),
      options: {sessions: [sid(1)]},
      procs: [claudeProc(1)],
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([
      `log ${surfId(1)} closing`,
      'kill 1001',
      `close-workspace ${wsId(1)}`,
      `log ${surfId(1)} closed`,
    ]);
    expect(result.output).toContain(
      'the only tab in its workspace, so the whole workspace closes with it (D4)',
    );
  });

  test('home-base-kwand.13: the only tab of a PINNED workspace is kept ("pinned"), and its Claude is never signalled', async () => {
    const model = windowOf([
      {n: 1, tabs: [tab(1, [idleClaude(sid(1))])]},
      {n: 5, tabs: [tab(5, ['% '])]},
    ]);
    const pinned = model.windows[0]?.workspaces[0];
    if (pinned == null) throw new Error('no workspace 1');
    pinned.pinned = true;
    const w = world({
      hookStore: hookStoreOf([[sid(1), 1001]]),
      model,
      options: {sessions: [sid(1)]},
      procs: [claudeProc(1)],
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.kept[0]?.reasons[0]).toStartWith('pinned: ');
  });

  test('an only tab in the command’s own workspace is kept, even when CMUX_SURFACE_ID names another tab (home-base-hg6lz.4 R1)', async () => {
    // A stale or wrong CMUX_SURFACE_ID passes resolveTab's own-tab check, so
    // only the own-workspace check stands between D4 and close-workspace of
    // the terminal this runs in. Lower case: the comparison ignores case.
    const w = world({
      env: {
        CMUX_SURFACE_ID: surfId(9),
        CMUX_WORKSPACE_ID: wsId(1).toLowerCase(),
      },
      hookStore: hookStoreOf([[sid(1), 1001]]),
      model: windowOf([
        {n: 1, tabs: [tab(1, [idleClaude(sid(1))])]},
        {n: 5, tabs: [tab(5, ['% '])]},
      ]),
      options: {sessions: [sid(1)]},
      procs: [claudeProc(1)],
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.planned).toEqual([]);
    expect(result.state?.kept.map((entry) => entry.sessionId)).toEqual([
      sid(1),
    ]);
    expect(result.state?.kept[0]?.reasons).toEqual([
      `it is the only tab of this command's own workspace (CMUX_WORKSPACE_ID ${wsId(1)}): closing it would close the terminal this runs in`,
    ]);
  });
});

describe('--handed-off (D5)', () => {
  const beads = [
    {
      id: 'r-old',
      labels: ['session', 'handed-off', 'continued-by:r-new', `sid:${sid(1)}`],
      title: 'the old session',
    },
    {
      id: 'r-orphan',
      labels: ['session', 'handed-off', `sid:${sid(2)}`],
      title: 'handed off, never picked up',
    },
    {
      id: 'r-gone',
      labels: ['session', 'handed-off', 'continued-by:r-x', `sid:${sid(9)}`],
      title: 'its Claude has exited',
    },
  ];

  test('selects only live sessions whose bead has handed-off AND continued-by:', () => {
    const live = new Set([sid(1), sid(2)]);
    const picked = selectHandedOff(beads, (id) => live.has(id));
    expect(picked.selected).toEqual([
      {
        beadId: 'r-old',
        sessionId: sid(1),
        successor: 'r-new',
        title: 'the old session',
      },
    ]);
    expect(picked.skipped).toEqual([
      {
        beadId: 'r-orphan',
        reason: 'no successor picked it up (no continued-by: label)',
        title: 'handed off, never picked up',
      },
      {
        beadId: 'r-gone',
        reason: 'no live Claude process holds its session',
        title: 'its Claude has exited',
      },
    ]);
  });

  test('--handed-off --tab --dry-run prints the selection and plans only the selected tab', async () => {
    // sid(2) is the orphan here: live, handed off, no continued-by:.
    const w = world({
      ...handoffPair(),
      handedOff: beads,
      options: {dryRun: true, handedOff: true},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.selection?.selected.map((p) => p.beadId)).toEqual([
      'r-old',
    ]);
    expect(result.state?.planned.map((entry) => entry.sessionId)).toEqual([
      sid(1),
    ]);
    expect(result.output).toContain('Selected by --handed-off (1)');
    expect(result.output).toContain(`--session ${sid(1)}`);
    expect(result.output).toContain('r-old');
    expect(result.output).toContain('the old session');
    expect(result.output).toContain('r-new');
    // home-base-v8z8d.2.2 D5: the one-line "Not selected: <counts>" became a
    // section with one block per live session not selected.
    expect(result.output).toContain(
      'Not selected by --handed-off (1 live session)',
    );
    expect(result.state?.selection?.notSelected).toEqual([
      {
        beadId: 'r-orphan',
        kind: 'skipped',
        reason: 'no successor picked it up (no continued-by: label)',
        repo: 'repo-a',
        sessionId: sid(2),
        surfaceId: surfId(2),
        title: 'handed off, never picked up',
        workspaceId: wsId(1),
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// home-base-v8z8d.2.2: the real read, through the sessions index and the
// exports, in every repo. Each fixture repo is `<root>/<repo>/.beads` with an
// empty beads.db (so the export read is that directory's own issues.jsonl, and
// no git or br runs) and the export the test gives.
// ---------------------------------------------------------------------------

interface FixtureBead {
  id: string;
  labels: string[];
  title: string;
  updatedAt?: string;
}

/** `bad`: issues.jsonl is a directory, so the export cannot be read. */
function fixtureRepo(
  w: World,
  repo: string,
  beads: FixtureBead[] | 'bad',
): string {
  const dir = join(dirname(w.stateDir), 'repos', repo, '.beads');
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'beads.db'), '');
  if (beads === 'bad') {
    mkdirSync(join(dir, 'issues.jsonl'));
    return dir;
  }
  writeFileSync(
    join(dir, 'issues.jsonl'),
    beads
      .map((bead) =>
        JSON.stringify({
          created_at: '2026-11-01T00:00:00Z',
          id: bead.id,
          issue_type: 'task',
          labels: bead.labels,
          priority: 2,
          status: 'open',
          title: bead.title,
          updated_at: bead.updatedAt ?? '2026-11-01T00:00:00Z',
        }),
      )
      .map((line) => `${line}\n`)
      .join(''),
  );
  return dir;
}

function sighting(
  sessionId: string,
  beadId: string,
  beadsDir: string,
  event: 'adopted-in' | 'created' = 'created',
): string {
  const checkout = dirname(beadsDir);
  return serializeSighting({
    at: '2026-11-20T10:00:00.000Z',
    beadId,
    beadsDir,
    branch: 'main',
    checkoutPath: checkout,
    event,
    repo: basename(checkout),
    sessionId,
  });
}

/** Write `<stateDir>/sessions.jsonl`; `bad` makes it a directory (unreadable). */
function writeIndex(w: World, lines: string[] | 'bad'): void {
  mkdirSync(w.stateDir, {recursive: true});
  const path = join(w.stateDir, 'sessions.jsonl');
  if (lines === 'bad') mkdirSync(path);
  else writeFileSync(path, lines.join(''));
}

/** The labels of a session bead a successor picked up. */
function handedOffLabels(session: string): string[] {
  return ['session', 'handed-off', 'continued-by:b-next', `sid:${session}`];
}

/** n live sessions, tabs 1..n of workspace 1, each its own claude process. */
function liveSessions(n: number): {
  hookStore: HookStore;
  model: Model;
  procs: Proc[];
} {
  const numbers = Array.from({length: n}, (_, index) => index + 1);
  return {
    hookStore: hookStoreOf(numbers.map((k) => [sid(k), 1000 + k])),
    model: windowOf([
      {n: 1, tabs: numbers.map((k) => tab(k, [idleClaude(sid(k))]))},
    ]),
    procs: numbers.map((k) => claudeProc(k)),
  };
}

function handedOffWorld(
  live: {hookStore: HookStore; model: Model; procs: Proc[]},
  more: Partial<CloseOptions> = {},
): World {
  return world({
    ...live,
    options: {dryRun: true, handedOff: true, ...more},
    realHandedOff: true,
  });
}

const selectedIds = (result: {
  state: {selection?: {selected: {sessionId: string}[]}} | null;
}): string[] =>
  result.state?.selection?.selected.map((pick) => pick.sessionId) ?? [];

describe('--handed-off reads every repo through the sessions index (home-base-v8z8d.2.2)', () => {
  test('AC 2: a live session whose session bead is in ANOTHER repo is selected, and the output names its repo', async () => {
    const w = handedOffWorld(liveSessions(2));
    const home = fixtureRepo(w, 'home-base', [
      {id: 'h-1', labels: ['session', `sid:${sid(1)}`], title: 'home work'},
    ]);
    const other = fixtureRepo(w, 'screenshot-app', [
      {id: 's-2', labels: handedOffLabels(sid(2)), title: 'the old shot'},
    ]);
    writeIndex(w, [
      sighting(sid(1), 'h-1', home),
      sighting(sid(2), 's-2', other),
    ]);
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.selection?.selected).toEqual([
      {
        beadId: 's-2',
        repo: 'screenshot-app',
        sessionId: sid(2),
        successor: 'b-next',
        title: 'the old shot',
      },
    ]);
    expect(result.state?.planned.map((entry) => entry.sessionId)).toEqual([
      sid(2),
    ]);
    const section =
      result.output.split('Not selected by --handed-off')[0] ?? '';
    expect(section).toContain('Selected by --handed-off (1)');
    expect(section).toMatch(/Repo:\s+screenshot-app/u);
  });

  test('AC 3 and AC 7: every live session is selected or not selected, exactly once, in the text and the JSON', async () => {
    const live = liveSessions(9);
    // A claude process no source can name a session for, on no tab.
    live.procs.push({
      command: `${CLAUDE} --permission-mode auto`,
      onTerm: 'exit',
      pid: 1099,
      tty: 'ttys099',
    });
    const build = (json: boolean): World => {
      const w = handedOffWorld(live, {json});
      const other = fixtureRepo(w, 'nature-sounds', [
        {id: 'n-1', labels: handedOffLabels(sid(1)), title: 'picked up'},
        // sid(5)'s bead n-5 is missing from its export.
        {id: 'n-7', labels: ['session', `sid:${sid(7)}`], title: 'still mine'},
        {
          id: 'n-8',
          labels: ['session', 'handed-off', `sid:${sid(8)}`],
          title: 'never picked up',
        },
        {
          id: 'n-9',
          labels: [...handedOffLabels(sid(9)), `sid:${sid(3)}`],
          title: 'two sessions',
        },
        {id: 'n-6', labels: handedOffLabels(sid(6)), title: 'half read'},
      ]);
      const bad = fixtureRepo(w, 'broken', 'bad');
      writeIndex(w, [
        sighting(sid(1), 'n-1', other),
        // sid(2): no line at all.
        `{"sessionId":"${sid(3)}","event":"created"\n`,
        sighting(sid(4), 'b-4', bad),
        sighting(sid(5), 'n-5', other),
        sighting(sid(6), 'n-6', other),
        sighting(sid(6), 'b-6', bad, 'adopted-in'),
        sighting(sid(7), 'n-7', other),
        sighting(sid(8), 'n-8', other),
        sighting(sid(9), 'n-9', other),
      ]);
      return w;
    };

    const text = build(false);
    const result = await closeWorkspaces(text.options, text.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(text)).toEqual([]);
    const selection = result.state?.selection;
    if (selection == null) throw new Error('no selection');
    const selected = selection.selected.map((pick) => pick.sessionId);
    const notSelected = selection.notSelected.map((entry) => entry.sessionId);
    expect(selected).toEqual([sid(1)]);
    expect(selected.length + notSelected.length).toBe(9);
    expect(new Set([...selected, ...notSelected]).size).toBe(9);
    expect(notSelected.filter((id) => selected.includes(id))).toEqual([]);
    // D5 order: unread, then skipped, then not handed off.
    expect(
      selection.notSelected.map((entry) => [entry.sessionId, entry.kind]),
    ).toEqual([
      [sid(2), 'unread'],
      [sid(3), 'unread'],
      [sid(4), 'unread'],
      [sid(5), 'unread'],
      [sid(6), 'unread'],
      [sid(8), 'skipped'],
      [sid(9), 'skipped'],
      [sid(7), 'not-handed-off'],
    ]);
    expect(selection.unplaced.map((entry) => entry.pid)).toEqual([1099]);

    // The text: the Repo field, one block per live session not selected with
    // Title, Bead, Repo, Tab and Why, and the unplaced process.
    expect(result.output).toContain('Selected by --handed-off (1)');
    expect(result.output).toMatch(/Repo:\s+nature-sounds\n\s+Bead:\s+n-1/u);
    expect(result.output).toContain(
      'Not selected by --handed-off (8 live sessions)',
    );
    const notSection =
      result.output.split(
        'Not selected by --handed-off (8 live sessions)',
      )[1] ?? '';
    for (const id of notSelected) {
      expect(notSection).toContain(`--session ${id}`);
    }
    expect(notSection).toMatch(
      new RegExp(
        `--session ${sid(7)}\\n\\s+Title:\\s+still mine\\n\\s+Bead:\\s+n-7\\n\\s+Repo:\\s+nature-sounds\\n\\s+Tab:\\s+tab ${surfId(7)} in workspace ${wsId(1)}\\n\\s+Why:\\s+its session bead has no handed-off label`,
        'u',
      ),
    );
    expect(result.output).toContain(
      'Not selected by --handed-off: Claude processes whose session could not be told (1)',
    );
    expect(result.output).toMatch(
      /pid 1099\n\s+Tab:\s+not placed in any cmux tab\n\s+Why:\s+kept: its session could not be told/u,
    );

    // The JSON carries the same.
    const json = build(true);
    const jsonResult = await closeWorkspaces(json.options, json.deps);
    const parsed = JSON.parse(jsonResult.output) as {
      close: {
        selection: {
          notSelected: {kind: string; sessionId: string}[];
          selected: {repo: string; sessionId: string}[];
          unplaced: {pid: number}[];
        };
      };
    };
    expect(
      parsed.close.selection.selected.map((pick) => [
        pick.sessionId,
        pick.repo,
      ]),
    ).toEqual([[sid(1), 'nature-sounds']]);
    // Each world has its own temporary directory, so compare all but paths.
    expect(
      parsed.close.selection.notSelected.map((entry) => [
        entry.sessionId,
        entry.kind,
      ]),
    ).toEqual(
      selection.notSelected.map((entry) => [entry.sessionId, entry.kind]),
    );
    expect(parsed.close.selection.unplaced.map((entry) => entry.pid)).toEqual([
      1099,
    ]);
  });
});

describe('--handed-off keeps a session whose bead it cannot trust, and each keep has a control (home-base-v8z8d.2.2 AC 4)', () => {
  // One live handed-off session sid(1) (tab 1) and its successor sid(2)
  // (tab 2). `cause: false` is the negative control: the same fixture with the
  // cause removed must SELECT sid(1).
  const cases: {
    build: (w: World, cause: boolean) => void;
    name: string;
    reason: string;
  }[] = [
    {
      build: (w, cause) => {
        const dir = fixtureRepo(w, 'repo-b', [
          {id: 'b-1', labels: handedOffLabels(sid(1)), title: 'old'},
        ]);
        writeIndex(w, [
          sighting(sid(2), 'b-2', dir),
          ...(cause ? [] : [sighting(sid(1), 'b-1', dir)]),
        ]);
      },
      name: 'no index entry',
      reason: 'no session bead is recorded for it in the sessions index',
    },
    {
      build: (w, cause) => {
        const dir = fixtureRepo(w, 'repo-b', [
          {id: 'b-1', labels: handedOffLabels(sid(1)), title: 'old'},
        ]);
        writeIndex(w, [
          sighting(sid(1), 'b-1', dir),
          ...(cause ? [`{"sessionId":"${sid(1)}","event":\n`] : []),
        ]);
      },
      name: 'a corrupt index line naming it',
      reason: 'the sessions index has a corrupt line for this session',
    },
    {
      build: (w, cause) => {
        const dir = fixtureRepo(
          w,
          'repo-b',
          cause
            ? 'bad'
            : [{id: 'b-1', labels: handedOffLabels(sid(1)), title: 'old'}],
        );
        writeIndex(w, [sighting(sid(1), 'b-1', dir)]);
      },
      name: 'an export that cannot be read',
      reason:
        'not every beads export its sessions index sightings name could be read',
    },
    {
      build: (w, cause) => {
        const dir = fixtureRepo(w, 'repo-b', [
          {id: 'b-other', labels: ['session'], title: 'someone else'},
          ...(cause
            ? []
            : [{id: 'b-1', labels: handedOffLabels(sid(1)), title: 'old'}]),
        ]);
        writeIndex(w, [sighting(sid(1), 'b-1', dir)]);
      },
      name: 'the session bead missing from its export',
      reason: 'its export may be behind its database',
    },
    {
      build: (w, cause) => {
        const dir = fixtureRepo(w, 'repo-b', [
          {id: 'b-1', labels: handedOffLabels(sid(1)), title: 'old'},
        ]);
        const second = fixtureRepo(
          w,
          'repo-c',
          cause ? 'bad' : [{id: 'c-1', labels: ['request'], title: 'x'}],
        );
        writeIndex(w, [
          sighting(sid(1), 'b-1', dir),
          sighting(sid(1), 'c-1', second, 'adopted-in'),
        ]);
      },
      name: 'an unreadable second directory among its sightings, the bead found in the first',
      reason:
        'not every beads export its sessions index sightings name could be read',
    },
    {
      build: (w, cause) => {
        const labels = handedOffLabels(sid(1)).filter(
          (label) => !cause || label !== 'handed-off',
        );
        const dir = fixtureRepo(w, 'repo-b', [
          {id: 'b-1', labels, title: 'old'},
        ]);
        writeIndex(w, [sighting(sid(1), 'b-1', dir)]);
      },
      name: 'a bead with no handed-off label',
      reason: 'its session bead has no handed-off label',
    },
    {
      build: (w, cause) => {
        const labels = handedOffLabels(sid(1)).filter(
          (label) => !cause || !label.startsWith('continued-by:'),
        );
        const dir = fixtureRepo(w, 'repo-b', [
          {id: 'b-1', labels, title: 'old'},
        ]);
        writeIndex(w, [sighting(sid(1), 'b-1', dir)]);
      },
      name: 'handed-off with no continued-by:',
      reason: 'no successor picked it up (no continued-by: label)',
    },
    {
      build: (w, cause) => {
        const labels = [
          ...handedOffLabels(sid(1)),
          ...(cause ? [`sid:${sid(5)}`] : []),
        ];
        const dir = fixtureRepo(w, 'repo-b', [
          {id: 'b-1', labels, title: 'old'},
        ]);
        writeIndex(w, [sighting(sid(1), 'b-1', dir)]);
      },
      name: 'two sid: labels',
      reason: 'it names 2 sessions (sid: labels), not one',
    },
    {
      // Not in the design (a deviation, recorded on the bead): the bead the
      // index names for sid(1) names sid(2) in its one sid: label. It must
      // select neither session.
      build: (w, cause) => {
        const dir = fixtureRepo(w, 'repo-b', [
          {
            id: 'b-1',
            labels: handedOffLabels(cause ? sid(2) : sid(1)),
            title: 'old',
          },
          {id: 'b-2', labels: ['session', `sid:${sid(2)}`], title: 'new'},
        ]);
        writeIndex(w, [
          sighting(sid(1), 'b-1', dir),
          sighting(sid(2), 'b-2', dir),
        ]);
      },
      name: 'a bead whose one sid: label names another live session',
      reason: `its session bead b-1 names session ${sid(2)} in its sid: label`,
    },
  ];

  for (const entry of cases) {
    test(`kept: ${entry.name}; the control selects it`, async () => {
      const kept = handedOffWorld(handoffPair());
      entry.build(kept, true);
      const result = await closeWorkspaces(kept.options, kept.deps);
      expect(result.exitCode).toBe(0);
      expect(selectedIds(result)).toEqual([]);
      expect(result.state?.planned ?? []).toEqual([]);
      const mine = result.state?.selection?.notSelected.find(
        (found) => found.sessionId === sid(1),
      );
      expect(mine?.reason).toContain(entry.reason);
      const block =
        result.output.split(`--session ${sid(1)}\n`)[1]?.split('\n\n')[0] ?? '';
      expect(block.replace(/\s+/gu, ' ')).toContain(entry.reason);

      const asJson = handedOffWorld(handoffPair(), {json: true});
      entry.build(asJson, true);
      const parsed = JSON.parse(
        (await closeWorkspaces(asJson.options, asJson.deps)).output,
      ) as {
        close: {
          selection: {notSelected: {reason: string; sessionId: string}[]};
        };
      };
      expect(
        parsed.close.selection.notSelected.find(
          (found) => found.sessionId === sid(1),
        )?.reason,
      ).toContain(entry.reason);

      const control = handedOffWorld(handoffPair());
      entry.build(control, false);
      const selected = await closeWorkspaces(control.options, control.deps);
      expect(selectedIds(selected)).toEqual([sid(1)]);
      expect(selected.state?.planned.map((found) => found.sessionId)).toEqual([
        sid(1),
      ]);
    });
  }
});

describe('handedOffSelection: a pick counts only for the session whose bead made it (home-base-v8z8d.2.2 D4)', () => {
  const placed = (n: number): [string, LiveSession] => [
    sid(n),
    {pid: 1000 + n, source: 'ps', surfaceId: surfId(n), workspaceId: wsId(1)},
  ];
  const live = {
    bySessionId: new Map([placed(1), placed(2)]),
    kind: 'read' as const,
    namedProcesses: [],
    unplaced: [],
    workspacesBySessionId: new Map<string, string[]>(),
  };
  const candidate = (n: number, labels: string[]): HandedOffCandidate => ({
    beadsDir: '/fake/.beads',
    id: `b-${n}`,
    labels,
    repo: 'repo-a',
    sessionId: sid(n),
    title: `bead ${n}`,
  });

  test("a bead read for sid(1) whose sid: names sid(2) selects neither; sid(2)'s own bead decides for it", () => {
    const result = handedOffSelection(
      {
        candidates: [
          candidate(1, handedOffLabels(sid(2))),
          candidate(2, ['session', `sid:${sid(2)}`]),
        ],
        kind: 'read',
        unread: [],
      },
      live,
    );
    expect(result.selected).toEqual([]);
    expect(
      result.notSelected.map((entry) => [entry.sessionId, entry.kind]),
    ).toEqual([
      [sid(1), 'skipped'],
      [sid(2), 'not-handed-off'],
    ]);
  });

  test('the control: each bead names its own session, and sid(1) is selected', () => {
    const result = handedOffSelection(
      {
        candidates: [
          candidate(1, handedOffLabels(sid(1))),
          candidate(2, ['session', `sid:${sid(2)}`]),
        ],
        kind: 'read',
        unread: [],
      },
      live,
    );
    expect(result.selected.map((pick) => pick.sessionId)).toEqual([sid(1)]);
  });
});

describe('--handed-off: copies, and the sessions index itself (home-base-v8z8d.2.2 AC 5, AC 6)', () => {
  test('AC 5: a handed-off copy of the bead in a directory none of its sightings names never selects it; the control names that directory', async () => {
    const build = (named: boolean): World => {
      const w = handedOffWorld(handoffPair());
      const own = fixtureRepo(w, 'repo-b', [
        {id: 'b-1', labels: ['session', `sid:${sid(1)}`], title: 'old'},
        {id: 'b-2', labels: ['session', `sid:${sid(2)}`], title: 'new'},
      ]);
      // A stale worktree copy: newer, and handed off.
      const copy = fixtureRepo(w, 'repo-b-worktree', [
        {
          id: 'b-1',
          labels: handedOffLabels(sid(1)),
          title: 'old',
          updatedAt: '2026-11-27T00:00:00Z',
        },
      ]);
      writeIndex(w, [
        sighting(sid(1), 'b-1', own),
        // The copy's directory is in the index, for ANOTHER session only.
        sighting(sid(2), 'b-2', copy, 'adopted-in'),
        sighting(sid(2), 'b-2', own),
        ...(named ? [sighting(sid(1), 'b-1', copy, 'adopted-in')] : []),
      ]);
      return w;
    };
    const unnamed = build(false);
    const result = await closeWorkspaces(unnamed.options, unnamed.deps);
    expect(selectedIds(result)).toEqual([]);
    expect(result.state?.planned ?? []).toEqual([]);
    expect(
      result.state?.selection?.notSelected.find(
        (entry) => entry.sessionId === sid(1),
      )?.kind,
    ).toBe('not-handed-off');

    const named = build(true);
    expect(
      selectedIds(await closeWorkspaces(named.options, named.deps)),
    ).toEqual([sid(1)]);
  });

  test('AC 6: an unreadable sessions index refuses the run with exit 2 and closes nothing; the control runs', async () => {
    const w = handedOffWorld(handoffPair(), {dryRun: false});
    writeIndex(w, 'bad');
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(2);
    expect(result.state).toBeNull();
    expect(result.output).toContain('refused, nothing was closed');
    expect(result.output).toContain(
      '--handed-off could not read the session beads of the live sessions: the sessions index',
    );
    expect(writes(w)).toEqual([]);

    const control = handedOffWorld(handoffPair(), {dryRun: false});
    writeIndex(control, []);
    const ran = await closeWorkspaces(control.options, control.deps);
    expect(ran.exitCode).toBe(0);
  });

  test('AC 6: a missing sessions index selects nothing and keeps every live session with the reason, and closes nothing; the control selects', async () => {
    const w = handedOffWorld(handoffPair(), {dryRun: false});
    // Exports exist, the index does not.
    fixtureRepo(w, 'repo-b', [
      {id: 'b-1', labels: handedOffLabels(sid(1)), title: 'old'},
    ]);
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(selectedIds(result)).toEqual([]);
    expect(result.state?.planned ?? []).toEqual([]);
    expect(
      result.state?.selection?.notSelected.map((entry) => [
        entry.sessionId,
        entry.kind,
      ]),
    ).toEqual([
      [sid(1), 'unread'],
      [sid(2), 'unread'],
    ]);
    for (const entry of result.state?.selection?.notSelected ?? []) {
      expect(entry.reason).toContain('sessions.jsonl does not exist');
    }

    const control = handedOffWorld(handoffPair());
    const dir = fixtureRepo(control, 'repo-b', [
      {id: 'b-1', labels: handedOffLabels(sid(1)), title: 'old'},
    ]);
    writeIndex(control, [sighting(sid(1), 'b-1', dir)]);
    expect(
      selectedIds(await closeWorkspaces(control.options, control.deps)),
    ).toEqual([sid(1)]);
  });
});

describe('--tab refusals', () => {
  test('--tab with a workspace is refused, nothing touched', async () => {
    const w = world({
      ...handoffPair(),
      options: {sessions: [sid(1)], workspaces: [wsId(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(2);
    expect(result.output).toContain('--tab closes the one tab');
    expect(w.events).toEqual([]);
  });

  test('--tab inside a cmux workspace without CMUX_SURFACE_ID is refused, and no cmux command runs (home-base-hg6lz.4 R1)', async () => {
    // The bead's scenario: run in the target's own pane, the workspace's only
    // tab, where D4 would otherwise close-workspace the caller's workspace.
    const surfaceEnvs: Record<string, string>[] = [{}, {CMUX_SURFACE_ID: ''}];
    for (const surfaceEnv of surfaceEnvs) {
      const w = world({
        env: {CMUX_WORKSPACE_ID: wsId(1), ...surfaceEnv},
        hookStore: hookStoreOf([[sid(1), 1001]]),
        model: windowOf([{n: 1, tabs: [tab(1, [idleClaude(sid(1))])]}]),
        options: {sessions: [sid(1)]},
        procs: [claudeProc(1)],
      });
      const calls: string[] = [];
      const run = w.deps.run;
      const result = await closeWorkspaces(w.options, {
        ...w.deps,
        run: async (args) => {
          calls.push(args.join(' '));
          if (run == null) throw new Error('the fake has no cmux runner');
          return await run(args);
        },
      });
      expect(result.exitCode).toBe(2);
      expect(result.output).toContain('CMUX_SURFACE_ID is not set');
      expect(calls).toEqual([]);
      expect(w.events).toEqual([]);
    }
  });
});

function flagValue(args: readonly string[], flag: string): string {
  return args[args.indexOf(flag) + 1] ?? '';
}

/** cmux answers OK to `command` (close-surface or close-workspace) and closes nothing. */
function closeAnswersOkAndKeeps(
  w: World,
  command: 'close-surface' | 'close-workspace',
  only: string | null = null,
): void {
  const run = w.deps.run;
  if (run == null) throw new Error('the fake has no cmux runner');
  w.deps.run = async (args) => {
    if (args[0] !== command || (only != null && !args.includes(only))) {
      return await run(args);
    }
    w.events.push(
      command === 'close-surface'
        ? `close-surface ${args.slice(1).join(' ')}`
        : `close-workspace ${flagValue(args, '--workspace')}`,
    );
    return {kind: 'ok', stdout: 'OK\n'};
  };
}

const TREE_TIMED_OUT: CmuxCall = {
  kind: 'failed',
  reason: 'Error: Command timed out',
  timedOut: true,
};

/**
 * Every read of the cmux tree fails once `closes` close-surface calls have
 * run, after the first `okReads` reads that follow them.
 */
function treeUnreadableAfterCloses(
  w: World,
  closes: number,
  okReads = 0,
): void {
  const run = w.deps.run;
  if (run == null) throw new Error('the fake has no cmux runner');
  let closed = 0;
  let readsAfter = 0;
  w.deps.run = async (args) => {
    if (args[0] === 'close-surface') closed += 1;
    if (closed >= closes && args.includes('tree')) {
      readsAfter += 1;
      if (readsAfter > okReads) return TREE_TIMED_OUT;
    }
    return await run(args);
  };
}

describe('home-base-kwand.30: --tab counts a tab closed only once the cmux tree no longer lists it', () => {
  test('close-surface answers OK but cmux still lists the tab 5 s later: Failed at step verify, never Closed; exit 1', async () => {
    const w = world({...handoffPair(), options: {sessions: [sid(1)]}});
    closeAnswersOkAndKeeps(w, 'close-surface');
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(1);
    expect(result.state?.closed).toEqual([]);
    const failed = result.state?.failed ?? [];
    expect(failed.map((entry) => entry.tab?.surfaceId)).toEqual([surfId(1)]);
    expect(failed[0]?.step).toBe('verify');
    expect(failed[0]?.claudeStopped).toBe(true);
    expect(failed[0]?.cmuxRefusal).toBeNull();
    expect(failed[0]?.reason).toBe(
      `close-surface answered OK, but tab surface:1 (${surfId(1)}) is still open 5 s later`,
    );
    expect(failed[0]).not.toHaveProperty('closedAt');
    expect(failed[0]).not.toHaveProperty('windowNote');
    expect(result.state?.failures).toEqual([]);
    expect(result.output).toContain('Failed (1)');
    expect(result.output).toContain(
      'it may still be open with no Claude in it',
    );
    expect(result.output).toContain(
      'Closed 0, kept 0, not found 0, failed 1. 1 of the failed had their Claude stopped, and cmux has not shown them gone, so they may still be open',
    );
  });

  test('D4: close-workspace answers OK for an only tab but cmux still lists it: Failed at step verify, and the reason names close-workspace', async () => {
    const w = world({
      hookStore: hookStoreOf([[sid(1), 1001]]),
      model: windowOf([
        {n: 1, tabs: [tab(1, [idleClaude(sid(1))])]},
        {n: 5, tabs: [tab(5, ['% '])]},
      ]),
      options: {sessions: [sid(1)]},
      procs: [claudeProc(1)],
    });
    closeAnswersOkAndKeeps(w, 'close-workspace');
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(1);
    expect(closeCalls(w)).toEqual([`close-workspace ${wsId(1)}`]);
    expect(result.state?.closed).toEqual([]);
    expect(result.state?.failed.map((entry) => entry.reason)).toEqual([
      `close-workspace answered OK, but tab surface:1 (${surfId(1)}) is still open 5 s later`,
    ]);
    expect(result.state?.failed[0]?.step).toBe('verify');
  });

  test('R1: the closes log gets one more line for that tab, failed: verify, after its closed line', async () => {
    const w = world({...handoffPair(), options: {sessions: [sid(1)]}});
    closeAnswersOkAndKeeps(w, 'close-surface');
    await closeWorkspaces(w.options, w.deps);
    expect(writes(w)).toEqual([
      `log ${surfId(1)} closing`,
      'kill 1001',
      `close-surface --surface ${surfId(1)} --workspace ${wsId(1)}`,
      `log ${surfId(1)} closed`,
      `log ${surfId(1)} failed`,
    ]);
    const lines = readLog(w.logPath);
    expect(lines.map((line) => line.outcome)).toEqual([
      'closing',
      'closed',
      `failed: verify: close-surface answered OK, but tab surface:1 (${surfId(1)}) is still open 5 s later`,
    ]);
    // The same run, tab and resume command as the line it corrects.
    const last = lines.at(-1);
    expect(last?.runAt).toBe(lines[1]?.runAt ?? '');
    expect(last?.surfaceId).toBe(surfId(1));
    expect(last?.resumeCommand).toBe(
      `cd '/Users/x/Dev/repo-a' && claude --resume ${sid(1)}`,
    );
  });

  test('R1: when that line cannot be written, the run says the log still reads closed', async () => {
    const w = world({...handoffPair(), options: {sessions: [sid(1)]}});
    closeAnswersOkAndKeeps(w, 'close-surface');
    const append = w.deps.appendLog;
    if (append == null) throw new Error('no appendLog');
    w.deps.appendLog = (line) =>
      line.outcome.startsWith('failed: verify')
        ? 'EACCES: permission denied'
        : append(line);
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(1);
    expect(result.state?.failed.map((entry) => entry.step)).toEqual(['verify']);
    expect(result.state?.failures).toHaveLength(1);
    expect(result.state?.failures[0]).toEndWith(
      `could not be corrected for tab surface:1 (${surfId(1)}): its last line there still says closed (EACCES: permission denied)`,
    );
  });

  test('R2: the tree cannot be read after the close: Failed at step verify, the reason names the unreadable tree, never Closed; exit 1', async () => {
    const w = world({...handoffPair(), options: {sessions: [sid(1)]}});
    treeUnreadableAfterCloses(w, 1);
    const result = await closeWorkspaces(w.options, w.deps);
    // cmux did close it; nothing could confirm that.
    expect(w.model.windows[0]?.workspaces[0]?.panes.map((p) => p.ref)).toEqual([
      'surface:2',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.state?.closed).toEqual([]);
    const failed = result.state?.failed ?? [];
    expect(failed.map((entry) => entry.tab?.surfaceId)).toEqual([surfId(1)]);
    expect(failed[0]?.step).toBe('verify');
    expect(failed[0]?.claudeStopped).toBe(true);
    expect(failed[0]?.reason).toBe(
      `close-surface answered OK, but whether tab surface:1 (${surfId(1)}) is gone could not be checked within 5 s: the cmux tree could not be read (Error: Command timed out)`,
    );
    // No separate failures line: the tab itself is failed.
    expect(result.state?.failures).toEqual([]);
    expect(readLog(w.logPath).map((line) => line.outcome)).toEqual([
      'closing',
      'closed',
      `failed: verify: ${failed[0]?.reason ?? ''}`,
    ]);
  });

  test('R2: a tab one read showed gone stays Closed when later reads fail; only the tab never seen gone is Failed', async () => {
    // Workspaces 1 and 3 each hold a handed-off session and its successor.
    // cmux keeps tab 3 after close-surface; the first tree read after both
    // closes shows tab 1 gone, and every read after it fails.
    const w = world({
      hookStore: hookStoreOf([
        [sid(1), 1001],
        [sid(2), 1002],
        [sid(3), 1003],
        [sid(4), 1004],
      ]),
      model: windowOf([
        {
          n: 1,
          tabs: [tab(1, [idleClaude(sid(1))]), tab(2, [idleClaude(sid(2))])],
        },
        {
          n: 3,
          tabs: [tab(3, [idleClaude(sid(3))]), tab(4, [idleClaude(sid(4))])],
        },
      ]),
      options: {sessions: [sid(1), sid(3)]},
      procs: [claudeProc(1), successorProc(2), claudeProc(3), successorProc(4)],
    });
    closeAnswersOkAndKeeps(w, 'close-surface', surfId(3));
    treeUnreadableAfterCloses(w, 2, 1);
    const result = await closeWorkspaces(w.options, w.deps);
    expect(kills(w)).toEqual(['kill 1001', 'kill 1003']);
    expect(result.exitCode).toBe(1);
    expect(result.state?.closed.map((entry) => entry.tab?.surfaceId)).toEqual([
      surfId(1),
    ]);
    expect(result.state?.failed.map((entry) => entry.reason)).toEqual([
      `close-surface answered OK, but whether tab surface:3 (${surfId(3)}) is gone could not be checked within 5 s: the cmux tree could not be read (Error: Command timed out)`,
    ]);
    const outcomes = (surface: string): string[] =>
      readLog(w.logPath)
        .filter((line) => line.surfaceId === surface)
        .map((line) => line.outcome.split(':')[0] ?? '');
    expect(outcomes(surfId(1))).toEqual(['closing', 'closed']);
    expect(outcomes(surfId(3))).toEqual(['closing', 'closed', 'failed']);
  });
});

describe('home-base-kwand.28: one tab of a pinned workspace closes; a pinned tab is kept', () => {
  // Inverts home-base-kwand.20 item 1's test "one tab of several in a PINNED
  // workspace is kept": cmux's close-surface has no pinned-workspace check
  // (cmux v0.65.2.2 source, read 2026-11-19), so that keep is dropped.
  test('one tab of several (close-surface) in a PINNED workspace closes like any other', async () => {
    const pair = handoffPair();
    const pinned = pair.model.windows[0]?.workspaces[0];
    if (pinned == null) throw new Error('no workspace 1');
    pinned.pinned = true;
    const w = world({...pair, options: {sessions: [sid(1)]}});
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(result.state?.kept).toEqual([]);
    expect(writes(w)).toEqual([
      `log ${surfId(1)} closing`,
      'kill 1001',
      `close-surface --surface ${surfId(1)} --workspace ${wsId(1)}`,
      `log ${surfId(1)} closed`,
    ]);
  });

  test('a PINNED TAB is kept with a plain reason, and its Claude is never signalled', async () => {
    const pair = handoffPair();
    const first = pair.model.windows[0]?.workspaces[0]?.panes[0];
    if (first == null) throw new Error('no tab 1');
    first.pinnedTab = true;
    const w = world({...pair, options: {sessions: [sid(1)]}});
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.kept[0]?.reasons).toEqual([
      'pinned tab: cmux refuses to close a pinned tab; unpin it in cmux',
    ]);
  });

  const unknownCases: {
    name: string;
    pinnedTab: Pane['pinnedTab'];
    reason: string;
    unreadable?: boolean;
  }[] = [
    {
      name: 'cmux’s session file cannot be read',
      pinnedTab: false,
      reason: 'no cmux session file at /fake/session.json',
      unreadable: true,
    },
    {
      name: 'the file does not list the tab',
      pinnedTab: 'unlisted',
      reason: "cmux's session file does not list it",
    },
    {
      name: 'the file does not say whether it is pinned',
      pinnedTab: null,
      reason: "cmux's session file does not say whether it is pinned",
    },
  ];
  for (const each of unknownCases) {
    test(`unknown keeps the tab (rule 7): ${each.name}`, async () => {
      const pair = handoffPair();
      const first = pair.model.windows[0]?.workspaces[0]?.panes[0];
      if (first == null) throw new Error('no tab 1');
      first.pinnedTab = each.pinnedTab;
      const w = world({
        ...pair,
        options: {sessions: [sid(1)]},
        ...(each.unreadable === true ? {sessionFileUnreadable: true} : {}),
      });
      const result = await closeWorkspaces(w.options, w.deps);
      expect(result.exitCode).toBe(0);
      expect(writes(w)).toEqual([]);
      expect(result.state?.kept[0]?.reasons).toEqual([
        `pinned?: whether this tab is pinned is not known (${each.reason}), and cmux refuses to close a pinned tab`,
      ]);
    });
  }

  test('the only tab of a pinned workspace (close-workspace) is still kept for the pinned workspace, whatever the file says of the tab', async () => {
    const w = world({
      hookStore: hookStoreOf([[sid(1), 1001]]),
      model: windowOf([{n: 1, tabs: [tab(1, [idleClaude(sid(1))])]}]),
      options: {sessions: [sid(1)]},
      procs: [claudeProc(1)],
    });
    const only = w.model.windows[0]?.workspaces[0];
    if (only == null) throw new Error('no workspace 1');
    only.pinned = true;
    const result = await closeWorkspaces(w.options, w.deps);
    expect(writes(w)).toEqual([]);
    expect(result.state?.kept[0]?.reasons[0]).toStartWith(
      'pinned: cmux refuses to close a pinned workspace',
    );
  });
});

describe('home-base-v8z8d.2.3: the other tab is not a terminal', () => {
  const NOT_A_TERMINAL = 'Error: invalid_params: Surface is not a terminal';

  /** sid(1) in tab 1, beside tab 2, whose screen cmux cannot read. */
  function besideUnreadable(more: {
    readError: string;
    tty?: string | null;
    type?: string | null;
  }): {hookStore: HookStore; model: Model; procs: Proc[]} {
    return {
      hookStore: hookStoreOf([[sid(1), 1001]]),
      model: windowOf([
        {n: 1, tabs: [tab(1, [idleClaude(sid(1))]), tab(2, [null], more)]},
      ]),
      procs: [claudeProc(1)],
    };
  }

  for (const type of ['markdown', 'browser']) {
    test(`a ${type} tab beside it is not read, and the tab closes (the ${type} tab stays)`, async () => {
      const w = world({
        ...besideUnreadable({readError: NOT_A_TERMINAL, tty: null, type}),
        options: {sessions: [sid(1)]},
      });
      const result = await closeWorkspaces(w.options, w.deps);
      expect(result.exitCode).toBe(0);
      expect(w.events).not.toContain('read surface:2');
      expect(result.state?.kept).toEqual([]);
      expect(writes(w)).toEqual([
        `log ${surfId(1)} closing`,
        'kill 1001',
        `close-surface --surface ${surfId(1)} --workspace ${wsId(1)}`,
        `log ${surfId(1)} closed`,
      ]);
      expect(
        w.model.windows[0]?.workspaces[0]?.panes.map((p) => p.ref),
      ).toEqual(['surface:2']);
    });
  }

  test('a terminal tab beside it whose read fails with internal_error keeps it, whatever the error says', async () => {
    const w = world({
      ...besideUnreadable({
        readError: 'Error: internal_error: Failed to read screen',
      }),
      options: {sessions: [sid(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.kept.map((entry) => entry.reasons)).toEqual([
      [
        `the screen of the other tab surface:2 could not be read (Error: internal_error: Failed to read screen), so that it does not show session ${sid(1)} too cannot be proven`,
      ],
    ]);
  });

  test('a tab the tree gives no type, whose read fails, keeps it: no type is a terminal (rule 7)', async () => {
    const w = world({
      ...besideUnreadable({readError: NOT_A_TERMINAL, tty: null, type: null}),
      options: {sessions: [sid(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(w.events).toContain('read surface:2');
    expect(result.state?.kept[0]?.reasons).toEqual([
      `the screen of the other tab surface:2 could not be read (${NOT_A_TERMINAL}), so that it does not show session ${sid(1)} too cannot be proven`,
    ]);
  });

  test('an agentSession tab (cmux runs claude -p in it, with no terminal) is still read, and keeps it', async () => {
    const w = world({
      ...besideUnreadable({
        readError: NOT_A_TERMINAL,
        tty: null,
        type: 'agentSession',
      }),
      options: {sessions: [sid(1)]},
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(w.events).toContain('read surface:2');
    expect(result.state?.kept[0]?.reasons[0]).toStartWith(
      'the screen of the other tab surface:2 could not be read',
    );
  });
});

describe('home-base-ruaep.1: --tab and a tab still showing its tty from before the cmux restart', () => {
  test('a stale target tab is kept, named, and its Claude is not signalled', async () => {
    const w = world({
      ...handoffPair(),
      options: {sessions: [sid(1)]},
      previous: restoredTtys({[surfId(1)]: 'ttys01'}),
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(result.exitCode).toBe(0);
    expect(writes(w)).toEqual([]);
    expect(result.state?.planned).toEqual([]);
    expect((result.state?.unresolved ?? []).map((e) => e.reason)).toEqual([
      "surface:1 shows terminal ttys01, the number it had before cmux restarted at 2026-11-17 21:36; cmux keeps a restored number until the tab's shell reports a new one, so whether ttys01 is still this tab's terminal cannot be told, and what runs in it cannot be checked. Close it in cmux by hand if nothing there matters",
    ]);
  });

  test('a stale other tab keeps the target tab', async () => {
    const w = world({
      ...handoffPair(),
      options: {sessions: [sid(1)]},
      previous: restoredTtys({[surfId(2)]: 'ttys02'}),
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(writes(w)).toEqual([]);
    expect(result.state?.kept[0]?.reasons).toContain(
      "the other tab surface:2 shows terminal ttys02, the number it had before cmux restarted at 2026-11-17 21:36; cmux keeps a restored number until the tab's shell reports a new one, so whether ttys02 is still this tab's terminal cannot be told, and what runs in it cannot be checked. Close it in cmux by hand if nothing there matters",
    );
  });

  test('a target tab re-reported since launch closes as today', async () => {
    const w = world({
      ...handoffPair(),
      options: {sessions: [sid(1)]},
      previous: restoredTtys({[surfId(1)]: 'ttys077', [surfId(2)]: 'ttys078'}),
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(writes(w)).toContain('kill 1001');
    expect(result.state?.closed.map((e) => e.tab?.surfaceId)).toEqual([
      surfId(1),
    ]);
  });

  test('AC 3, --tab: two tabs report the Claude’s tty, one stale; no signal and no close', async () => {
    const pair = handoffPair();
    const w = world({
      ...pair,
      model: windowOf([
        {
          n: 1,
          tabs: [tab(1, [idleClaude(sid(1))]), tab(2, [idleClaude(sid(2))])],
        },
        {n: 2, tabs: [tab(3, [idleClaude(sid(1))], {tty: 'ttys01'})]},
      ]),
      options: {sessions: [sid(1)]},
      previous: restoredTtys({[surfId(3)]: 'ttys01'}),
    });
    const result = await closeWorkspaces(w.options, w.deps);
    expect(writes(w)).toEqual([]);
    expect(result.state?.closed ?? []).toEqual([]);
  });
});
