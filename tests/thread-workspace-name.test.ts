/**
 * Workspace naming (home-base-j8q3e.5.1). Every cmux call here goes to a FAKE
 * runner, or to a fake `cmux` script on a private PATH: the suite may itself
 * run inside cmux, and Justin's workspace names cannot be recovered.
 */

import type {SpawnOutcome} from '../src/thread/capture';
import type {ChainNamer} from '../src/thread/chain-names';
import type {CmuxCall, CmuxRunner} from '../src/thread/cmux';
import type {ChainReaders} from '../src/thread/handoff-chain';
import type {SessionModel} from '../src/thread/session-model';
import type {MarkItem, SessionStatus} from '../src/thread/session-status';
import type {TreeIssue} from '../src/thread/session-tree';
import type {
  WorkspaceNameRecord,
  WorkspaceSession,
} from '../src/thread/workspace-name';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {brList, runBr} from '../src/beads/br';
import {workspaceNamesPath} from '../src/thread/archive';
import {
  applyCapture,
  captureRunRecord,
  runThreadCaptureHook,
} from '../src/thread/capture';
import {chainNameLabel, chainNameText} from '../src/thread/chain-name';
import {chainNameBirth} from '../src/thread/chain-name-birth';
import {CHAIN_NAME_POOL} from '../src/thread/chain-name-pool';
import {
  chainEntryNamed,
  chainNameForRoot,
  chainNamesPath,
  holdChainNameReservation,
  pickChainName,
  readChainNames,
  registryChainNamer,
  reserveChainName,
} from '../src/thread/chain-names';
import {registryChainNames} from '../src/thread/chain-walk';
import {realCmuxRunner} from '../src/thread/cmux';
import {resolveThreadConfig} from '../src/thread/config';
import {
  inboxChainReaders,
  walkedSessionMarks,
} from '../src/thread/handoff-marks';
import {
  describeRequestOutcome,
  describeTitleOutcome,
  fileRequest,
  renameSession,
} from '../src/thread/request';
import {
  CHAIN_NAME_RESERVATION_ENV,
  cmuxLabelRefresh,
  ensureSessionBead,
} from '../src/thread/session-bead';
import {healChainName} from '../src/thread/session-handoff';
import {sessionDisplayName, sessionMarksOf} from '../src/thread/session-name';
import {markLine, TITLE_SUMMARY_EXAMPLE} from '../src/thread/session-report';
import {whatToMark} from '../src/thread/session-status';
import {
  appendWorkspaceName,
  CLAUDE_PANE_GLYPHS,
  decideWorkspaceName,
  describeNewWorkspaceRecord,
  describeWorkspaceSync,
  readWorkspaceNames,
  recordNewWorkspace,
  respawnedNameLine,
  restoreWorkspaceNames,
  syncWorkspaceName,
} from '../src/thread/workspace-name';
import {
  isRefusedSocket,
  lookupWorkspaceSession,
  runThreadWorkspaceName,
  withRetryAdvice,
} from '../src/thread/workspace-name-session';
import {
  mainCompaction,
  plainTranscript,
  subagentCompaction,
} from './compaction-fixture';
import {createFakeBd} from './fake-bd';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

function sandbox(): Sandbox {
  const sb = createSandbox();
  sandboxes.push(sb);
  return sb;
}

const WS_A = 'AAAAAAAA-0000-4000-8000-00000000000A';
const WS_B = 'BBBBBBBB-0000-4000-8000-00000000000B';
const SURFACE = '5F5F5F5F-0000-4000-8000-000000000001';
const T = '[HOME-BASE] Fix the login bug';

function session(extra: Partial<WorkspaceSession> = {}): WorkspaceSession {
  return {
    beadId: 't-1',
    labels: ['session', `cmux-surface:${SURFACE}`],
    repo: 'home-base',
    repoTag: 'HOME-BASE',
    sessionId: '5e551011-aaaa-4bbb-8ccc-0123456789ab',
    title: 'Fix the login bug',
    ...extra,
  };
}

function record(extra: Partial<WorkspaceNameRecord>): WorkspaceNameRecord {
  return {
    at: '2026-10-16T00:00:00.000Z',
    beadId: 't-1',
    hisName: null,
    nameSet: T,
    replacedName: null,
    repo: 'home-base',
    sessionId: null,
    surfaceId: null,
    toolPart: T,
    workspaceId: WS_A,
    ...extra,
  };
}

interface FakeSpace {
  id: string;
  surfaces: string[];
  title: string | null;
}

const ok = (stdout: string): CmuxCall => ({kind: 'ok', stdout});

/** A fake cmux holding `spaces` in one window; renames change them. */
function fakeCmux(
  spaces: FakeSpace[],
  override?: (args: readonly string[]) => CmuxCall | null,
): {calls: string[][]; run: CmuxRunner; spaces: FakeSpace[]} {
  const calls: string[][] = [];
  const run: CmuxRunner = (args) => {
    calls.push([...args]);
    const forced = override?.(args) ?? null;
    if (forced != null) return Promise.resolve(forced);
    if (args.includes('tree')) {
      return Promise.resolve(
        ok(
          JSON.stringify({
            windows: [
              {
                id: 'W-1',
                ref: 'window:1',
                workspaces: spaces.map((space) => ({
                  id: space.id,
                  panes: [{surfaces: space.surfaces.map((id) => ({id}))}],
                })),
              },
            ],
          }),
        ),
      );
    }
    if (args[1] === 'workspace' && args[2] === 'list') {
      return Promise.resolve(
        ok(
          JSON.stringify({
            window_ref: 'window:1',
            workspaces: spaces.map((space) => ({
              custom_title: space.title,
              id: space.id,
            })),
          }),
        ),
      );
    }
    const target = spaces.find((space) => args.includes(space.id));
    if (args[0] === 'rename-workspace' && target != null) {
      target.title = (args[4] ?? '').trimEnd();
      return Promise.resolve(ok('OK'));
    }
    if (args.includes('clear-name') && target != null) {
      target.title = null;
      return Promise.resolve(ok('OK'));
    }
    return Promise.resolve({
      kind: 'failed',
      reason: `unexpected: ${args.join(' ')}`,
      timedOut: false,
    });
  };
  return {calls, run, spaces};
}

function stateEnv(): Record<string, string | undefined> {
  const sb = sandbox();
  return {
    // A sync must never read these (D4): they name the CALLER's workspace.
    CMUX_SURFACE_ID: 'CALLER-SURFACE',
    CMUX_WORKSPACE_ID: WS_B,
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
  };
}

function renames(calls: string[][]): string[][] {
  return calls.filter(
    (args) => args[0] === 'rename-workspace' || args.includes('clear-name'),
  );
}

function recordLines(env: Record<string, string | undefined>): string[] {
  const path = workspaceNamesPath(env);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line !== '');
}

describe('D1 the name', () => {
  test('"[TAG] <title>", plain: the resolved tag as given (home-base-bomy5.7.1)', () => {
    expect(sessionDisplayName('HOME', 'Fix it ~now~')).toBe(
      '[HOME] Fix it ~now~',
    );
    expect(sessionDisplayName('HOME-BASE', 'x')).toBe('[HOME-BASE] x');
    expect(sessionDisplayName(null, 'x')).toBe('[UNKNOWN REPO] x');
  });
});

describe('D2 the decision', () => {
  test('rule 1: no name -> T', () => {
    expect(
      decideWorkspaceName({current: null, records: [], toolPart: T}),
    ).toEqual({
      hisName: null,
      kind: 'rename',
      replacedName: null,
      rule: 'empty',
      target: T,
    });
  });

  test('rule 2 without hisName: the tool’s old name -> the new T', () => {
    const latest = record({nameSet: '[HOME-BASE] Old title'});
    expect(
      decideWorkspaceName({
        current: '[HOME-BASE] Old title',
        records: [latest],
        toolPart: T,
      }),
    ).toEqual({
      hisName: null,
      kind: 'rename',
      replacedName: null,
      rule: 'tools',
      target: T,
    });
  });

  test('rule 2 with hisName: his name rides along in parentheses', () => {
    const latest = record({
      hisName: 'home 10-05',
      nameSet: '[HOME-BASE] Old title (home 10-05)',
    });
    expect(
      decideWorkspaceName({
        current: latest.nameSet,
        records: [latest],
        toolPart: T,
      }),
    ).toEqual({
      hisName: 'home 10-05',
      kind: 'rename',
      replacedName: null,
      rule: 'tools',
      target: `${T} (home 10-05)`,
    });
  });

  test('rule 3: a ✳ name is generated, replaced and remembered', () => {
    expect(
      decideWorkspaceName({
        current: '✳ Email formatting normalization',
        records: [],
        toolPart: T,
      }),
    ).toEqual({
      hisName: null,
      kind: 'rename',
      replacedName: '✳ Email formatting normalization',
      rule: 'generated',
      target: T,
    });
  });

  test('rule 4: any other name is his and is kept, verbatim', () => {
    expect(
      decideWorkspaceName({current: 'home 10-05', records: [], toolPart: T}),
    ).toEqual({
      hisName: 'home 10-05',
      kind: 'rename',
      replacedName: null,
      rule: 'his',
      target: `${T} (home 10-05)`,
    });
    // He edited the tool's name since: the whole edited string is his.
    expect(
      decideWorkspaceName({
        current: `${T} plus mine`,
        records: [record({})],
        toolPart: T,
      }),
    ).toMatchObject({hisName: `${T} plus mine`, rule: 'his'});
  });

  test('C equals T with no record: one ownership line, no rename', () => {
    expect(decideWorkspaceName({current: T, records: [], toolPart: T})).toEqual(
      {kind: 'record', name: T, rule: 'matchesToolPart'},
    );
  });

  test('already correct: write nothing', () => {
    expect(
      decideWorkspaceName({current: T, records: [record({})], toolPart: T}),
    ).toEqual({kind: 'unchanged', name: T, rule: 'matchesToolPart'});
    const his = record({hisName: 'mine', nameSet: `${T} (mine)`});
    expect(
      decideWorkspaceName({current: his.nameSet, records: [his], toolPart: T}),
    ).toMatchObject({kind: 'unchanged'});
  });

  test('trailing whitespace is trimmed, as cmux stores it', () => {
    expect(
      decideWorkspaceName({current: null, records: [], toolPart: `${T}  `}),
    ).toMatchObject({target: T});
  });
});

