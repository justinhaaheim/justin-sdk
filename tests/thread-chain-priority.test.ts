/**
 * home-base-qzftf.44.1: `thread chain priority <bead> <0-4|none>` sets,
 * replaces and clears the label `chain-priority:<0-4>` on a session chain's
 * ROOT session bead, given the root or a later member, and `--dry-run`
 * writes nothing.
 *
 * Real br in $TMPDIR workspaces (`needBr()` throws when br is missing), set
 * up as tests/thread-archived-handoff.test.ts does; no test writes a real
 * bead. The chain is three session beads linked as a handoff links them:
 * `continues:` on the successor, `continued-by:` on the predecessor.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';

import {brCreate, brShow, brUpdate, runBr} from '../src/beads/br';
import {
  CHAIN_PRIORITY_LABEL_PREFIX,
  parseChainPriorityArgument,
  readChainPriority,
} from '../src/thread/chain-priority';
import {
  type ChainPriorityDeps,
  setChainPriority,
} from '../src/thread/chain-priority-command';
import {
  CONTINUED_BY_LABEL_PREFIX,
  CONTINUES_LABEL_PREFIX,
  ensureSessionBead,
} from '../src/thread/session-bead';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const MARKER = '[TEST_DATA_DELETABLE 4c1f6a2e-8d3b-4e7a-9b05-2f6d1c8e7a43 ]';
const A = 'a1c00000-1111-4222-8333-00000000000a';
const B = 'b1c00000-1111-4222-8333-00000000000b';
const C = 'c1c00000-1111-4222-8333-00000000000c';
const CLI = join(import.meta.dir, '..', 'src', 'cli.ts');

setDefaultTimeout(120_000);

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  /** Session bead ids, by session: A is the root, C the newest. */
  beads: {a: string; b: string; c: string};
  env: Record<string, string | undefined>;
  repo: string;
}

/** The two labels a handoff writes: `continues:` on the newer, `continued-by:` on the older. */
function link(repo: string, older: string, newer: string): void {
  const back = brUpdate({cwd: repo}, newer, {
    addLabels: [`${CONTINUES_LABEL_PREFIX}${older}`],
  });
  const forward = brUpdate({cwd: repo}, older, {
    addLabels: [`${CONTINUED_BY_LABEL_PREFIX}${newer}`],
  });
  if (back.kind !== 'ok' || forward.kind !== 'ok') {
    throw new Error(`link ${older} -> ${newer} failed`);
  }
}

function world(): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {enabled: true, nameWorkspaces: false, sessionBeads: true},
      },
    }),
  );
  const env: World['env'] = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_REPO_DIR: join(sb.path, 'no-threads-repo'),
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'chain-priority-repo', {'README.md': '# a\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const ids: string[] = [];
  for (const session of [A, B, C]) {
    const filed = ensureSessionBead({
      cwd: repo,
      env: {...env, CLAUDE_CODE_SESSION_ID: session},
      firstPrompt: {
        at: '2030-01-01T09:00:00.000Z',
        text: `plan the move ${MARKER}`,
      },
      now: new Date('2030-01-01T09:00:00.000Z'),
      sessionId: session,
    });
    if (filed.kind !== 'created') throw new Error(filed.detail);
    ids.push(filed.beadId);
  }
  const [a, b, c] = ids;
  if (a == null || b == null || c == null) throw new Error('three beads');
  // The links a handoff writes, oldest first.
  for (const [older, newer] of [
    [a, b],
    [b, c],
  ] as const) {
    link(repo, older, newer);
  }
  return {beads: {a, b, c}, env, repo};
}

function labelsOf(w: World, id: string): string[] {
  const shown = brShow({cwd: w.repo}, id);
  if (shown.kind !== 'ok') throw new Error(`br show ${id}: ${shown.kind}`);
  return [...shown.issue.labels].sort();
}

function priorityLabels(w: World, id: string): string[] {
  return labelsOf(w, id).filter((label) =>
    label.startsWith(CHAIN_PRIORITY_LABEL_PREFIX),
  );
}

function run(
  w: World,
  bead: null | string,
  priority: null | string,
  options: {deps?: ChainPriorityDeps; dryRun?: boolean} = {},
) {
  return setChainPriority({
    bead,
    cwd: w.repo,
    dryRun: options.dryRun ?? false,
    env: w.env,
    priority,
    ...(options.deps == null ? {} : {deps: options.deps}),
  });
}

/** Deps that fail the test on any read or write: bad input touches nothing. */
const UNTOUCHABLE: ChainPriorityDeps = {
  locate: () => {
    throw new Error('read a bead on bad input');
  },
  rootOf: () => {
    throw new Error('walked the chain on bad input');
  },
  update: () => {
    throw new Error('wrote on bad input');
  },
};

