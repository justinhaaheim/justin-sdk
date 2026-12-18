/**
 * home-base-5igc3.97 D9 (dispatch home-base-5igc3.97.2): the commands the
 * thread tools print are spelled for the store's tracker, br's words are
 * byte-identical to before, and the transcript parsers read bd's commands.
 */

import type {TreeIssue} from '../src/thread/session-tree';

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {
  nudgeNarrative,
  requestNarrative,
  statusNarrative,
} from '../src/thread/command';
import {brCloseIds, brRefusedIds} from '../src/thread/nudge';
import {questionMoveMarks} from '../src/thread/question-moved';
import {
  brCreateSegments,
  createdIdsInOutput,
} from '../src/thread/session-created';
import {markLine} from '../src/thread/session-report';
import {
  acceptanceCommand,
  closeCommand,
  forceCloseCommand,
  helpTracker,
  trackerForHelp,
  trackerOfBeadsDir,
} from '../src/thread/tracker-words';
import {toolAction} from '../src/thread/transcript-actions';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, {force: true, recursive: true});
});

function issue(id: string, extra: Partial<TreeIssue> = {}): TreeIssue {
  return {
    beadsDir: '/r/.beads',
    closeReason: null,
    closedAt: null,
    createdAt: '2026-12-18T00:00:00Z',
    description: null,
    id,
    issueType: 'task',
    labels: [],
    notes: null,
    parentIds: [],
    priority: 2,
    status: 'in_progress',
    title: `title of ${id}`,
    updatedAt: '2026-12-18T00:00:00Z',
    ...extra,
  } as TreeIssue;
}

/** A repo whose `.beads/` is a bd workspace, with the tracker knob on. */
function bdRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'tracker-words-bd-'));
  roots.push(root);
  mkdirSync(join(root, '.beads', 'embeddeddolt'), {recursive: true});
  writeFileSync(
    join(root, '.beads', 'metadata.json'),
    JSON.stringify({backend: 'dolt', dolt_mode: 'embedded'}),
  );
  writeFileSync(
    join(root, 'justin-sdk.config.json'),
    JSON.stringify({componentConfig: {thread: {tracker: 'bd'}}}),
  );
  return root;
}

function brRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'tracker-words-br-'));
  roots.push(root);
  mkdirSync(join(root, '.beads'), {recursive: true});
  writeFileSync(join(root, '.beads', 'beads.db'), '');
  return root;
}