describe('D4/D5 the sync, against a fake cmux', () => {
  test('knob off: zero cmux calls and no record read', async () => {
    const env = stateEnv();
    // A corrupt record would make any read fail; off must not get that far.
    mkdirSync(join(env.JUSTIN_THREADS_STATE_DIR ?? '', ''), {recursive: true});
    writeFileSync(workspaceNamesPath(env), 'not json\n');
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    expect(
      await syncWorkspaceName({
        enabled: false,
        env,
        run: cmux.run,
        session: session(),
      }),
    ).toEqual({kind: 'off'});
    expect(cmux.calls).toEqual([]);
  });

  test('a session still carrying auto-title renames nothing', async () => {
    const env = stateEnv();
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session({
        labels: ['session', 'auto-title', `cmux-surface:${SURFACE}`],
      }),
    });
    expect(outcome.kind).toBe('notReady');
    expect(cmux.calls).toEqual([]);
    expect(recordLines(env)).toEqual([]);
  });

  test.each([
    [
      'spawn error',
      (): CmuxCall => ({
        kind: 'failed',
        reason: 'spawn cmux ENOENT',
        timedOut: false,
      }),
    ],
    [
      'non-zero exit',
      (): CmuxCall => ({
        kind: 'failed',
        reason: 'cmux failed: socket refused',
        timedOut: false,
      }),
    ],
    ['bad JSON', (): CmuxCall => ok('{not json')],
    [
      'timeout',
      (): CmuxCall => ({
        kind: 'failed',
        reason: 'cmux timed out after 4000 ms',
        timedOut: false,
      }),
    ],
  ])('unreadable cmux (%s) renames nothing', async (_name, reply) => {
    for (const which of ['tree', 'list'] as const) {
      const env = stateEnv();
      const cmux = fakeCmux(
        [{id: WS_A, surfaces: [SURFACE], title: 'his name'}],
        (args) =>
          (which === 'tree' ? args.includes('tree') : args[2] === 'list')
            ? reply()
            : null,
      );
      const outcome = await syncWorkspaceName({
        enabled: true,
        env,
        run: cmux.run,
        session: session(),
      });
      expect(outcome.kind).toBe('failed');
      expect(renames(cmux.calls)).toEqual([]);
      expect(recordLines(env)).toEqual([]);
      expect(cmux.spaces[0]?.title).toBe('his name');
    }
  });

  test('workspace not found renames nothing', async () => {
    const env = stateEnv();
    const cmux = fakeCmux([{id: WS_B, surfaces: ['OTHER'], title: null}]);
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session(),
    });
    expect(outcome.kind).toBe('failed');
    expect(renames(cmux.calls)).toEqual([]);
    // --workspace naming a closed workspace: also nothing.
    const forced = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session(),
      workspaceId: WS_A,
    });
    expect(forced.kind).toBe('failed');
    expect(renames(cmux.calls)).toEqual([]);
  });

  test('a corrupt record line renames nothing', async () => {
    const env = stateEnv();
    mkdirSync(env.JUSTIN_THREADS_STATE_DIR ?? '', {recursive: true});
    writeFileSync(
      workspaceNamesPath(env),
      `${JSON.stringify(record({workspaceId: WS_B}))}\n{"half": \n`,
    );
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session(),
    });
    expect(outcome).toMatchObject({kind: 'failed'});
    expect(renames(cmux.calls)).toEqual([]);
  });

  test('the record line is appended BEFORE the rename call', async () => {
    const env = stateEnv();
    const seenAtRename: string[][] = [];
    const cmux = fakeCmux(
      [{id: WS_A, surfaces: [SURFACE], title: 'home 10-05'}],
      (args) => {
        if (args[0] === 'rename-workspace') seenAtRename.push(recordLines(env));
        return null;
      },
    );
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session(),
    });
    expect(outcome).toMatchObject({
      kind: 'renamed',
      readback: {kind: 'read', name: `${T} (home 10-05)`},
      to: `${T} (home 10-05)`,
    });
    expect(seenAtRename).toHaveLength(1);
    expect(seenAtRename[0]).toHaveLength(1);
    expect(JSON.parse(seenAtRename[0]?.[0] ?? '{}')).toMatchObject({
      hisName: 'home 10-05',
      nameSet: `${T} (home 10-05)`,
      workspaceId: WS_A,
    });
  });

  test('the workspace comes from the bead’s labels, never $CMUX_WORKSPACE_ID', async () => {
    const env = stateEnv(); // CMUX_WORKSPACE_ID = WS_B
    const cmux = fakeCmux([
      {id: WS_A, surfaces: [SURFACE], title: null},
      {id: WS_B, surfaces: ['CALLER-SURFACE'], title: 'the caller'},
    ]);
    await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session(),
    });
    expect(renames(cmux.calls)).toEqual([
      ['rename-workspace', '--workspace', WS_A, '--', T],
    ]);
    expect(cmux.spaces[1]?.title).toBe('the caller');
    // Only a cmux-ws label, naming a workspace that is gone: nothing, and no
    // fallback to the environment's workspace.
    const gone = fakeCmux([
      {id: WS_B, surfaces: ['CALLER-SURFACE'], title: 'the caller'},
    ]);
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: gone.run,
      session: session({labels: ['session', `cmux-ws:${WS_A}`]}),
    });
    expect(outcome.kind).toBe('failed');
    expect(renames(gone.calls)).toEqual([]);
  });

  test('a moved surface names the workspace holding it now', async () => {
    const env = stateEnv();
    const cmux = fakeCmux([
      {id: WS_A, surfaces: [], title: null},
      {id: WS_B, surfaces: [SURFACE], title: null},
    ]);
    await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session({
        labels: ['session', `cmux-surface:${SURFACE}`, `cmux-ws:${WS_A}`],
      }),
    });
    expect(renames(cmux.calls)).toEqual([
      ['rename-workspace', '--workspace', WS_B, '--', T],
    ]);
  });

  test('a readback that lags the rename is polled, not called a mismatch', async () => {
    const env = stateEnv();
    let renamed = false;
    let staleReads = 0;
    const cmux = fakeCmux(
      [{id: WS_A, surfaces: [SURFACE], title: null}],
      (args) => {
        if (args[0] === 'rename-workspace') renamed = true;
        if (renamed && args[2] === 'list' && staleReads < 2) {
          staleReads += 1;
          return ok(
            JSON.stringify({workspaces: [{custom_title: null, id: WS_A}]}),
          );
        }
        return null;
      },
    );
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session(),
    });
    expect(staleReads).toBe(2);
    expect(outcome).toMatchObject({
      kind: 'renamed',
      readback: {kind: 'read', name: T},
    });
  });

  describe('home-base-j8q3e.9: a slow cmux', () => {
    /** cmux applies the rename once the fake clock passes `appliesAtMs`. */
    function slowCmux(appliesAtMs: number) {
      let nowMs = 0;
      const slept: number[] = [];
      const cmux = fakeCmux(
        [{id: WS_A, surfaces: [SURFACE], title: null}],
        (args) => {
          if (args[2] === 'list' && nowMs < appliesAtMs) {
            return ok(
              JSON.stringify({workspaces: [{custom_title: null, id: WS_A}]}),
            );
          }
          return null;
        },
      );
      const sleep = (ms: number): Promise<void> => {
        slept.push(ms);
        nowMs += ms;
        return Promise.resolve();
      };
      return {cmux, sleep, slept};
    }

    test('a rename cmux applies after 3 s is not a mismatch', async () => {
      const {cmux, sleep} = slowCmux(3000);
      const outcome = await syncWorkspaceName({
        enabled: true,
        env: stateEnv(),
        run: cmux.run,
        session: session(),
        sleep,
      });
      expect(outcome).toMatchObject({
        kind: 'renamed',
        readback: {kind: 'read', name: T},
      });
    });

    test('a rename it never applies waits 5 s, backing off, and says what is true', async () => {
      const {cmux, sleep, slept} = slowCmux(Number.POSITIVE_INFINITY);
      const env = stateEnv();
      const outcome = await syncWorkspaceName({
        enabled: true,
        env,
        run: cmux.run,
        session: session(),
        sleep,
      });
      expect(slept.reduce((sum, ms) => sum + ms, 0)).toBe(5000);
      expect(slept.at(-1)).toBeGreaterThan(slept[0] ?? 0);
      const text = describeWorkspaceSync(outcome);
      expect(text).toContain(
        'cmux still showed "(no name)" after 5 s; the record already holds the new name, and the next sync checks again',
      );
      expect(text).not.toContain('keeps the old name');
      // The sentence is checked against the record itself.
      const read = readWorkspaceNames(env);
      expect(read.kind === 'read' ? read.records.at(-1)?.nameSet : null).toBe(
        T,
      );
    });
  });

  test('outside cmux (no labels): nothing, and no cmux call', async () => {
    const env = stateEnv();
    const cmux = fakeCmux([]);
    expect(
      await syncWorkspaceName({
        enabled: true,
        env,
        run: cmux.run,
        session: session({labels: ['session']}),
      }),
    ).toEqual({kind: 'outsideCmux'});
    expect(cmux.calls).toEqual([]);
  });

  test('two syncs in a row write at most once', async () => {
    const env = stateEnv();
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: 'mine'}]);
    const input = {enabled: true, env, run: cmux.run, session: session()};
    expect((await syncWorkspaceName(input)).kind).toBe('renamed');
    expect((await syncWorkspaceName(input)).kind).toBe('unchanged');
    expect(renames(cmux.calls)).toHaveLength(1);
    expect(recordLines(env)).toHaveLength(1);
    // A later title change keeps his name (rule 2 carries hisName).
    await syncWorkspaceName({...input, session: session({title: 'New'})});
    expect(cmux.spaces[0]?.title).toBe('[HOME-BASE] New (mine)');
  });

  test('--dry-run reads cmux and writes nothing', async () => {
    const env = stateEnv();
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: 'mine'}]);
    expect(
      await syncWorkspaceName({
        dryRun: true,
        enabled: true,
        env,
        run: cmux.run,
        session: session(),
      }),
    ).toMatchObject({kind: 'wouldRename', rule: 'his', to: `${T} (mine)`});
    expect(renames(cmux.calls)).toEqual([]);
    expect(recordLines(env)).toEqual([]);
  });
});

describe('--restore', () => {
  test('puts back his name, the ✳ name, or no name; leaves renamed-since alone', async () => {
    const env = stateEnv();
    const WS_C = 'CCCCCCCC-0000-4000-8000-00000000000C';
    const WS_D = 'DDDDDDDD-0000-4000-8000-00000000000D';
    const cmux = fakeCmux([
      {id: WS_A, surfaces: ['s-a'], title: 'his'},
      {id: WS_B, surfaces: ['s-b'], title: '✳ generated'},
      {id: WS_C, surfaces: ['s-c'], title: null},
      {id: WS_D, surfaces: ['s-d'], title: 'his D'},
    ]);
    for (const [id, surface] of [
      [WS_A, 's-a'],
      [WS_B, 's-b'],
      [WS_C, 's-c'],
      [WS_D, 's-d'],
    ] as const) {
      await syncWorkspaceName({
        enabled: true,
        env,
        run: cmux.run,
        session: session({labels: ['session', `cmux-surface:${surface}`]}),
        workspaceId: id,
      });
    }
    // He renames D after the tool did.
    const d = cmux.spaces[3];
    if (d != null) d.title = 'renamed by hand';
    const dry = await restoreWorkspaceNames({dryRun: true, env, run: cmux.run});
    expect(dry).toMatchObject({kind: 'done'});
    expect(cmux.spaces.map((space) => space.title)).toEqual([
      `${T} (his)`,
      T,
      T,
      'renamed by hand',
    ]);
    const done = await restoreWorkspaceNames({
      dryRun: false,
      env,
      run: cmux.run,
    });
    expect(done).toMatchObject({kind: 'done'});
    expect(cmux.spaces.map((space) => space.title)).toEqual([
      'his',
      '✳ generated',
      null,
      'renamed by hand',
    ]);
    if (done.kind === 'done') {
      expect(
        done.items.find((item) => item.workspaceId === WS_D),
      ).toMatchObject({kind: 'leftAlone'});
    }
  });
});

/**
 * A fake `cmux` script in a private directory; returns its path. Every runner
 * test passes a FAKE env object, never process.env: in a session inside cmux,
 * process.env names the real bundled CLI and socket (home-base-j8q3e.5.4).
 */
function fakeExecutable(name: string, script: string, mode = 0o755): string {
  const dir = join(sandbox().path, name);
  mkdirSync(dir, {recursive: true});
  const path = join(dir, 'cmux');
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, mode);
  return path;
}

/** A fake env whose PATH holds only a fake cmux (and /usr/bin:/bin for sleep). */
function pathEnv(script: string): Record<string, string | undefined> {
  const path = fakeExecutable('path-bin', script);
  return {PATH: `${join(path, '..')}:/usr/bin:/bin`};
}