function cli(w: World, args: string[]) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries({...process.env, ...w.env})) {
    if (value != null) env[key] = value;
  }
  const proc = Bun.spawnSync(
    [process.execPath, CLI, 'thread', 'chain', 'priority', ...args],
    {cwd: w.repo, env, stderr: 'pipe', stdout: 'pipe'},
  );
  return {
    exitCode: proc.exitCode,
    stderr: proc.stderr.toString(),
    stdout: proc.stdout.toString(),
  };
}

describe('the label (P1)', () => {
  test('reads a number, none, and an unreadable label with why', () => {
    expect(readChainPriority(['session', 'chain-priority:3'])).toEqual({
      kind: 'priority',
      priority: 3,
    });
    expect(readChainPriority(['session'])).toEqual({kind: 'none'});
    for (const labels of [
      ['chain-priority:7'],
      ['chain-priority:x'],
      ['chain-priority:'],
      ['chain-priority:02'],
      ['chain-priority:1', 'chain-priority:2'],
    ]) {
      const read = readChainPriority(labels);
      expect(read.kind).toBe('unreadable');
    }
  });

  test('the argument takes 0 to 4 and none, and nothing else', () => {
    expect(parseChainPriorityArgument('0')).toEqual({kind: 'set', priority: 0});
    expect(parseChainPriorityArgument('4')).toEqual({kind: 'set', priority: 4});
    expect(parseChainPriorityArgument('none')).toEqual({kind: 'none'});
    for (const bad of ['5', '-1', 'x', '1.0', 'P2', '', null, undefined]) {
      expect(parseChainPriorityArgument(bad).kind).toBe('bad');
    }
  });
});