describe('the one builder', () => {
  test('close, forced close and acceptance, per tracker', () => {
    expect(closeCommand('br', 'x-1')).toBe('br close x-1 --reason "…"');
    expect(closeCommand('bd', 'x-1')).toBe('bd close x-1 --reason "…"');
    expect(forceCloseCommand('br', 'x-1')).toBe(
      'br close x-1 --reason "…" --force',
    );
    // bd closes a parent with open children without a flag (measured).
    expect(forceCloseCommand('bd', 'x-1')).toBe('bd close x-1 --reason "…"');
    expect(acceptanceCommand('br', 'x-1')).toBe(
      'br update x-1 --acceptance-criteria="…"',
    );
    expect(acceptanceCommand('bd', 'x-1')).toBe(
      'bd update x-1 --acceptance "…"',
    );
  });

  test('the tracker of a recorded .beads/: bd only where the repo chose bd', () => {
    expect(trackerOfBeadsDir(join(bdRepo(), '.beads'))).toBe('bd');
    expect(trackerOfBeadsDir(join(brRepo(), '.beads'))).toBe('br');
    expect(trackerOfBeadsDir(null)).toBe('br');
    expect(trackerOfBeadsDir('/no/such/dir/.beads')).toBe('br');
  });

  test('a linked worktree of a bd repo reads bd: its .beads/ is resolved to the primary’s store (F10)', () => {
    // The worktree's `.beads/` holds bd's committed metadata and no store of
    // its own (D13). findBeadsDb alone calls that `none`, which read as br;
    // resolveRecordedBeadsDb reaches the primary's bd store.
    const root = bdRepo();
    const git = (...args: string[]): void => {
      const out = spawnSync('git', args, {cwd: root, encoding: 'utf8'});
      if (out.status !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${out.stderr}`);
      }
    };
    git('init', '-q', '-b', 'main');
    writeFileSync(join(root, '.gitignore'), '.beads/embeddeddolt/\n');
    git('add', '-A');
    git(
      '-c',
      'user.email=t@e.invalid',
      '-c',
      'user.name=t',
      'commit',
      '-q',
      '-m',
      'i',
    );
    const wt = join(root, '.claude', 'worktrees', 'x');
    git('worktree', 'add', '-q', wt, '-b', 'x');
    expect(trackerOfBeadsDir(join(wt, '.beads'))).toBe('bd');
    expect(trackerForHelp(join(wt, 'a'))).toBe('bd');
  });

  test('help finds the tracker of the nearest .beads/ above the cwd, only when help is asked', () => {
    const root = bdRepo();
    const deep = join(root, 'a', 'b');
    mkdirSync(deep, {recursive: true});
    expect(trackerForHelp(deep)).toBe('bd');
    expect(trackerForHelp(join(brRepo()))).toBe('br');
    expect(
      helpTracker(['bun', 'cli', 'thread', 'request', '--help'], deep),
    ).toBe('bd');
    expect(helpTracker(['bun', 'cli', 'thread', 'request', 'x'], deep)).toBe(
      'br',
    );
  });
});

describe('What to mark', () => {
  test('a request whose children are closed: br words unchanged, bd words for bd', () => {
    const item = {
      kind: 'requestChildrenClosed' as const,
      request: issue('r-1'),
    };
    expect(markLine(item).code).toBe('br close r-1 --reason "…"');
    expect(markLine(item, 'br').code).toBe('br close r-1 --reason "…"');
    expect(markLine(item, 'bd').code).toBe('bd close r-1 --reason "…"');
  });

  test('an open request with old-shape questions: br keeps --force and its words; bd closes plainly', () => {
    const item = {
      childrenAllClosed: false,
      kind: 'requestOpenNoBlocker' as const,
      oldShapeQuestions: [issue('q-1', {labels: ['ask']})],
      openChildren: [],
      openQuestions: [],
      request: issue('r-1'),
    };
    const br = markLine(item, 'br');
    expect(br.sub[0]).toEqual([
      'work done → ',
      {code: 'br close r-1 --reason "…" --force'},
      ' (--force because its open question for Justin is a child bead of the request, the old way, and br will not close a parent with open children; --force closes the request and leaves the question open)',
    ]);
    expect(br.sub[2]?.[3]).toEqual({
      code: 'br close q-1 --reason "raised to P0 as <new id>"',
    });
    const bd = markLine(item, 'bd');
    expect(bd.sub[0]).toEqual([
      'work done → ',
      {code: 'bd close r-1 --reason "…"'},
      ' (its open question for Justin is a child bead of the request, the old way; bd closes the request and leaves the question open)',
    ]);
    expect(bd.sub[2]?.[3]).toEqual({
      code: 'bd close q-1 --reason "raised to P0 as <new id>"',
    });
    expect(JSON.stringify(bd)).not.toContain('br ');
  });

  test('an open request with no questions', () => {
    const item = {
      childrenAllClosed: true,
      kind: 'requestOpenNoBlocker' as const,
      oldShapeQuestions: [],
      openChildren: [],
      openQuestions: [],
      request: issue('r-2'),
    };
    expect(markLine(item, 'br').sub[0]).toEqual([
      'work done → ',
      {code: 'br close r-2 --reason "…"'},
      '',
    ]);
    expect(markLine(item, 'bd').sub[0]).toEqual([
      'work done → ',
      {code: 'bd close r-2 --reason "…"'},
      '',
    ]);
  });

  test('a moved question names the tracker’s close', () => {
    const moves = {
      moved: [
        {
          filedAt: Date.UTC(2026, 11, 1),
          moved: [{at: Date.UTC(2026, 11, 2), how: 'closed', id: 'x-9'}],
          question: issue('q-2', {labels: ['ask']}),
        },
      ],
      unchecked: [],
    } as unknown as Parameters<typeof questionMoveMarks>[0];
    expect(questionMoveMarks(moves, 'UTC')[0]?.code).toBe(
      'br close q-2 --reason "…"',
    );
    expect(questionMoveMarks(moves, 'UTC', 'bd')[0]?.code).toBe(
      'bd close q-2 --reason "…"',
    );
  });
});

describe('help text', () => {
  test('br help names br; bd help names bd and no br command', () => {
    for (const narrative of [
      nudgeNarrative,
      requestNarrative,
      statusNarrative,
    ]) {
      expect(narrative('br')).toContain('br close <id');
      expect(narrative('bd')).toContain('bd close <id');
      expect(narrative('bd')).not.toMatch(/\bbr (close|create|q)\b/);
    }
    expect(requestNarrative('bd')).toContain(
      '`bd create --parent <request id>`',
    );
    expect(statusNarrative('bd')).toContain('filed with bd create or bd q');
  });
});

describe('transcript parsers read bd', () => {
  test('bd create, bun run bd create and bd q are creates', () => {
    expect(brCreateSegments('bd create "x" -t task')).toHaveLength(1);
    expect(brCreateSegments('bun run bd create "x"')).toHaveLength(1);
    expect(brCreateSegments('bd q "x"')).toHaveLength(1);
    expect(brCreateSegments('echo "bd create x"')).toHaveLength(0);
    expect(brCreateSegments('bd create --help')).toHaveLength(0);
  });

  test('bd’s confirmation line, --silent, q and --json name the created id', () => {
    expect(
      createdIdsInOutput(
        'bd create "first one" -t task',
        '✓ Created issue: lab-db9 — first one\n  Priority: P2\n',
      ),
    ).toEqual(['lab-db9']);
    expect(createdIdsInOutput('bun run bd q "second"', 'lab-b9o\n')).toEqual([
      'lab-b9o',
    ]);
    expect(
      createdIdsInOutput(
        'bd create x --json',
        '{"id": "lab-epc", "title": "x"}',
      ),
    ).toEqual(['lab-epc']);
    // br's own line is still read.
    expect(
      createdIdsInOutput('br create x', 'Created home-base-abc: x\n'),
    ).toEqual(['home-base-abc']);
  });

  test('bd close, bun run bd close and a path to bd are closes', () => {
    expect(brCloseIds('bd close jl-abc --reason "done"')).toEqual(['jl-abc']);
    expect(brCloseIds('bun run bd close jl-abc jl-def --reason x')).toEqual([
      'jl-abc',
      'jl-def',
    ]);
    expect(brCloseIds('./node_modules/.bin/bd close jl-abc')).toEqual([
      'jl-abc',
    ]);
    expect(brCloseIds('echo bd close jl-abc')).toEqual([]);
    expect(brCloseIds('br close home-base-abc')).toEqual(['home-base-abc']);
  });

  test('bd’s refusal of a missing id names it', () => {
    expect([
      ...brRefusedIds(
        'Error: resolving ID jl-nope: no issue found matching "jl-nope"',
      ),
    ]).toEqual(['jl-nope']);
  });

  test('the transcript’s action lines read bd create, close and update', () => {
    expect(toolAction('Bash', {command: 'bd create "Fix it" -t task'})).toBe(
      '🆕 created bead: Fix it',
    );
    expect(
      toolAction('Bash', {command: 'bun run bd close jl-abc --reason x'}),
    ).toBe('✔️ closed jl-abc');
    expect(toolAction('Bash', {command: 'bd update jl-abc --notes x'})).toBe(
      '✏️ updated bead jl-abc',
    );
  });
});