describe('the real runner: failure is a distinct member, with a timeout', () => {
  test('non-zero exit is failed, with stderr', async () => {
    const env = pathEnv('echo "socket refused" >&2; exit 3');
    const call = await realCmuxRunner(2000, env)(['tree']);
    expect(call).toMatchObject({kind: 'failed'});
    if (call.kind === 'failed') expect(call.reason).toContain('socket refused');
  });

  test('a hung cmux times out as failed', async () => {
    const env = pathEnv('sleep 5');
    const started = Date.now();
    const call = await realCmuxRunner(300, env)(['tree']);
    expect(call).toMatchObject({kind: 'failed'});
    if (call.kind === 'failed') expect(call.reason).toContain('timed out');
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('j8q3e.5.4: the runner uses cmux’s bundled CLI and socket', () => {
  // Each fake prints which binary ran, CMUX_QUIET, and its argv.
  const hook = (): string =>
    fakeExecutable('hook', 'echo "hook $CMUX_QUIET $*"');
  const bundled = (): string =>
    fakeExecutable('bundled', 'echo "bundled $CMUX_QUIET $*"');
  const onPath = (): Record<string, string | undefined> =>
    pathEnv('echo "path $CMUX_QUIET $*"');

  async function stdout(
    env: Record<string, string | undefined>,
  ): Promise<string> {
    const call = await realCmuxRunner(2000, env)(['--json', 'tree', '--all']);
    return call.kind === 'ok' ? call.stdout.trim() : `FAILED ${call.reason}`;
  }

  test('$CMUX_CLAUDE_HOOK_CMUX_BIN first, over the bundled CLI and PATH', async () => {
    expect(
      await stdout({
        ...onPath(),
        CMUX_BUNDLED_CLI_PATH: bundled(),
        CMUX_CLAUDE_HOOK_CMUX_BIN: hook(),
      }),
    ).toBe('hook 1 --json tree --all');
  });

  test('$CMUX_BUNDLED_CLI_PATH when the hook bin is not an executable file', async () => {
    const notExecutable = fakeExecutable('noexec', 'echo hook', 0o644);
    for (const hookBin of [notExecutable, '/nonexistent/cmux', '']) {
      expect(
        await stdout({
          ...onPath(),
          CMUX_BUNDLED_CLI_PATH: bundled(),
          CMUX_CLAUDE_HOOK_CMUX_BIN: hookBin,
        }),
      ).toBe('bundled 1 --json tree --all');
    }
  });

  test('`cmux` on the env’s PATH when neither env path is usable', async () => {
    expect(
      await stdout({
        ...onPath(),
        CMUX_BUNDLED_CLI_PATH: '/nonexistent/cmux',
        CMUX_CLAUDE_HOOK_CMUX_BIN: fakeExecutable('noexec', 'echo hook', 0o644),
      }),
    ).toBe('path 1 --json tree --all');
  });

  test('--socket $CMUX_SOCKET_PATH goes ahead of every other argument', async () => {
    expect(
      await stdout({
        ...onPath(),
        CMUX_CLAUDE_HOOK_CMUX_BIN: hook(),
        CMUX_SOCKET_PATH: '/fake/state/cmux.sock',
      }),
    ).toBe('hook 1 --socket /fake/state/cmux.sock --json tree --all');
  });

  test('no --socket when CMUX_SOCKET_PATH is unset or empty', async () => {
    expect(await stdout({...onPath()})).toBe('path 1 --json tree --all');
    expect(await stdout({...onPath(), CMUX_SOCKET_PATH: ''})).toBe(
      'path 1 --json tree --all',
    );
  });
});

describe('bomy5.4.1: the first session to name a shared workspace keeps it', () => {
  const SURFACE_A = 'A0A0A0A0-0000-4000-8000-00000000000A';
  const SURFACE_B = 'B0B0B0B0-0000-4000-8000-00000000000B';
  const HIS = 'My notes';
  const T_A = '[HOME-BASE] Fix the login bug';
  const T_B = '[HOME-BASE] Write the docs';
  const sessionA = (title = 'Fix the login bug'): WorkspaceSession =>
    session({
      beadId: 'a-1',
      labels: ['session', `cmux-surface:${SURFACE_A}`],
      title,
    });
  const sessionB = (): WorkspaceSession =>
    session({
      beadId: 'b-1',
      labels: ['session', `cmux-surface:${SURFACE_B}`],
      title: 'Write the docs',
    });

  /** WS_A holds both surfaces and carries Justin's own name; A has synced. */
  async function namedByA() {
    const env = stateEnv();
    const cmux = fakeCmux([
      {id: WS_A, surfaces: [SURFACE_A, SURFACE_B], title: HIS},
      {id: WS_B, surfaces: [], title: null},
    ]);
    const first = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: sessionA(),
    });
    expect(first).toMatchObject({kind: 'renamed', rule: 'his'});
    expect(cmux.spaces[0]?.title).toBe(`${T_A} (${HIS})`);
    return {cmux, env};
  }

  test('B leaves A’s name alone while A’s pane is here, and says whose it is', async () => {
    const {cmux, env} = await namedByA();
    const before = recordLines(env).length;
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: sessionB(),
    });
    expect(outcome).toEqual({
      kind: 'unchanged',
      name: `${T_A} (${HIS})`,
      ownerBeadId: 'a-1',
      rule: 'sticky',
      workspaceId: WS_A,
    });
    expect(describeWorkspaceSync(outcome)).toContain(
      'named by session a-1, still open in this workspace',
    );
    expect(renames(cmux.calls)).toHaveLength(1); // A's rename only
    expect(recordLines(env)).toHaveLength(before);
    expect(cmux.spaces[0]?.title).toBe(`${T_A} (${HIS})`);
  });

  test('A’s own title change still renames it, and B still leaves it alone', async () => {
    const {cmux, env} = await namedByA();
    const renamed = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: sessionA('Fix the signup bug'),
    });
    expect(renamed).toMatchObject({
      kind: 'renamed',
      rule: 'tools',
      to: `[HOME-BASE] Fix the signup bug (${HIS})`,
    });
    const b = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: sessionB(),
    });
    expect(b).toMatchObject({ownerBeadId: 'a-1', rule: 'sticky'});
  });

  test('after A’s pane leaves, B takes over and keeps his name in parentheses', async () => {
    const {cmux, env} = await namedByA();
    // A's surface moves to the other workspace.
    const [wsA, wsB] = cmux.spaces;
    if (wsA == null || wsB == null) throw new Error('the fake lost a space');
    wsA.surfaces = [SURFACE_B];
    wsB.surfaces = [SURFACE_A];
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: sessionB(),
    });
    expect(outcome).toMatchObject({
      kind: 'renamed',
      rule: 'tools',
      to: `${T_B} (${HIS})`,
      workspaceId: WS_A,
    });
    const lines = recordLines(env).map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
    expect(lines.at(-1)).toMatchObject({
      beadId: 'b-1',
      hisName: HIS,
      nameSet: `${T_B} (${HIS})`,
      surfaceId: SURFACE_B,
    });
  });

  test('the decision: sticky only for another session whose surface is here', () => {
    const records = [
      record({beadId: 'a-1', nameSet: T_A, surfaceId: SURFACE_A}),
    ];
    const here = [SURFACE_A, SURFACE_B];
    expect(
      decideWorkspaceName({
        current: T_A,
        records,
        self: {beadId: 'b-1', surfaceIdsHere: here},
        toolPart: T_B,
      }),
    ).toEqual({
      kind: 'unchanged',
      name: T_A,
      ownerBeadId: 'a-1',
      rule: 'sticky',
    });
    expect(
      decideWorkspaceName({
        current: T_A,
        records,
        self: {beadId: 'b-1', surfaceIdsHere: [SURFACE_B]},
        toolPart: T_B,
      }),
    ).toMatchObject({kind: 'rename', rule: 'tools', target: T_B});
  });

  test('an old record line without surfaceId parses and makes no sticky claim', async () => {
    const env = stateEnv();
    const path = workspaceNamesPath(env);
    mkdirSync(join(path, '..'), {recursive: true});
    // The shape every line had before bomy5.4.1: no surfaceId field.
    writeFileSync(
      path,
      `${JSON.stringify({
        at: '2026-10-16T00:00:00.000Z',
        beadId: 'a-1',
        hisName: HIS,
        nameSet: `${T_A} (${HIS})`,
        replacedName: null,
        repo: 'home-base',
        sessionId: null,
        toolPart: T_A,
        workspaceId: WS_A,
      })}\n`,
    );
    const read = readWorkspaceNames(env);
    expect(read.kind).toBe('read');
    if (read.kind === 'read') expect(read.records[0]?.surfaceId).toBeNull();
    const cmux = fakeCmux([
      {id: WS_A, surfaces: [SURFACE_A, SURFACE_B], title: `${T_A} (${HIS})`},
    ]);
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: sessionB(),
    });
    expect(outcome).toMatchObject({
      kind: 'renamed',
      rule: 'tools',
      to: `${T_B} (${HIS})`,
    });
  });
});

describe('D6 the knob', () => {
  test('nameWorkspaces defaults to false and is read from config', () => {
    const sb = sandbox();
    const xdg = join(sb.path, 'xdg');
    const cwd = join(sb.path, 'repo');
    mkdirSync(cwd, {recursive: true});
    const off = resolveThreadConfig({cwd, env: {XDG_CONFIG_HOME: xdg}});
    expect(off.nameWorkspaces).toBe(false);
    expect(off.nameWorkspacesSource).toBe('default');
    mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(xdg, 'justin-sdk', 'config.json'),
      JSON.stringify({componentConfig: {thread: {nameWorkspaces: true}}}),
    );
    expect(
      resolveThreadConfig({cwd, env: {XDG_CONFIG_HOME: xdg}}).nameWorkspaces,
    ).toBe(true);
  });
});

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';

/**
 * A real beads repo holding one session bead, with the knob as given.
 * `successor` also turns on handoff.successor, which with nameWorkspaces turns
 * on tab titles (home-base-mbnjv.3 item 5).
 */
function world(nameWorkspaces = true, successor = false, titleSummary = false) {
  const sb = sandbox();
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {
          enabled: true,
          nameWorkspaces,
          sessionBeads: true,
          ...(successor ? {handoff: {successor: true}} : {}),
          ...(titleSummary ? {titleSummary: true} : {}),
        },
      },
    }),
  );
  const env = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: SURFACE,
    CMUX_WORKSPACE_ID: WS_A,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'named', {'README.md': '# named\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: '2026-10-16T09:00:00.000Z', text: 'Build the thing'},
    now: new Date('2026-10-16T09:00:01.000Z'),
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') throw new Error(filed.kind);
  return {env, repo};
}

/**
 * home-base-9fp8c.6: the same repo and knobs, with NO session bead yet, so
 * the capture files it (as for a session `thread spawn` just started), and
 * the ~/Dev/threads side routed to a fake bd. `sessions` each get one prompt
 * in their message log.
 */
function unfiledWorld(sessions: readonly string[]) {
  const sb = sandbox();
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {enabled: true, nameWorkspaces: true, sessionBeads: true},
      },
    }),
  );
  const fake = createFakeBd();
  const env = {
    ...fake.env,
    // fake.env carries the runner's own environment. A session started by
    // `thread spawn` or `thread handoff` has these set, and the capture reads
    // them as this test's session's launch (home-base-9fp8c.6): blank them,
    // so the tests pass in any session. Empty reads as unset.
    [CHAIN_NAME_RESERVATION_ENV]: '',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CMUX_SURFACE_ID: SURFACE,
    CMUX_WORKSPACE_ID: WS_A,
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_REPO_DIR: fake.dir,
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'named', {'README.md': '# named\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  for (const sessionId of sessions) {
    runThreadCaptureHook({
      env: {...env, CLAUDE_CODE_SESSION_ID: sessionId},
      now: new Date('2026-10-16T09:01:00.000Z'),
      spawnApply: (): SpawnOutcome => ({kind: 'spawned', pid: null}),
      stdin: JSON.stringify({
        cwd: repo,
        hook_event_name: 'UserPromptSubmit',
        prompt: 'Build the thing',
        session_id: sessionId,
        transcript_path: join(repo, 'no-transcript.jsonl'),
      }),
    });
  }
  return {env, repo};
}