describe('thread chain priority (real br)', () => {
  test('sets on the root when given the root', () => {
    const w = world();
    const out = run(w, w.beads.a, '2');
    expect(out.exitCode).toBe(0);
    expect(out.json).toMatchObject({
      previous: null,
      previousReason: null,
      priority: 2,
      root: w.beads.a,
      written: true,
    });
    expect(priorityLabels(w, w.beads.a)).toEqual(['chain-priority:2']);
  });

  test('given a later member, replaces the label on the root and nowhere else', () => {
    const w = world();
    expect(run(w, w.beads.a, '2').exitCode).toBe(0);
    const out = run(w, w.beads.c, '1');
    expect(out.exitCode).toBe(0);
    expect(out.json).toMatchObject({
      previous: 2,
      priority: 1,
      root: w.beads.a,
      written: true,
    });
    expect(priorityLabels(w, w.beads.a)).toEqual(['chain-priority:1']);
    expect(priorityLabels(w, w.beads.b)).toEqual([]);
    expect(priorityLabels(w, w.beads.c)).toEqual([]);
    expect(out.lines.join('\n')).toContain(`Named:   ${w.beads.c}`);
  });

  test('none clears it from a middle member; a second none changes nothing', () => {
    const w = world();
    expect(run(w, w.beads.c, '3').exitCode).toBe(0);
    const cleared = run(w, w.beads.b, 'none');
    expect(cleared.exitCode).toBe(0);
    expect(cleared.json).toMatchObject({
      previous: 3,
      priority: null,
      root: w.beads.a,
      written: true,
    });
    expect(priorityLabels(w, w.beads.a)).toEqual([]);
    const again = run(w, w.beads.b, 'none');
    expect(again.exitCode).toBe(0);
    expect(again.json.written).toBe(false);
    expect(again.json.reason).toContain('already has chain priority none');
  });

  test('the same priority again writes nothing', () => {
    const w = world();
    expect(run(w, w.beads.a, '4').exitCode).toBe(0);
    const again = run(w, w.beads.c, '4');
    expect(again.exitCode).toBe(0);
    expect(again.json).toMatchObject({previous: 4, written: false});
    expect(priorityLabels(w, w.beads.a)).toEqual(['chain-priority:4']);
  });

  test('an unreadable label is reported as unknown, never a number, and replaced', () => {
    const w = world();
    const planted = brUpdate({cwd: w.repo}, w.beads.a, {
      addLabels: ['chain-priority:7'],
    });
    expect(planted.kind).toBe('ok');
    const out = run(w, w.beads.b, '0');
    expect(out.exitCode).toBe(0);
    expect(out.json.previous).toBeNull();
    expect(out.json.previousReason).toContain('chain-priority:7');
    expect(priorityLabels(w, w.beads.a)).toEqual(['chain-priority:0']);
  });

  test('--dry-run writes nothing, from the root or a member', () => {
    const w = world();
    expect(run(w, w.beads.a, '2').exitCode).toBe(0);
    const before = labelsOf(w, w.beads.a);
    for (const bead of [w.beads.a, w.beads.c]) {
      for (const priority of ['1', 'none']) {
        const out = run(w, bead, priority, {dryRun: true});
        expect(out.exitCode).toBe(0);
        expect(out.json).toMatchObject({
          dryRun: true,
          previous: 2,
          root: w.beads.a,
          written: false,
        });
        expect(out.lines[0]).toContain('NOTHING WAS WRITTEN');
      }
    }
    expect(labelsOf(w, w.beads.a)).toEqual(before);
  });

  test('bad input exits 2 before anything is read, and writes nothing', () => {
    const w = world();
    expect(run(w, w.beads.a, '2').exitCode).toBe(0);
    const before = labelsOf(w, w.beads.a);
    for (const [bead, priority] of [
      [w.beads.a, '7'],
      [w.beads.a, 'x'],
      [w.beads.a, '-1'],
      [w.beads.a, null],
      [null, '1'],
      ['  ', '1'],
    ] as const) {
      const out = run(w, bead, priority, {deps: UNTOUCHABLE});
      expect(out.exitCode).toBe(2);
      expect(out.json.written).toBe(false);
      expect(out.json.reason).toContain('Nothing was written');
    }
    expect(labelsOf(w, w.beads.a)).toEqual(before);
  });

  test('an unknown bead exits 1; a bead that is not a session bead exits 1', () => {
    const w = world();
    const unknown = run(w, 't-nosuchbead', '1');
    expect(unknown.exitCode).toBe(1);
    expect(unknown.json).toMatchObject({root: null, written: false});
    expect(unknown.json.reason).toContain('t-nosuchbead');
    const task = brCreate(
      {cwd: w.repo},
      {title: `a task ${MARKER}`, type: 'task'},
    );
    if (task.kind !== 'ok') throw new Error('br create failed');
    const notSession = run(w, task.id, '1');
    expect(notSession.exitCode).toBe(1);
    expect(notSession.json.reason).toContain('is not a session bead');
    expect(priorityLabels(w, task.id)).toEqual([]);
  });

  test('a br write that fails exits 1 and says it was not written', () => {
    const w = world();
    const out = run(w, w.beads.c, '2', {
      deps: {
        locate: (id) => ({
          db: 'db',
          kind: 'found',
          labels:
            id === w.beads.a
              ? ['session']
              : ['session', `${CONTINUES_LABEL_PREFIX}${w.beads.a}`],
          title: 't',
        }),
        rootOf: () => ({kind: 'known', root: w.beads.a}),
        update: () => ({kind: 'failed', mayHaveWritten: false, reason: 'boom'}),
      },
    });
    expect(out.exitCode).toBe(1);
    expect(out.json.written).toBe(false);
    const stopped = run(w, w.beads.c, '2', {
      deps: {
        locate: () => ({
          db: 'db',
          kind: 'found',
          labels: ['session'],
          title: 't',
        }),
        rootOf: () => ({kind: 'known', root: w.beads.a}),
        update: () => ({
          kind: 'failed',
          mayHaveWritten: true,
          reason: 'killed',
        }),
      },
    });
    expect(stopped.exitCode).toBe(1);
    // Critical rule 7: a br that may have written is unknown, never false.
    expect(stopped.json.written).toBeNull();
  });
});

describe('the CLI (real br)', () => {
  test('--json from a member writes the root, and prints the one object', () => {
    const w = world();
    const out = cli(w, [w.beads.c, '3', '--json']);
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      dryRun: false,
      previous: null,
      previousReason: null,
      priority: 3,
      reason: null,
      root: w.beads.a,
      written: true,
    });
    expect(priorityLabels(w, w.beads.a)).toEqual(['chain-priority:3']);
  });

  test('--help exits 0 and writes nothing; bad input and a missing argument exit 2', () => {
    const w = world();
    expect(run(w, w.beads.a, '2').exitCode).toBe(0);
    const before = labelsOf(w, w.beads.a);
    const help = cli(w, [w.beads.c, '4', '--help']);
    expect(help.exitCode).toBe(0);
    expect(help.stdout.replace(/\s+/gu, ' ')).toContain(
      'chain-priority:<0-4> on the chain’s ROOT session bead',
    );
    expect(cli(w, [w.beads.c, '9']).exitCode).toBe(2);
    expect(cli(w, [w.beads.c]).exitCode).toBe(2);
    expect(cli(w, []).exitCode).toBe(2);
    expect(cli(w, ['t-nosuchbead', '1']).exitCode).toBe(1);
    expect(labelsOf(w, w.beads.a)).toEqual(before);
  });
});