describe('D4 b: thread request / thread title with cmux unreadable', () => {
  const unreadable = fakeCmux([], () => ({
    kind: 'failed',
    reason: 'cmux failed: Operation not permitted',
    timedOut: false,
  }));

  test('thread request: one soft line, exit code unchanged', async () => {
    needBr();
    const {env, repo} = world();
    const outcome = await fileRequest({
      bead: null,
      cmux: unreadable.run,
      cwd: repo,
      doneWhen: null,
      env,
      here: false,
      sessionId: null,
      title: 'The actual work',
    });
    expect(outcome).toMatchObject({followUpFailures: [], kind: 'filed'});
    const {exitCode, lines} = describeRequestOutcome(outcome);
    expect(exitCode).toBe(0);
    const soft = lines.filter((line) => line.includes('workspace name'));
    expect(soft).toEqual([
      '  workspace name not set: cmux failed: Operation not permitted; the Claude Code sandbox is the likely cause: re-run this same command with the sandbox off. Otherwise the next prompt will set it',
    ]);
  });

  test('home-base-jm5kg.20: EPERM names the sandbox, and any other failure does not', () => {
    for (const reason of [
      'cmux failed: Operation not permitted',
      'connect EPERM /tmp/cmux.sock',
      'socket refused (errno 1)',
    ]) {
      const line = withRetryAdvice(`workspace name not set: ${reason}`);
      expect(line).toContain('sandbox');
      expect(line).toContain('re-run this same command with the sandbox off');
    }
    const other = withRetryAdvice(
      'workspace name not set: cmux is not running',
    );
    expect(other).toBe(
      'workspace name not set: cmux is not running; the next prompt will set it',
    );
    expect(withRetryAdvice('x (errno 13)')).not.toContain('sandbox');
  });

  describe('home-base-p05kz.3 item 6: the socket the sandbox refused', () => {
    const REFUSED =
      'cmux --json --id-format both failed: Error: Failed to connect to socket at /Users/x/.local/state/cmux/cmux.sock (Operation not permitted, errno 1)';

    async function linesWith(reason: string): Promise<string[]> {
      const {env, repo} = world();
      const outcome = await fileRequest({
        bead: null,
        cmux: fakeCmux([], () => ({
          kind: 'failed',
          reason,
          timedOut: false,
        })).run,
        cwd: repo,
        doneWhen: null,
        env,
        here: false,
        sessionId: null,
        title: 'The actual work',
      });
      const {exitCode, lines} = describeRequestOutcome(outcome);
      expect(exitCode).toBe(0);
      return lines.filter((line) =>
        /workspace name|tab title|socket/u.test(line),
      );
    }

    test('a sandboxed thread request prints no cmux line', async () => {
      needBr();
      expect(await linesWith(REFUSED)).toEqual([]);
    });

    test('another cmux failure still prints', async () => {
      needBr();
      const lines = await linesWith(
        'cmux --json --id-format both failed: Error: Access denied - only processes started inside cmux can connect',
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('Access denied');
      expect(lines[0]).toContain('the next prompt will set it');
    });

    test('only the exact text is silent', () => {
      expect(isRefusedSocket(REFUSED)).toBe(true);
      for (const reason of [
        'cmux failed: Operation not permitted',
        'connect EPERM /tmp/cmux.sock',
        'Error: Failed to connect to socket at /x.sock (Connection refused, errno 61)',
        'Error: Socket closed before reply',
        'Error: Command timed out',
        `the rename failed: ${REFUSED}`,
      ]) {
        expect(isRefusedSocket(reason)).toBe(false);
      }
    });
  });

  test('thread title: one soft line, exit code unchanged', async () => {
    needBr();
    const {env, repo} = world();
    const outcome = await renameSession({
      cmux: unreadable.run,
      cwd: repo,
      env,
      sessionId: null,
      title: 'A real title',
    });
    const {exitCode, lines} = describeTitleOutcome(outcome);
    expect(exitCode).toBe(0);
    expect(
      lines.filter((line) => line.includes('workspace name')),
    ).toHaveLength(1);
  });
});

describe('j8q3e.5.3 F1: R is the newest record whose nameSet equals C', () => {
  // Sessions A and B share workspace WS_A and sync at once. B's line was
  // written first and A's last, but B's rename landed last: cmux shows B's
  // name, which is the OLDER line.
  const older = record({
    hisName: 'his name',
    nameSet: '[HOME-BASE] Session B (his name)',
    toolPart: '[HOME-BASE] Session B',
  });
  const newer = record({
    hisName: null,
    nameSet: '[HOME-BASE] Session A',
    toolPart: '[HOME-BASE] Session A',
  });

  test('the decision takes hisName from the matching older line (rule 2)', () => {
    expect(
      decideWorkspaceName({
        current: older.nameSet,
        records: [older, newer],
        toolPart: T,
      }),
    ).toEqual({
      hisName: 'his name',
      kind: 'rename',
      replacedName: null,
      rule: 'tools',
      target: `${T} (his name)`,
    });
  });

  test('--restore restores his name from the matching older line', async () => {
    const env = stateEnv();
    for (const line of [older, newer]) {
      expect(appendWorkspaceName(line, env)).toEqual({kind: 'ok'});
    }
    const cmux = fakeCmux([
      {id: WS_A, surfaces: ['s-a'], title: older.nameSet},
    ]);
    const done = await restoreWorkspaceNames({
      dryRun: false,
      env,
      run: cmux.run,
    });
    expect(done).toMatchObject({
      items: [{kind: 'restore', name: 'his name', result: 'done'}],
      kind: 'done',
    });
    expect(cmux.spaces[0]?.title).toBe('his name');
  });
});

describe('j8q3e.5.3 F2: C equal to T is always the tool’s (rule 0)', () => {
  const his = record({
    hisName: 'his',
    nameSet: '[HOME-BASE] Old title (his)',
    toolPart: '[HOME-BASE] Old title',
  });

  test('a record naming something else: no rename, one ownership line', () => {
    const decided = decideWorkspaceName({
      current: T,
      records: [his],
      toolPart: T,
    });
    expect(decided).toEqual({kind: 'record', name: T, rule: 'matchesToolPart'});
    expect(decided).not.toMatchObject({target: `${T} (${T})`});
  });

  test('a line already naming T: unchanged, and no further line', () => {
    expect(
      decideWorkspaceName({
        current: T,
        records: [record({}), his],
        toolPart: T,
      }),
    ).toEqual({kind: 'unchanged', name: T, rule: 'matchesToolPart'});
  });
});

describe('j8q3e.5.3 F3: the capture child names the workspace', () => {
  const unreadable = fakeCmux([], () => ({
    kind: 'failed',
    reason: 'no cmux',
    timedOut: false,
  }));

  /**
   * A titled session bead in a real beads repo, one prompt in its message log,
   * and the ~/Dev/threads side routed to a fake bd.
   */
  async function captureWorld(successor = false) {
    const w = world(true, successor);
    const fake = createFakeBd();
    const env = {...fake.env, ...w.env, JUSTIN_THREADS_REPO_DIR: fake.dir};
    await renameSession({
      cmux: unreadable.run,
      cwd: w.repo,
      env,
      sessionId: null,
      title: 'A real title',
    });
    runThreadCaptureHook({
      env,
      now: new Date('2026-10-16T09:01:00.000Z'),
      spawnApply: (): SpawnOutcome => ({kind: 'spawned', pid: null}),
      stdin: JSON.stringify({
        cwd: w.repo,
        hook_event_name: 'UserPromptSubmit',
        prompt: 'Build the thing',
        session_id: SESSION,
        transcript_path: join(w.repo, 'no-transcript.jsonl'),
      }),
    });
    return {env, repo: w.repo};
  }

  function apply(
    w: {env: Record<string, string | undefined>; repo: string},
    run: CmuxRunner,
    nameWorkspaces: boolean,
  ) {
    return applyCapture({
      autoCommit: false,
      cmux: run,
      cwd: w.repo,
      env: w.env,
      nameWorkspaces,
      sessionBeads: true,
      sessionId: SESSION,
    });
  }

  test('knob on: the outcome and the run record carry workspaceName', async () => {
    needBr();
    const w = await captureWorld();
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    const outcome = await apply(w, cmux.run, true);
    expect(outcome).toMatchObject({
      kind: 'ran',
      workspaceName: {kind: 'renamed', to: '[NAMED] A real title'},
    });
    expect(cmux.spaces[0]?.title).toBe('[NAMED] A real title');
    const line = captureRunRecord(SESSION, outcome, 5, new Date());
    expect(line.workspaceName).toMatchObject({kind: 'renamed'});
  });

  test('knob off: zero cmux calls, and no workspaceName in the run record', async () => {
    needBr();
    const w = await captureWorld();
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    const outcome = await apply(w, cmux.run, false);
    expect(outcome).toMatchObject({kind: 'ran', workspaceName: null});
    expect(cmux.calls).toEqual([]);
    expect(
      captureRunRecord(SESSION, outcome, 5, new Date()),
    ).not.toHaveProperty('workspaceName');
  });

  test('home-base-mbnjv.8 F3: tab titles on too, one session lookup per capture run', async () => {
    needBr();
    const w = await captureWorld(true);
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    const looked: string[] = [];
    const outcome = await applyCapture({
      autoCommit: false,
      cmux: cmux.run,
      cwd: w.repo,
      env: w.env,
      lookupSession: (input) => {
        looked.push(input.session);
        return lookupWorkspaceSession(input);
      },
      nameWorkspaces: true,
      sessionBeads: true,
      sessionId: SESSION,
    });
    // Both syncs ran on the one lookup: the workspace was named, and the tab
    // sync got past its knob and read the bead's labels (not a successor).
    expect(outcome).toMatchObject({
      kind: 'ran',
      tabTitle: {
        kind: 'skipped',
        reason:
          'not a successor (no continues: label) and no compaction counted (no compactions: label)',
      },
      workspaceName: {kind: 'renamed', to: '[NAMED] A real title'},
    });
    expect(looked).toEqual([SESSION]);
  });

  /**
   * home-base-ej8ag.5.2 I9: the session's main transcript, where the hook
   * payload names it (outside the search root, which holds none).
   */
  const transcriptOf = (w: {repo: string}) =>
    join(w.repo, '..', 'transcripts', `${SESSION}.jsonl`);
  const COMPACTED_AT = new Date('2026-10-16T10:00:00.000Z');

  test('home-base-ej8ag.5 I4: a counted compaction is reconciled before the names sync, and the workspace shows it', async () => {
    needBr();
    const w = await captureWorld();
    mainCompaction(w.env, SESSION, transcriptOf(w), COMPACTED_AT);
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    const outcome = await applyCapture({
      autoCommit: false,
      cmux: cmux.run,
      compactIteration: true,
      cwd: w.repo,
      env: w.env,
      nameWorkspaces: true,
      sessionBeads: true,
      sessionId: SESSION,
      transcriptPath: transcriptOf(w),
    });
    expect(outcome).toMatchObject({
      compactionIteration: {count: 1, kind: 'bumped', number: 1},
      kind: 'ran',
      workspaceName: {kind: 'renamed', to: '[NAMED][#1] A real title'},
    });
  });

  test('home-base-ej8ag.5.2 I9: a subagent-only compaction line renames nothing and is in the run record', async () => {
    needBr();
    const w = await captureWorld();
    // The 8da4d4e9 case: the parent's transcript holds no compaction, and
    // the subagent's boundary is in its own file under subagents/.
    plainTranscript(transcriptOf(w), new Date('2026-10-16T09:00:00.000Z'));
    subagentCompaction(
      w.env,
      join(w.repo, '..', 'transcripts-root'),
      SESSION,
      'a3c06a90dc54021ff',
      COMPACTED_AT,
    );
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    const outcome = await applyCapture({
      autoCommit: false,
      cmux: cmux.run,
      compactIteration: true,
      cwd: w.repo,
      env: w.env,
      nameWorkspaces: true,
      sessionBeads: true,
      sessionId: SESSION,
      transcriptPath: transcriptOf(w),
    });
    expect(outcome).toMatchObject({
      compactionIteration: {count: 0, kind: 'current', unbacked: 1},
      kind: 'ran',
      workspaceName: {kind: 'renamed', to: '[NAMED] A real title'},
    });
    expect(captureRunRecord(SESSION, outcome, 5, new Date())).toMatchObject({
      compactionIteration: {
        detail:
          '1 recorded compaction(s) are not in the main transcript, so they do not count',
        kind: 'current',
      },
    });
    const found = lookupWorkspaceSession({
      cwd: w.repo,
      env: w.env,
      session: SESSION,
    });
    if (found.kind !== 'found') throw new Error(found.reason);
    expect(
      found.session.labels.filter(
        (label) =>
          label.startsWith('handoff-number:') ||
          label.startsWith('compactions:'),
      ),
    ).toEqual([]);
  });

  test('home-base-ej8ag.5 I1: with nameWorkspaces off the compaction is still counted', async () => {
    needBr();
    const w = await captureWorld();
    mainCompaction(w.env, SESSION, transcriptOf(w), COMPACTED_AT);
    const outcome = await applyCapture({
      autoCommit: false,
      compactIteration: true,
      cwd: w.repo,
      env: w.env,
      nameWorkspaces: false,
      sessionBeads: true,
      sessionId: SESSION,
      transcriptPath: transcriptOf(w),
    });
    expect(outcome).toMatchObject({
      compactionIteration: {count: 1, kind: 'bumped', number: 1},
      kind: 'ran',
    });
    const found = lookupWorkspaceSession({
      cwd: w.repo,
      env: w.env,
      session: SESSION,
    });
    if (found.kind !== 'found') throw new Error(found.reason);
    expect(found.session.labels).toContain('handoff-number:1');
    expect(found.session.labels).toContain('compactions:1');
  });

  describe('home-base-6n7my.2 D5: the self-heal, before the names sync', () => {
    async function linkedWorld() {
      const w = await captureWorld();
      const found = lookupWorkspaceSession({
        cwd: w.repo,
        env: w.env,
        session: SESSION,
      });
      if (found.kind !== 'found') throw new Error(found.reason);
      const labelled = runBr(w.repo, [
        'update',
        found.session.beadId,
        '--add-label=continues:t-old',
      ]);
      if (!labelled.ok) throw new Error(labelled.reason ?? 'br update failed');
      return w;
    }

    const heal = (
      w: {env: Record<string, string | undefined>; repo: string},
      run: CmuxRunner,
      handoffNumberReaders: ChainReaders,
    ) =>
      applyCapture({
        autoCommit: false,
        cmux: run,
        cwd: w.repo,
        env: w.env,
        handoffNumberReaders,
        nameWorkspaces: true,
        sessionBeads: true,
        sessionId: SESSION,
      });

    test('it stamps the number, and this same capture names the workspace with it', async () => {
      needBr();
      const w = await linkedWorld();
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await heal(w, cmux.run, {
        readLog: () => ({kind: 'missing', path: '/x'}),
        showBead: () => ({kind: 'found', labels: ['handoff-number:4']}),
      });
      expect(outcome).toMatchObject({
        handoffNumber: {kind: 'stamped', number: 5},
        kind: 'ran',
        workspaceName: {kind: 'renamed', to: '[NAMED][#5] A real title'},
      });
      expect(
        captureRunRecord(SESSION, outcome, 5, new Date()).handoffNumber,
      ).toMatchObject({kind: 'stamped'});
    });

    test('a reader that throws never stops the capture: the name shows [#?]', async () => {
      needBr();
      const w = await linkedWorld();
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await heal(w, cmux.run, {
        readLog: () => {
          throw new Error('log exploded');
        },
        showBead: () => {
          throw new Error('br exploded');
        },
      });
      expect(outcome).toMatchObject({
        handoffNumber: {kind: 'unknown'},
        kind: 'ran',
        workspaceName: {kind: 'renamed', to: '[NAMED][#?] A real title'},
      });
      expect(outcome.kind === 'ran' ? outcome.passes : 0).toBeGreaterThan(0);
    });
  });

  // home-base-l2ejg.11 (D5 of home-base-l2ejg.3): the capture names the chain.
  describe('chain names: the capture self-heal', () => {
    const name = (
      w: {env: Record<string, string | undefined>; repo: string},
      run: CmuxRunner,
      options: {chainNamer?: ChainNamer; chainNames: boolean},
    ) =>
      applyCapture({
        autoCommit: false,
        cmux: run,
        cwd: w.repo,
        env: w.env,
        nameWorkspaces: true,
        sessionBeads: true,
        sessionId: SESSION,
        ...options,
      });

    const sessionBead = (w: {
      env: Record<string, string | undefined>;
      repo: string;
    }) => {
      const found = lookupWorkspaceSession({
        cwd: w.repo,
        env: w.env,
        session: SESSION,
      });
      if (found.kind !== 'found') throw new Error(found.reason);
      return found.session;
    };
    const chainLabels = (w: {
      env: Record<string, string | undefined>;
      repo: string;
    }) => sessionBead(w).labels.filter((label) => label.startsWith('chain:'));

    test('a first session is named from the registry, and this same capture names the workspace with it', async () => {
      needBr();
      const w = await captureWorld();
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await name(w, cmux.run, {chainNames: true});
      expect(outcome).toMatchObject({chainName: {kind: 'named'}, kind: 'ran'});
      const given =
        outcome.kind === 'ran' && outcome.chainName?.kind === 'named'
          ? outcome.chainName.name
          : null;
      // A pool name is one or more capitalised words (PinkTail): home-base-npdie.
      expect(given).toMatch(/^(?:[A-Z][a-z]+)+$/u);
      expect(chainLabels(w)).toEqual([`chain:${given ?? ''}`]);
      expect(outcome).toMatchObject({
        workspaceName: {
          kind: 'renamed',
          to: `[NAMED][${given ?? ''}] A real title`,
        },
      });
      // The registry holds the one line, for this bead as the chain's root.
      const lines = readFileSync(chainNamesPath(w.env), 'utf8')
        .trim()
        .split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
        name: given,
        root: sessionBead(w).beadId,
      });
      // The next prompt finds it named: nothing is written again.
      const again = await name(w, cmux.run, {chainNames: true});
      expect(again).toMatchObject({chainName: {kind: 'current'}});
      expect(
        captureRunRecord(SESSION, again, 5, new Date()).chainName,
      ).toBeUndefined();
      expect(
        readFileSync(chainNamesPath(w.env), 'utf8').trim().split('\n'),
      ).toHaveLength(1);
    });

    // home-base-9fp8c.2 AC2: the session `thread spawn` started carries the
    // reservation id in its environment, and its capture claims that name.
    test('a spawned session claims the name reserved for it, and every reader gives its bead that name', async () => {
      needBr();
      const w = await captureWorld();
      const id = '20261128T210405Z-5ba3f00d';
      const reserved = reserveChainName({env: w.env, id});
      if (reserved.kind !== 'reserved') throw new Error(reserved.reason);
      const text = chainNameText(reserved.name);
      const spawned = {
        env: {...w.env, [CHAIN_NAME_RESERVATION_ENV]: id},
        repo: w.repo,
      };
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await name(spawned, cmux.run, {chainNames: true});
      expect(outcome).toMatchObject({
        chainName: {kind: 'named', name: text},
        kind: 'ran',
        workspaceName: {kind: 'renamed', to: `[NAMED][${text}] A real title`},
      });
      const beadId = sessionBead(w).beadId;
      expect(chainLabels(w)).toEqual([chainNameLabel(reserved.name)]);
      // The run record in capture.jsonl says it was the reservation's name.
      const claimRecord = captureRunRecord(SESSION, outcome, 5, new Date());
      expect(claimRecord.chainName).toMatchObject({kind: 'named'});
      expect(JSON.stringify(claimRecord.chainName)).toContain(
        `claimed reservation ${id}`,
      );
      // Every root -> name reader gives the bead that name.
      expect(chainNameForRoot({env: w.env, root: beadId})).toEqual({
        kind: 'found',
        name: reserved.name,
      });
      expect(registryChainNamer(w.env).nameFor(beadId)).toEqual({
        kind: 'found',
        name: reserved.name,
      });
      expect(
        registryChainNamer(w.env, {assign: false}).nameFor(beadId),
      ).toEqual({kind: 'found', name: reserved.name});
      expect(registryChainNames(w.env)(beadId)).toBe(text);
      expect(
        sessionMarksOf(sessionBead(w).labels, {chainNames: true}).chain,
      ).toBe(text);
      // And it is never handed out again, whatever the random source says.
      const read = readChainNames(w.env);
      if (read.kind !== 'read') throw new Error(read.reason);
      for (let step = 0; step < 400; step += 1) {
        const picked = pickChainName(
          read.entries,
          CHAIN_NAME_POOL,
          () => step / 400,
        );
        expect(chainNameText(picked)).not.toBe(text);
      }
      // A later prompt finds it named: nothing is written again.
      const again = await name(spawned, cmux.run, {chainNames: true});
      expect(again).toMatchObject({chainName: {kind: 'current'}});
    });

    test('a reservation id the registry does not hold: an ordinary name, and the run record says why', async () => {
      needBr();
      const w = await captureWorld();
      const spawned = {
        env: {
          ...w.env,
          [CHAIN_NAME_RESERVATION_ENV]: '20261128T210405Z-00000000',
        },
        repo: w.repo,
      };
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await name(spawned, cmux.run, {chainNames: true});
      expect(outcome).toMatchObject({chainName: {kind: 'named'}, kind: 'ran'});
      const given =
        outcome.kind === 'ran' && outcome.chainName?.kind === 'named'
          ? outcome.chainName.name
          : null;
      // A pool name is one or more capitalised words (PinkTail): home-base-npdie.
      expect(given).toMatch(/^(?:[A-Z][a-z]+)+$/u);
      expect(chainLabels(w)).toEqual([`chain:${given ?? ''}`]);
      const runRecord = captureRunRecord(SESSION, outcome, 5, new Date());
      expect(runRecord.chainName).toMatchObject({kind: 'named'});
      expect(JSON.stringify(runRecord.chainName)).toContain(
        'reservation 20261128T210405Z-00000000 not used, so an ordinary pick: the registry holds no reservation 20261128T210405Z-00000000',
      );
    });

    // home-base-9fp8c.6: the capture files a spawned session's bead with the
    // reserved name on it, so a reader in the window before the chain-name
    // step never names the bead's root otherwise.
    describe('the reserved name at birth', () => {
      const S2 = '5e551011-aaaa-4bbb-8ccc-0123456789cd';
      const capture = (
        w: {env: Record<string, string | undefined>; repo: string},
        sessionId: string,
        extra: {
          lookupSession?: Parameters<typeof applyCapture>[0]['lookupSession'];
        } = {},
      ) =>
        applyCapture({
          autoCommit: false,
          chainNames: true,
          cmux: fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]).run,
          cwd: w.repo,
          env: {...w.env, CLAUDE_CODE_SESSION_ID: sessionId},
          nameWorkspaces: true,
          sessionBeads: true,
          sessionId,
          ...extra,
        });
      const beadOf = (
        w: {env: Record<string, string | undefined>; repo: string},
        sessionId: string,
      ) => {
        const found = lookupWorkspaceSession({
          cwd: w.repo,
          env: w.env,
          session: sessionId,
        });
        if (found.kind !== 'found') throw new Error(found.reason);
        return {db: found.db ?? null, ...found.session};
      };
      const chainLabelsOf = (
        w: {env: Record<string, string | undefined>; repo: string},
        sessionId: string,
      ) =>
        beadOf(w, sessionId).labels.filter((label) =>
          label.startsWith('chain:'),
        );
      const entries = (env: Record<string, string | undefined>) => {
        const read = readChainNames(env);
        if (read.kind !== 'read') throw new Error(read.reason);
        return read.entries;
      };
      /** A world whose registry holds one reservation, and its env. */
      const spawnedWorld = (id: string, sessions: readonly string[]) => {
        const w = unfiledWorld(sessions);
        const reserved = reserveChainName({env: w.env, id});
        if (reserved.kind !== 'reserved') throw new Error(reserved.reason);
        return {
          reservedName: reserved.name,
          text: chainNameText(reserved.name),
          w: {env: {...w.env, [CHAIN_NAME_RESERVATION_ENV]: id}, repo: w.repo},
        };
      };

      test('a reader that hands out names between the bead`s creation and the naming step: the bead still ends with the reserved name', async () => {
        needBr();
        const id = '20261128T210405Z-b1a7b1a7';
        const {reservedName, text, w} = spawnedWorld(id, [SESSION]);
        // The inbox's and the dashboard's reader, run in the window: the
        // session lookup comes after the create and before healChainName. It
        // asks the registry, which hands out a name, for a bead with no
        // chain: label (withRegistryName in handoff-marks.ts).
        const seen: (null | string | undefined)[] = [];
        const outcome = await capture(w, SESSION, {
          lookupSession: (input) => {
            const found = lookupWorkspaceSession(input);
            if (found.kind === 'found') {
              const bead = {
                id: found.session.beadId,
                labels: found.session.labels,
              };
              const readers = inboxChainReaders({
                beads: new Map([
                  [bead.id, {labels: bead.labels, title: found.session.title}],
                ]),
                env: w.env,
                exportIndexes: new Map(),
                logs: new Map(),
              });
              seen.push(
                walkedSessionMarks(bead, readers, {
                  chainNames: true,
                  namer: registryChainNamer(w.env),
                }).chain,
              );
            }
            return found;
          },
        });
        expect(outcome).toMatchObject({
          kind: 'ran',
          sessionBead: {kind: 'created'},
        });
        // The end state: the bead carries the reserved name, and only it.
        expect(chainLabelsOf(w, SESSION)).toEqual([
          chainNameLabel(reservedName),
        ]);
        const beadId = beadOf(w, SESSION).beadId;
        expect(chainNameForRoot({env: w.env, root: beadId})).toEqual({
          kind: 'found',
          name: reservedName,
        });
        // The reader in the window saw the name, so it handed out none.
        expect(seen).toEqual([text]);
        expect(
          entries(w.env).filter((entry) => entry.root === beadId),
        ).toMatchObject([{claims: id, name: reservedName}]);
        // Every root -> name reader, and the name -> root lookup.
        expect(registryChainNames(w.env)(beadId)).toBe(text);
        expect(
          registryChainNamer(w.env, {assign: false}).nameFor(beadId),
        ).toEqual({kind: 'found', name: reservedName});
        expect(chainEntryNamed(entries(w.env), text)).toMatchObject({
          root: beadId,
        });
        // Nothing was left for the chain-name step to do.
        expect(outcome).toMatchObject({chainName: {kind: 'current'}});
        // The run record says where the name came from.
        const runRecord = captureRunRecord(SESSION, outcome, 5, new Date());
        expect(JSON.stringify(runRecord.sessionBead)).toContain(
          `chain name ${text} labelled at birth: claimed reservation ${id}`,
        );
        expect(runRecord.chainName).toBeUndefined();
      });

      test('a /clear at birth: the second session gets an ordinary name and why, and the first keeps its own', async () => {
        needBr();
        const id = '20261128T210405Z-c1ea7c1e';
        const {reservedName, text, w} = spawnedWorld(id, [SESSION, S2]);
        await capture(w, SESSION);
        expect(chainLabelsOf(w, SESSION)).toEqual([
          chainNameLabel(reservedName),
        ]);
        const first = beadOf(w, SESSION).beadId;
        const second = await capture(w, S2);
        const labels = chainLabelsOf(w, S2);
        expect(labels).toHaveLength(1);
        expect(labels[0]).not.toBe(chainNameLabel(reservedName));
        const runRecord = JSON.stringify(
          captureRunRecord(S2, second, 5, new Date()),
        );
        expect(runRecord).toContain(
          `reservation ${id} not claimed at birth, so the bead is filed without a chain name and the capture's chain-name step decides: reservation ${id} (${text}) was already claimed by ${first}`,
        );
        expect(runRecord).toContain(
          `reservation ${id} not used, so an ordinary pick: reservation ${id} (${text}) was already claimed by ${first}`,
        );
        expect(chainLabelsOf(w, SESSION)).toEqual([
          chainNameLabel(reservedName),
        ]);
        expect(chainEntryNamed(entries(w.env), text)).toMatchObject({
          root: first,
        });
      });

      test('a claim line that cannot be appended after the label: the bead keeps the name, the claim stays exclusive, and the chain-name step appends it', () => {
        needBr();
        const id = '20261128T210405Z-a99e2d00';
        const {reservedName, text, w} = spawnedWorld(id, [SESSION]);
        const lock = join(
          w.env.JUSTIN_THREADS_STATE_DIR ?? '',
          'chain-names.lock',
        );
        const filed = ensureSessionBead({
          birth: () =>
            chainNameBirth({
              // Held by this live process: takeLock waits about 1 s, then fails.
              beforeClaim: () => writeFileSync(lock, String(process.pid)),
              env: w.env,
              sessionId: SESSION,
            }),
          cwd: w.repo,
          env: w.env,
          firstPrompt: {at: '2026-10-16T09:00:00.000Z', text: 'Build it'},
          now: new Date('2026-10-16T09:00:01.000Z'),
          sessionId: SESSION,
        });
        expect(filed.kind).toBe('created');
        expect(filed.detail).toContain(
          `chain name ${text} labelled at birth from reservation ${id}, but its claim line was NOT appended:`,
        );
        expect(filed.detail).toContain('stayed held');
        rmSync(lock, {force: true});
        const bead = beadOf(w, SESSION);
        // The state it leaves: the label, the hold, no line for the bead.
        expect(chainLabelsOf(w, SESSION)).toEqual([
          chainNameLabel(reservedName),
        ]);
        expect(
          entries(w.env).filter((entry) => entry.root === bead.beadId),
        ).toEqual([]);
        expect(chainEntryNamed(entries(w.env), text)).toBeNull();
        expect(
          holdChainNameReservation({
            env: w.env,
            reservation: id,
            sessionId: S2,
          }),
        ).toMatchObject({kind: 'not'});
        // The chain-name step of the same capture run appends the claim line.
        const healed = healChainName({
          beadId: bead.beadId,
          db: bead.db,
          enabled: true,
          env: w.env,
          labels: bead.labels,
          sessionId: SESSION,
        });
        expect(healed).toMatchObject({kind: 'named', name: text});
        expect(healed.kind === 'named' ? healed.detail : '').toContain(
          `already labelled ${chainNameLabel(reservedName)}; the registry line for it was appended now`,
        );
        expect(chainEntryNamed(entries(w.env), text)).toMatchObject({
          root: bead.beadId,
        });
        expect(chainNameForRoot({env: w.env, root: bead.beadId})).toEqual({
          kind: 'found',
          name: reservedName,
        });
        expect(chainLabelsOf(w, SESSION)).toEqual([
          chainNameLabel(reservedName),
        ]);
      });

      test('a registry that cannot be read at birth: the bead is filed without a name, and the record says why', async () => {
        needBr();
        const id = '20261128T210405Z-0dd0dd00';
        const {w} = spawnedWorld(id, [SESSION]);
        rmSync(chainNamesPath(w.env), {force: true});
        mkdirSync(chainNamesPath(w.env), {recursive: true});
        const outcome = await capture(w, SESSION);
        expect(outcome).toMatchObject({
          chainName: {kind: 'failed'},
          kind: 'ran',
          sessionBead: {kind: 'created'},
        });
        expect(chainLabelsOf(w, SESSION)).toEqual([]);
        expect(JSON.stringify(outcome)).toContain(
          `reservation ${id} not claimed at birth, so the bead is filed without a chain name`,
        );
      });

      test('a successor claims nothing at birth: its name is its chain`s', () => {
        const birth = chainNameBirth({
          env: {
            [CHAIN_NAME_RESERVATION_ENV]: '20261128T210405Z-5ucce550',
            JUSTIN_SDK_CONTINUES: 't-old',
            JUSTIN_THREADS_STATE_DIR: '/nonexistent/never-read',
          },
          sessionId: SESSION,
        });
        expect(birth.labels).toEqual([]);
        expect(birth.note).toContain('JUSTIN_SDK_CONTINUES marks a successor');
        // No reservation: nothing added, nothing said.
        expect(
          chainNameBirth({
            env: {JUSTIN_THREADS_STATE_DIR: '/nonexistent/never-read'},
            sessionId: SESSION,
          }),
        ).toMatchObject({labels: [], note: null, unfiledNote: null});
      });
    });

    test('a registry that cannot be read never stops the capture: the session stays unnamed', async () => {
      needBr();
      const w = await captureWorld();
      // A directory where the file should be: every read fails with EISDIR.
      mkdirSync(chainNamesPath(w.env), {recursive: true});
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await name(w, cmux.run, {chainNames: true});
      expect(outcome).toMatchObject({
        chainName: {kind: 'failed'},
        kind: 'ran',
        workspaceName: {kind: 'renamed', to: '[NAMED] A real title'},
      });
      expect(outcome.kind === 'ran' ? outcome.passes : 0).toBeGreaterThan(0);
      expect(chainLabels(w)).toEqual([]);
      expect(
        captureRunRecord(SESSION, outcome, 5, new Date()).chainName,
      ).toMatchObject({kind: 'failed'});
    });

    test('a registry that throws never stops the capture either', async () => {
      needBr();
      const w = await captureWorld();
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await name(w, cmux.run, {
        chainNamer: {
          nameFor: () => {
            throw new Error('registry exploded');
          },
        },
        chainNames: true,
      });
      expect(outcome).toMatchObject({
        chainName: {kind: 'failed'},
        kind: 'ran',
        workspaceName: {kind: 'renamed', to: '[NAMED] A real title'},
      });
      expect(outcome.kind === 'ran' ? outcome.passes : 0).toBeGreaterThan(0);
      expect(chainLabels(w)).toEqual([]);
    });

    test('the knob off: no name is handed out or written, and the name is as before', async () => {
      needBr();
      const w = await captureWorld();
      const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
      const outcome = await name(w, cmux.run, {
        chainNamer: {
          nameFor: () => {
            throw new Error('the knob is off: the namer must not be asked');
          },
        },
        chainNames: false,
      });
      expect(outcome).toMatchObject({
        kind: 'ran',
        workspaceName: {kind: 'renamed', to: '[NAMED] A real title'},
      });
      expect(outcome).not.toHaveProperty('chainName');
      expect(chainLabels(w)).toEqual([]);
      expect(existsSync(chainNamesPath(w.env))).toBe(false);
    });
  });

  test('a throwing sync is recorded as failed and the capture still applies', async () => {
    needBr();
    const w = await captureWorld();
    const throwing: CmuxRunner = () => {
      throw new Error('cmux exploded');
    };
    const outcome = await apply(w, throwing, true);
    expect(outcome).toMatchObject({
      kind: 'ran',
      sessionBead: {kind: 'exists'},
      workspaceName: {kind: 'failed', reason: 'threw: cmux exploded'},
    });
    expect(captureRunRecord(SESSION, outcome, 5, new Date())).toMatchObject({
      workspaceName: {kind: 'failed'},
    });
  });
});

describe('j8q3e.5.3 F4: thread workspace-name against a fake cmux', () => {
  const unreadable = fakeCmux([], () => ({
    kind: 'failed',
    reason: 'no cmux',
    timedOut: false,
  }));

  /** A titled session (no auto-title) whose surface is in WS_A. */
  async function titled(nameWorkspaces: boolean) {
    const w = world(nameWorkspaces);
    await renameSession({
      cmux: unreadable.run,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
      title: 'A real title',
    });
    return w;
  }

  function cli(
    w: {env: Record<string, string | undefined>; repo: string},
    run: CmuxRunner,
    flags: {dryRun?: boolean; restore?: boolean} = {},
  ): Promise<number> {
    return runThreadWorkspaceName({
      cwd: w.repo,
      dryRun: flags.dryRun ?? false,
      env: w.env,
      restore: flags.restore ?? false,
      run,
      session: null,
      sleep: () => Promise.resolve(),
      workspace: null,
    });
  }

  test('knob off without --dry-run: exit 1 and zero cmux calls', async () => {
    needBr();
    const w = await titled(false);
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: null}]);
    expect(await cli(w, cmux.run)).toBe(1);
    expect(cmux.calls).toEqual([]);
  });

  test('--dry-run (knob off) reads cmux and makes no rename or clear-name call', async () => {
    needBr();
    const w = await titled(false);
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: 'his'}]);
    expect(await cli(w, cmux.run, {dryRun: true})).toBe(0);
    expect(cmux.calls.length).toBeGreaterThan(0);
    expect(renames(cmux.calls)).toEqual([]);
    expect(cmux.spaces[0]?.title).toBe('his');
    expect(recordLines(w.env)).toEqual([]);
  });

  test('--restore --dry-run makes no rename or clear-name call', async () => {
    const env = stateEnv();
    appendWorkspaceName(record({hisName: 'his', nameSet: `${T} (his)`}), env);
    const cmux = fakeCmux([{id: WS_A, surfaces: ['s-a'], title: `${T} (his)`}]);
    const code = await cli({env, repo: sandbox().path}, cmux.run, {
      dryRun: true,
      restore: true,
    });
    expect(code).toBe(0);
    expect(renames(cmux.calls)).toEqual([]);
    expect(cmux.spaces[0]?.title).toBe(`${T} (his)`);
  });

  test('a readback that never matches exits 1', async () => {
    needBr();
    const w = await titled(true);
    // cmux accepts the rename but keeps the old name.
    const cmux = fakeCmux(
      [{id: WS_A, surfaces: [SURFACE], title: null}],
      (args) => (args[0] === 'rename-workspace' ? ok('OK') : null),
    );
    expect(await cli(w, cmux.run)).toBe(1);
    expect(renames(cmux.calls)).toHaveLength(1);
    expect(cmux.spaces[0]?.title).toBeNull();
  });
});

describe('home-base-bomy5.7.1: the short project tag', () => {
  test('a recorded "[HOME-BASE] X (his name)" is renamed to "[HOME] X (his name)" on the next sync', async () => {
    const env = stateEnv();
    const path = workspaceNamesPath(env);
    mkdirSync(join(path, '..'), {recursive: true});
    const old = `${T} (his name)`;
    writeFileSync(
      path,
      `${JSON.stringify(
        record({hisName: 'his name', nameSet: old, surfaceId: SURFACE}),
      )}\n`,
    );
    const cmux = fakeCmux([{id: WS_A, surfaces: [SURFACE], title: old}]);
    const outcome = await syncWorkspaceName({
      enabled: true,
      env,
      run: cmux.run,
      session: session({repoTag: 'HOME'}),
    });
    expect(outcome).toMatchObject({
      kind: 'renamed',
      rule: 'tools',
      to: '[HOME] Fix the login bug (his name)',
    });
    expect(renames(cmux.calls)).toEqual([
      [
        'rename-workspace',
        '--workspace',
        WS_A,
        '--',
        '[HOME] Fix the login bug (his name)',
      ],
    ]);
  });

  test("the session looked up for a sync carries its checkout's tag: declared, absent, invalid", () => {
    needBr();
    for (const [config, want] of [
      [{projectTag: 'NM'}, 'NM'],
      [null, 'NAMED'],
      [{projectTag: 'nm'}, 'NAMED'],
    ] as const) {
      const {env, repo} = world();
      if (config != null) {
        writeFileSync(
          join(repo, 'justin-sdk.config.json'),
          JSON.stringify(config),
        );
      }
      const lookup = lookupWorkspaceSession({cwd: repo, env, session: SESSION});
      if (lookup.kind !== 'found') throw new Error(lookup.reason);
      expect({config, tag: lookup.session.repoTag}).toEqual({
        config,
        tag: want,
      });
      expect(lookup.session.repo).toBe('named');
    }
  });
});

// ---------------------------------------------------------------------------
// home-base-ys9t7.9.1: the title as a summary, and naming bugs B1-B4
// ---------------------------------------------------------------------------

const OLD_PANE = '◐ Shortcuts helper app survey';

/** The session bead, its requests, and a minimal model for whatToMark. */
function titleModel(repo: string): {
  model: SessionModel;
  sessionBead: TreeIssue;
} {
  const target = {db: join(repo, '.beads', 'beads.db'), env: {}};
  const all = brList(target, {all: true, labels: [`sid:${SESSION}`]});
  if (all.kind !== 'ok') throw new Error('br list failed');
  const tree = (issue: (typeof all.issues)[number]): TreeIssue => ({
    ...issue,
    beadsDir: join(repo, '.beads'),
    parentIds: [],
  });
  const sessionIssue = all.issues.find((issue) =>
    issue.labels.includes('session'),
  );
  if (sessionIssue == null) throw new Error('no session bead');
  const sessionBead = tree(sessionIssue);
  const requests = all.issues
    .filter((issue) => issue.labels.includes('request'))
    .map((issue) => ({children: [], questions: [], request: tree(issue)}));
  const model = {
    beads: {problems: [], questions: [], requests, session: sessionBead},
    git: {
      commits: {ok: false, reason: 'not read here'},
      uncommitted: {ok: false, reason: 'not read here'},
    },
    log: {kind: 'missing'},
  } as unknown as SessionModel;
  return {model, sessionBead};
}

const WORKING: SessionStatus = {
  helpers: 0,
  kind: 'working',
  lastRecordAt: '2026-10-30T00:00:00.000Z',
};
const NO_CREATED = {
  ok: true as const,
  value: {found: [], missing: [], notCreatedThen: []},
};

/** What to mark, without the git items this minimal model cannot feed. */
function titleMarks(repo: string, titleSummary: boolean): MarkItem[] {
  const {model} = titleModel(repo);
  return whatToMark(model, WORKING, NO_CREATED, {titleSummary}).filter(
    (mark) => !(mark.kind === 'unchecked' && mark.what.includes('commits')),
  );
}

/** Wait until the clock is past the session's title-set time (whole seconds). */
async function pastTitleSet(repo: string): Promise<void> {
  const label = titleModel(repo).sessionBead.labels.find((entry) =>
    entry.startsWith('title-set:'),
  );
  if (label == null) throw new Error('no title-set label');
  const at = Date.parse(label.slice('title-set:'.length));
  while (Date.now() <= at + 20) await Bun.sleep(50);
}

async function file(
  w: {env: Record<string, string | undefined>; repo: string},
  title: string,
  extra: {continues?: string} = {},
) {
  const outcome = await fileRequest({
    bead: null,
    cmux: fakeCmux([], () => ({
      kind: 'failed',
      reason: 'no cmux',
      timedOut: false,
    })).run,
    continues: extra.continues ?? null,
    cwd: w.repo,
    doneWhen: null,
    env: w.env,
    here: false,
    sessionId: null,
    title,
  });
  expect(outcome).toMatchObject({kind: 'filed'});
}

describe('home-base-ys9t7.9.1 item 1: the refresh prompt', () => {
  test('(a) a request filed after the title was last set: shown, listing it', async () => {
    needBr();
    const w = world(true, false, true);
    await file(w, 'Build the shortcut helper app');
    await renameSession({
      cmux: fakeCmux([], () => ({
        kind: 'failed',
        reason: 'no cmux',
        timedOut: false,
      })).run,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
      title: 'Build shortcut helper app',
    });
    // The time is kept to the second, rounded up: the next request is filed
    // once the clock is past it.
    await pastTitleSet(w.repo);
    await file(w, 'Make it installable via a link');
    const marks = titleMarks(w.repo, true);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({
      continues: null,
      kind: 'titleSummary',
      title: 'Build shortcut helper app',
      why: 'filedSince',
    });
    const item = marks[0] as Extract<MarkItem, {kind: 'titleSummary'}>;
    expect(item.since.map((request) => request.title)).toEqual([
      'Make it installable via a link',
    ]);
    const view = markLine(item);
    expect(view.code).toContain('thread title');
    expect(view.text).toContain('"Make it installable via a link"');
    expect(view.text).toContain(TITLE_SUMMARY_EXAMPLE);
    expect(view.text).not.toContain('extend');
  });

  test('(b) right after thread title: not shown', async () => {
    needBr();
    const w = world(true, false, true);
    await file(w, 'Build the shortcut helper app');
    await file(w, 'Make it installable via a link');
    await renameSession({
      cmux: fakeCmux([], () => ({
        kind: 'failed',
        reason: 'no cmux',
        timedOut: false,
      })).run,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
      title: 'Build shortcut helper app; make installable via link',
    });
    const {sessionBead} = titleModel(w.repo);
    expect(
      sessionBead.labels.filter((label) => label.startsWith('title-set:')),
    ).toHaveLength(1);
    expect(titleMarks(w.repo, true)).toEqual([]);
  });

  test('(c) a single request’s auto-title with two requests and no title-set record: shown', async () => {
    needBr();
    // Knob off while filing: the titles are set the old way, unrecorded.
    const w = world(true, false, false);
    await file(w, 'Build the shortcut helper app');
    await file(w, 'Make it installable via a link');
    const {sessionBead} = titleModel(w.repo);
    expect(sessionBead.title).toBe('Build the shortcut helper app');
    expect(
      sessionBead.labels.some((label) => label.startsWith('title-set:')),
    ).toBe(false);
    const marks = titleMarks(w.repo, true);
    expect(marks).toMatchObject([
      {kind: 'titleSummary', requestCount: 2, why: 'unrecorded'},
    ]);
  });

  test('(d) knob off: the old autoTitle item exactly, and no title-set label', async () => {
    needBr();
    const w = world(true, false, false);
    const {sessionBead: before} = titleModel(w.repo);
    expect(titleMarks(w.repo, false)).toEqual([
      {
        kind: 'autoTitle',
        sessionBeadId: before.id,
        title: 'Build the thing',
      },
    ]);
    await file(w, 'Build the shortcut helper app');
    await file(w, 'Make it installable via a link');
    const {sessionBead} = titleModel(w.repo);
    expect(
      sessionBead.labels.some((label) => label.startsWith('title-set:')),
    ).toBe(false);
    expect(titleMarks(w.repo, false)).toEqual([]);
  });

  test('knob on, still auto-titled: the summary item replaces autoTitle', () => {
    needBr();
    const w = world(true, false, true);
    expect(titleMarks(w.repo, true)).toMatchObject([
      {kind: 'titleSummary', why: 'autoTitle'},
    ]);
  });
});

describe('home-base-ys9t7.9.1 item 2: a successor extends the chain’s summary', () => {
  test('the inherited title is recorded, the prompt says extend, and the workspace follows the refresh', async () => {
    needBr();
    const w = world(true, false, true);
    // The predecessor: another session bead in the same DB, already titled.
    const OLD_SESSION = '0ld5e551-aaaa-4bbb-8ccc-0123456789ab';
    const old = ensureSessionBead({
      cwd: w.repo,
      env: {...w.env, CLAUDE_CODE_SESSION_ID: OLD_SESSION},
      firstPrompt: {at: '2026-10-16T08:00:00.000Z', text: 'old first line'},
      now: new Date('2026-10-16T08:00:01.000Z'),
      sessionId: OLD_SESSION,
    });
    if (old.kind !== 'created') throw new Error(old.kind);
    const titled = runBr(w.repo, [
      'update',
      old.beadId,
      '--title=Build shortcut helper app',
      '--remove-label=auto-title',
    ]);
    expect(titled.ok).toBe(true);
    // The successor links (link only), inheriting the title.
    const linked = await fileRequest({
      bead: null,
      cmux: fakeCmux([], () => ({
        kind: 'failed',
        reason: 'no cmux',
        timedOut: false,
      })).run,
      continues: old.beadId,
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      sessionId: null,
      title: null,
    });
    expect(linked).toMatchObject({
      kind: 'handoffPickup',
      pickup: {kind: 'picked-up'},
    });
    const inherited = titleModel(w.repo).sessionBead;
    expect(inherited.title).toBe('Build shortcut helper app');
    expect(
      inherited.labels.some((label) => label.startsWith('title-set:')),
    ).toBe(true);
    await pastTitleSet(w.repo);
    await file(w, 'Iterate on the inspect utility');
    const marks = titleMarks(w.repo, true);
    expect(marks).toMatchObject([
      {continues: old.beadId, kind: 'titleSummary', why: 'filedSince'},
    ]);
    const [first] = marks;
    if (first == null) throw new Error('no mark');
    const text = markLine(first).text;
    expect(text).toContain(
      `This session continues ${old.beadId}: extend the summary it inherited rather than replace it.`,
    );
    expect(text).toContain('and the sessions it continues');

    // The refresh, then the dry-run naming: the workspace the predecessor
    // named (its pane gone) follows the successor's new title.
    await renameSession({
      cmux: fakeCmux([], () => ({
        kind: 'failed',
        reason: 'no cmux',
        timedOut: false,
      })).run,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
      title: 'Build shortcut helper app; iterate on inspect utility',
    });
    expect(titleMarks(w.repo, true)).toEqual([]);
    const state = stateEnv();
    appendWorkspaceName(
      record({
        beadId: old.beadId,
        nameSet: '[NAMED] Build shortcut helper app',
        surfaceId: 'GONE-SURFACE',
        toolPart: '[NAMED] Build shortcut helper app',
      }),
      state,
    );
    const lookup = lookupWorkspaceSession({
      cwd: w.repo,
      env: w.env,
      session: SESSION,
    });
    if (lookup.kind !== 'found') throw new Error(lookup.reason);
    const cmux = fakeCmux([
      {
        id: WS_A,
        surfaces: [SURFACE],
        title: '[NAMED] Build shortcut helper app',
      },
    ]);
    const outcome = await syncWorkspaceName({
      dryRun: true,
      enabled: true,
      env: state,
      run: cmux.run,
      session: lookup.session,
    });
    // [#?]: the predecessor here has no message log, so its number is unknown.
    expect(outcome).toMatchObject({
      kind: 'wouldRename',
      to: '[NAMED][#?] Build shortcut helper app; iterate on inspect utility',
    });
    expect(renames(cmux.calls)).toEqual([]);
    // Many real br calls: it passed bun's 5 s default alone and timed out at 5.1 s in the 2026-11-28 release run, at a load average near 100. The suite timeout of `bun run test` covers it now, so it has no timeout of its own (home-base-2lwge D3).
  });
});

describe('home-base-ys9t7.9.1 B1: every Claude Code pane glyph is a generated name', () => {
  for (const glyph of CLAUDE_PANE_GLYPHS) {
    test(`a name starting with ${glyph} lands in replacedName (rule 3)`, () => {
      const current = `${glyph} Shortcuts helper app survey`;
      expect(decideWorkspaceName({current, records: [], toolPart: T})).toEqual({
        hisName: null,
        kind: 'rename',
        replacedName: current,
        rule: 'generated',
        target: T,
      });
    });
  }

  test('a name he typed is still his (rule 4)', () => {
    expect(
      decideWorkspaceName({current: 'Shortcuts', records: [], toolPart: T}),
    ).toMatchObject({hisName: 'Shortcuts', rule: 'his'});
  });
});

describe('home-base-ys9t7.9.1 B2: a misread "his" name is demoted', () => {
  test('a recorded hisName starting with a glyph moves to replacedName on the next rename', () => {
    const misread = record({
      beadId: 'home-base-nro7d',
      hisName: OLD_PANE,
      nameSet: `[HOME] Picking up a handed-off session (${OLD_PANE})`,
      toolPart: '[HOME] Picking up a handed-off session',
    });
    expect(
      decideWorkspaceName({
        current: misread.nameSet,
        records: [misread],
        toolPart: T,
      }),
    ).toEqual({
      hisName: null,
      kind: 'rename',
      replacedName: OLD_PANE,
      rule: 'tools',
      target: T,
    });
  });

  test('a real hisName is still kept in parentheses', () => {
    const his = record({hisName: 'Shortcuts', nameSet: '[X] y (Shortcuts)'});
    expect(
      decideWorkspaceName({current: his.nameSet, records: [his], toolPart: T}),
    ).toMatchObject({hisName: 'Shortcuts', target: `${T} (Shortcuts)`});
  });
});

describe('home-base-ys9t7.9.1 B3: names the SDK sets are recorded as the tool’s', () => {
  const NEW_WS = 'CCCCCCCC-0000-4000-8000-00000000000C';

  test('the shared helper: a ref resolved through the tree, an empty bead id on disk, no sticky claim', async () => {
    const env = stateEnv();
    const run: CmuxRunner = () =>
      Promise.resolve(
        ok(
          JSON.stringify({
            windows: [
              {
                id: 'W-1',
                ref: 'window:1',
                workspaces: [
                  {id: NEW_WS, panes: [], ref: 'workspace:9', title: null},
                ],
              },
            ],
          }),
        ),
      );
    const outcome = await recordNewWorkspace({
      beadId: null,
      env,
      name: '[SPWN] new session x ',
      payload: 'workspace:9',
      repo: 'spwn',
      run,
      sessionId: null,
      setBy: 'spawn',
    });
    expect(outcome).toEqual({kind: 'recorded', workspaceId: NEW_WS});
    const [line] = recordLines(env);
    expect(JSON.parse(line ?? '{}')).toMatchObject({
      beadId: '',
      hisName: null,
      nameSet: '[SPWN] new session x',
      setBy: 'spawn',
      surfaceId: null,
      workspaceId: NEW_WS,
    });
    const read = readWorkspaceNames(env);
    expect(read).toMatchObject({kind: 'read', records: [{beadId: null}]});
  });

  describe('home-base-9fp8c.7: a ref cmux lists late', () => {
    /** The tree with the new workspace from read number `listedFrom` on (1-based). */
    function lateTree(listedFrom: number): {
      reads: () => number;
      run: CmuxRunner;
    } {
      let reads = 0;
      const run: CmuxRunner = (args) => {
        if (!args.includes('tree')) {
          return Promise.resolve({
            kind: 'failed',
            reason: `unexpected: ${args.join(' ')}`,
            timedOut: false,
          });
        }
        reads += 1;
        const workspaces =
          reads >= listedFrom
            ? [{id: NEW_WS, panes: [], ref: 'workspace:9', title: null}]
            : [];
        return Promise.resolve(
          ok(
            JSON.stringify({
              windows: [{id: 'W-1', ref: 'window:1', workspaces}],
            }),
          ),
        );
      };
      return {reads: () => reads, run};
    }

    function record9(
      env: Record<string, string | undefined>,
      run: CmuxRunner,
      sleeps: number[],
    ) {
      return recordNewWorkspace({
        beadId: null,
        env,
        name: '[SPWN] new session x',
        payload: 'workspace:9',
        repo: 'spwn',
        run,
        sessionId: null,
        setBy: 'spawn',
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      });
    }

    test('listed only on the third tree read: the name is recorded after two short waits', async () => {
      const env = stateEnv();
      const tree = lateTree(3);
      const sleeps: number[] = [];
      const outcome = await record9(env, tree.run, sleeps);
      expect(outcome).toEqual({kind: 'recorded', workspaceId: NEW_WS});
      expect(tree.reads()).toBe(3);
      expect(sleeps).toEqual([100, 200]);
      const lines = recordLines(env);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
        nameSet: '[SPWN] new session x',
        setBy: 'spawn',
        workspaceId: NEW_WS,
      });
    });

    test('listed on the first read: no wait at all', async () => {
      const env = stateEnv();
      const tree = lateTree(1);
      const sleeps: number[] = [];
      const outcome = await record9(env, tree.run, sleeps);
      expect(outcome).toEqual({kind: 'recorded', workspaceId: NEW_WS});
      expect(tree.reads()).toBe(1);
      expect(sleeps).toEqual([]);
    });

    test('never listed: today’s warning, naming the 5 s it waited, and nothing recorded', async () => {
      const env = stateEnv();
      const tree = lateTree(Number.POSITIVE_INFINITY);
      const sleeps: number[] = [];
      const outcome = await record9(env, tree.run, sleeps);
      expect(outcome).toEqual({
        kind: 'failed',
        reason:
          'cmux reported the new workspace as workspace:9, which no open workspace has as its ref (still not listed after waiting 5 s)',
      });
      expect(sleeps).toEqual([100, 200, 400, 800, 1000, 1000, 1500]);
      expect(tree.reads()).toBe(8);
      expect(recordLines(env)).toEqual([]);
      expect(describeNewWorkspaceRecord(outcome)).toBe(
        `⚠️ its name was NOT recorded as the tool's, so a later sync may keep it as if Justin had typed it: cmux reported the new workspace as workspace:9, which no open workspace has as its ref (still not listed after waiting 5 s)`,
      );
    });

    test('an unreadable tree is not retried: one read, no wait, the reason said', async () => {
      const env = stateEnv();
      let reads = 0;
      const run: CmuxRunner = () => {
        reads += 1;
        return Promise.resolve({
          kind: 'failed',
          reason: 'Error: Command timed out',
          timedOut: true,
        });
      };
      const sleeps: number[] = [];
      const outcome = await record9(env, run, sleeps);
      expect(outcome).toEqual({
        kind: 'failed',
        reason:
          'the new workspace workspace:9 could not be found: Error: Command timed out',
      });
      expect(reads).toBe(1);
      expect(sleeps).toEqual([]);
    });

    test('a uuid payload reads no tree and waits for nothing', async () => {
      const env = stateEnv();
      const tree = lateTree(Number.POSITIVE_INFINITY);
      const sleeps: number[] = [];
      const outcome = await recordNewWorkspace({
        beadId: null,
        env,
        name: '[SPWN] new session x',
        payload: NEW_WS,
        repo: 'spwn',
        run: tree.run,
        sessionId: null,
        setBy: 'spawn',
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      });
      expect(outcome).toEqual({kind: 'recorded', workspaceId: NEW_WS});
      expect(tree.reads()).toBe(0);
      expect(sleeps).toEqual([]);
    });
  });

  test('the new session renames a spawn name instead of keeping it as his (rule 2, not rule 4)', () => {
    const spawned = record({
      beadId: null,
      nameSet: '[SPWN] new session x',
      setBy: 'spawn',
      surfaceId: null,
      toolPart: '[SPWN] new session x',
    });
    expect(
      decideWorkspaceName({
        current: spawned.nameSet,
        records: [spawned],
        self: {beadId: 't-1', surfaceId: SURFACE, surfaceIdsHere: [SURFACE]},
        toolPart: T,
      }),
    ).toMatchObject({hisName: null, rule: 'tools', target: T});
  });

  test('thread open’s line: the session with a pane claims it (rule 0 records), one without does not', () => {
    const opened = record({setBy: 'open', surfaceId: null});
    expect(
      decideWorkspaceName({
        current: T,
        records: [opened],
        self: {beadId: 't-1', surfaceId: SURFACE, surfaceIdsHere: [SURFACE]},
        toolPart: T,
      }),
    ).toEqual({
      hisName: null,
      kind: 'record',
      name: T,
      replacedName: null,
      rule: 'matchesToolPart',
    });
    expect(
      decideWorkspaceName({
        current: T,
        records: [opened],
        self: {beadId: 't-1', surfaceId: null, surfaceIdsHere: []},
        toolPart: T,
      }),
    ).toEqual({kind: 'unchanged', name: T, rule: 'matchesToolPart'});
  });

  test('respawn carries the old workspace’s line only when it set exactly that name', () => {
    const OLD_WS = WS_B;
    const lines = [
      record({hisName: 'his', nameSet: `${T} (his)`, workspaceId: OLD_WS}),
    ];
    expect(respawnedNameLine(lines, OLD_WS, `${T} (his)`)).toMatchObject({
      hisName: 'his',
    });
    expect(respawnedNameLine(lines, OLD_WS, 'Something he typed')).toBeNull();
    expect(respawnedNameLine(lines, WS_A, `${T} (his)`)).toBeNull();
  });
});

describe('home-base-ys9t7.9.1 B4: the capture refreshes the bead’s cmux labels', () => {
  test('a session resumed in another tab: labels follow the env, and the sync names the new workspace', async () => {
    needBr();
    const w = world(true);
    const fake = createFakeBd();
    const NEW_SURFACE = '6E6E6E6E-0000-4000-8000-000000000002';
    const env = {
      ...fake.env,
      ...w.env,
      CMUX_SURFACE_ID: NEW_SURFACE,
      CMUX_WORKSPACE_ID: WS_B,
      JUSTIN_THREADS_REPO_DIR: fake.dir,
    };
    await renameSession({
      cmux: fakeCmux([], () => ({
        kind: 'failed',
        reason: 'no cmux',
        timedOut: false,
      })).run,
      cwd: w.repo,
      env,
      sessionId: null,
      title: 'A real title',
    });
    const cmux = fakeCmux([
      {id: WS_A, surfaces: [SURFACE], title: null},
      {id: WS_B, surfaces: [NEW_SURFACE], title: null},
    ]);
    const outcome = await applyCapture({
      autoCommit: false,
      cmux: cmux.run,
      cwd: w.repo,
      env,
      nameWorkspaces: true,
      sessionBeads: true,
      sessionId: SESSION,
    });
    expect(outcome).toMatchObject({
      cmuxLabels: {kind: 'updated'},
      kind: 'ran',
      workspaceName: {kind: 'renamed', workspaceId: WS_B},
    });
    const labels = titleModel(w.repo).sessionBead.labels;
    expect(labels).toContain(`cmux-surface:${NEW_SURFACE}`);
    expect(labels).toContain(`cmux-ws:${WS_B}`);
    expect(labels).not.toContain(`cmux-surface:${SURFACE}`);
    expect(labels).not.toContain(`cmux-ws:${WS_A}`);
  });

  test('an env without cmux ids leaves the labels alone', () => {
    expect(
      cmuxLabelRefresh([`cmux-surface:${SURFACE}`, `cmux-ws:${WS_A}`], {}),
    ).toBeNull();
  });
});
