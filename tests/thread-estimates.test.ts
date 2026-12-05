/**
 * The estimates ledger (home-base-5pvrz.2, epic home-base-5pvrz D6): the
 * ledger's write and read, the refusals, the knob, the actual's attribution
 * and lower bound, and the first and latest estimate. Every test points
 * JUSTIN_THREADS_STATE_DIR at a temp dir; nothing reads or writes the real
 * ledger.
 */

import type {AttributionReaders} from '../src/thread/goal-attribution';
import type {SessionIndexRead} from '../src/thread/session-index';
import type {TreeIssue} from '../src/thread/session-tree';

import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {DEFAULT_COMPONENT_CONFIG, projectConfigSchema} from '../src/sdk-config';
import {estimateTranscriptCost} from '../src/session-cost';
import {resolveBudgetConfig} from '../src/thread/budget-knob';
import {resolveThreadConfig} from '../src/thread/config';
import {
  type EstimateArgs,
  estimatesLedgerPath,
  type GoalReaders,
  readEstimatesLedger,
  recordEstimate,
} from '../src/thread/estimates-ledger';
import {
  type ActualReaders,
  gatherEstimates,
  measureGoalActual,
  type PricedSession,
  priceSession,
  renderEstimates,
} from '../src/thread/estimates-view';
import {readExportIndexAt} from '../src/thread/session-tree';

let root: string;
let env: Record<string, string | undefined>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'thread-estimates-'));
  env = {
    CLAUDE_CODE_SESSION_ID: 'sid-me',
    // pkg/justin-sdk/CLAUDE.md gotcha: never inherit the runner's launch vars.
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(root, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(root, 'projects'),
    XDG_CONFIG_HOME: join(root, 'config'),
  };
});

afterEach(() => {
  rmSync(root, {force: true, recursive: true});
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A `.beads/` directory whose export holds these beads. */
function beadsDirWith(
  name: string,
  beads: {id: string; labels: string[]; status?: string}[],
): string {
  const dir = join(root, name, '.beads');
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'issues.jsonl'),
    beads
      .map((bead) =>
        JSON.stringify({
          id: bead.id,
          issue_type: 'task',
          labels: bead.labels,
          status: bead.status ?? 'open',
          title: `title of ${bead.id}`,
        }),
      )
      .join('\n') + '\n',
  );
  return dir;
}

/** A sessions index naming each session's bead in `beadsDir`. */
function indexOf(
  sessions: {beadId: string; beadsDir?: string; sid: string}[],
): SessionIndexRead {
  return {
    corrupt: [],
    kind: 'read',
    path: join(root, 'state', 'sessions.jsonl'),
    sessions: sessions.map((session) => ({
      newestAt: '2026-12-01T00:00:00Z',
      sessionId: session.sid,
      sightings: [
        {
          at: '2026-12-01T00:00:00Z',
          beadId: session.beadId,
          beadsDir: session.beadsDir ?? '/x/.beads',
          branch: null,
          checkoutPath: '/x',
          event: 'created',
          repo: 'x',
          sessionId: session.sid,
        },
      ],
    })),
  };
}

function goalReaders(): GoalReaders {
  return {
    readIndex: () => ({kind: 'missing', path: join(root, 'no-index')}),
    readIndexed: (dir) => readExportIndexAt(join(dir, 'issues.jsonl'), dir),
  };
}

function args(overrides: Partial<EstimateArgs> = {}): EstimateArgs {
  return {
    basis: 'like home-base-x.1, one conductor and three players',
    goal: 'hb-goal',
    sessions: '2',
    usd: '40',
    ...overrides,
  };
}

function record(
  input: {args?: EstimateArgs; here?: string | null; knobOn?: boolean} = {},
) {
  return recordEstimate({
    args: input.args ?? args(),
    env,
    hereBeadsDir:
      input.here === undefined
        ? beadsDirWith('repo', [{id: 'hb-goal', labels: ['request']}])
        : input.here,
    knobOn: input.knobOn ?? true,
    now: new Date('2026-12-03T12:00:00Z'),
    readers: goalReaders(),
  });
}

function ledgerLines(): string[] {
  const path = estimatesLedgerPath(env);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean);
}

// ---------------------------------------------------------------------------
// AC 1: the ledger and its refusals
// ---------------------------------------------------------------------------

describe('thread estimate writes one line per call', () => {
  test('each call appends exactly one line with every field', () => {
    const first = record();
    expect(first.exitCode).toBe(0);
    expect(ledgerLines()).toHaveLength(1);
    const second = record({args: args({sessions: null, usd: '55.5'})});
    expect(second.exitCode).toBe(0);
    const lines = ledgerLines().map((line) => JSON.parse(line) as unknown);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      at: '2026-12-03T12:00:00.000Z',
      basis: 'like home-base-x.1, one conductor and three players',
      beadsDir: join(root, 'repo', '.beads'),
      goal: 'hb-goal',
      repo: 'repo',
      sessionBeadId: null,
      sessionId: 'sid-me',
      sessions: 2,
      usd: 40,
    });
    expect(lines[1]).toMatchObject({sessions: null, usd: 55.5});
    expect(estimatesLedgerPath(env)).toBe(
      join(root, 'state', 'budget', 'estimates.jsonl'),
    );
  });

  test('a goal found only through the sessions index DBs is recorded with that repo', () => {
    const other = beadsDirWith('other-repo', [{id: 'or-goal', labels: []}]);
    const readers: GoalReaders = {
      ...goalReaders(),
      readIndex: () => indexOf([{beadId: 'or-s', beadsDir: other, sid: 's'}]),
    };
    const outcome = recordEstimate({
      args: args({goal: 'or-goal'}),
      env,
      hereBeadsDir: beadsDirWith('repo', []),
      knobOn: true,
      now: new Date(),
      readers,
    });
    expect(outcome.exitCode).toBe(0);
    expect(JSON.parse(ledgerLines()[0] ?? '{}')).toMatchObject({
      beadsDir: other,
      repo: 'other-repo',
    });
  });

  test.each([
    ['a goal no export holds', {goal: 'hb-nope'}],
    ['--usd 0', {usd: '0'}],
    ['--usd -3', {usd: '-3'}],
    ['--usd that is not a number', {usd: 'forty'}],
    ['--usd empty', {usd: ''}],
    ['no --usd', {usd: null}],
    ['--basis of blanks', {basis: '   '}],
    ['no --basis', {basis: null}],
    ['--sessions 1.5', {sessions: '1.5'}],
  ] as const)('refuses %s with exit 2 and writes nothing', (_name, change) => {
    const outcome = record({args: args(change)});
    expect(outcome.exitCode).toBe(2);
    expect(outcome.message.split('\n')).toHaveLength(1);
    expect(existsSync(estimatesLedgerPath(env))).toBe(false);
  });

  test('a goal it could not check is exit 1, never written', () => {
    const outcome = recordEstimate({
      args: args({goal: 'hb-elsewhere'}),
      env,
      hereBeadsDir: join(root, 'gone', '.beads'),
      knobOn: true,
      now: new Date(),
      readers: goalReaders(),
    });
    expect(outcome.exitCode).toBe(1);
    expect(existsSync(estimatesLedgerPath(env))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC 4: the knob
// ---------------------------------------------------------------------------

describe('componentConfig.thread.budget.estimates', () => {
  test('off: thread estimate exits 3, names the knob, writes nothing', () => {
    const outcome = record({knobOn: false});
    expect(outcome.exitCode).toBe(3);
    expect(outcome.message).toContain(
      'componentConfig.thread.budget.estimates',
    );
    expect(existsSync(estimatesLedgerPath(env))).toBe(false);
  });

  test('defaults true and layers default, user file, project file', () => {
    const project = join(root, 'project');
    mkdirSync(project, {recursive: true});
    expect(resolveThreadConfig({cwd: project, env}).budget).toMatchObject({
      estimates: true,
      estimatesSource: 'default',
    });
    mkdirSync(join(root, 'config', 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(root, 'config', 'justin-sdk', 'config.json'),
      JSON.stringify({componentConfig: {thread: {budget: {estimates: false}}}}),
    );
    expect(resolveThreadConfig({cwd: project, env}).budget).toMatchObject({
      estimates: false,
      estimatesSource: 'user',
    });
    writeFileSync(
      join(project, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {thread: {budget: {estimates: true}}}}),
    );
    expect(resolveThreadConfig({cwd: project, env}).budget).toMatchObject({
      estimates: true,
      estimatesSource: 'project',
    });
  });

  test('a value of the wrong shape is named and ignored', () => {
    const problems: string[] = [];
    expect(
      resolveBudgetConfig(
        [{name: 'user', section: {estimates: 'no'}}],
        problems,
      ),
    ).toMatchObject({estimates: true, estimatesSource: 'default'});
    expect(problems.join('\n')).toContain(
      'componentConfig.thread.budget.estimates in the user config is "no"',
    );
  });

  test('the schema accepts a boolean, refuses anything else, and prints default true', () => {
    const shape = (estimates: unknown) => ({
      componentConfig: {thread: {budget: {estimates}}},
    });
    expect(projectConfigSchema.safeParse(shape(false)).success).toBe(true);
    expect(projectConfigSchema.safeParse(shape('off')).success).toBe(false);
    expect(DEFAULT_COMPONENT_CONFIG.thread.budget.estimates).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// AC 3: a malformed ledger line is reported with its line number
// ---------------------------------------------------------------------------

describe('reading the ledger', () => {
  test('a malformed line is reported with its line number, the others read', () => {
    record();
    const path = estimatesLedgerPath(env);
    writeFileSync(
      path,
      `${readFileSync(path, 'utf8')}{"goal":"hb-goal","usd":-1}\nnot json\n`,
    );
    record();
    const read = readEstimatesLedger(env);
    if (read.kind !== 'read') throw new Error(read.kind);
    expect(read.entries.map((entry) => entry.lineNumber)).toEqual([1, 4]);
    expect(read.malformed.map((line) => line.lineNumber)).toEqual([2, 3]);
    expect(read.malformed[0]?.reason).toContain('usd is -1');
    const view = renderEstimates(
      {goals: [], ledger: read},
      {goalFilter: null, style: PLAIN_STYLE},
    );
    expect(view.exitCode).toBe(1);
    expect(view.text).toContain('line 2: ');
    expect(view.text).toContain('line 3: not JSON');
  });

  test('no ledger is a measured "none", an unreadable one is a failure', () => {
    expect(readEstimatesLedger(env).kind).toBe('missing');
    mkdirSync(estimatesLedgerPath(env), {recursive: true});
    expect(readEstimatesLedger(env).kind).toBe('failed');
  });
});

// ---------------------------------------------------------------------------
// AC 2 and 3: the actual
// ---------------------------------------------------------------------------

/** The goal of `chainWorld`: overarching, held by s1 and the mayor m1. */
const GOAL_LABELS = ['request', 'overarching', 'sid:s1', 'sid:m1'];

function treeIssue(id: string, labels: string[]): TreeIssue {
  return {
    beadsDir: '/x/.beads',
    id,
    labels,
    parentIds: [],
    status: 'open',
    title: `title of ${id}`,
  } as unknown as TreeIssue;
}

/**
 * Three sessions with the goal's sid: label or chain: s1 (conductor, sid on
 * the goal) handed off to s2 (no sid on the goal, the chain carries it), and
 * m1, a mayor that filed the goal.
 */
function chainWorld(prices: Record<string, PricedSession>): {
  goal: Parameters<typeof measureGoalActual>[0];
  readers: ActualReaders;
} {
  const goalLabels = GOAL_LABELS;
  const labels: Record<string, string[]> = {
    'hb-m1': ['session', 'sid:m1', 'session-role:mayor'],
    'hb-s1': ['session', 'sid:s1', 'continued-by:hb-s2'],
    'hb-s2': ['session', 'sid:s2', 'continues:hb-s1'],
  };
  const goalIssue = treeIssue('hb-goal', goalLabels);
  const attribution: AttributionReaders = {
    readIndex: () =>
      indexOf([
        {beadId: 'hb-s1', sid: 's1'},
        {beadId: 'hb-s2', sid: 's2'},
        {beadId: 'hb-m1', sid: 'm1'},
      ]),
    requestsOf: (member) => ({
      kind: 'read',
      requests:
        member.sessionId === 's1' || member.sessionId === 'm1'
          ? [goalIssue]
          : [],
    }),
    showBead: (beadId) => {
      const found = labels[beadId];
      return found == null
        ? {kind: 'notFound', reason: `no ${beadId}`}
        : {kind: 'found', labels: found, title: beadId};
    },
  };
  return {
    goal: {
      beadsDir: '/x/.beads',
      id: 'hb-goal',
      labels: goalLabels,
      parentIds: [],
      repo: 'x',
      status: 'open',
      title: 'the goal',
    },
    readers: {
      attribution,
      price: (sessionId) =>
        Promise.resolve(
          prices[sessionId] ?? {
            commands: [],
            cost: {kind: 'unknown', lowerBoundUsd: null, reason: 'no price'},
          },
        ),
    },
  };
}

const known = (usd: number): PricedSession => ({
  commands: [],
  cost: {files: 1, kind: 'known', usd},
});

describe('the actual of a goal (D2 attribution, D1 pricing)', () => {
  test('ties the chain, chain members without the sid included, and leaves the mayor out with its reason', async () => {
    const {goal, readers} = chainWorld({
      m1: known(30),
      s1: known(10),
      s2: known(5),
    });
    const actual = await measureGoalActual(goal, readers);
    if (actual.kind !== 'measured') throw new Error(actual.kind);
    expect(actual.tied.map((session) => session.sessionId).sort()).toEqual([
      's1',
      's2',
    ]);
    expect(actual.usd).toBe(15);
    expect(actual.incomplete).toEqual([]);
    expect(actual.candidates).toBe(3);
    expect(actual.leftOut).toEqual([
      {
        couldBelong: false,
        reason: 'mayor coordination (never tied, D2)',
        sessionIds: ['m1'],
      },
    ]);
  });

  test('a tied session with a missing transcript makes it a lower bound with the reason', async () => {
    const {goal, readers} = chainWorld({
      m1: known(30),
      s1: known(10),
      s2: {
        commands: null,
        cost: {
          kind: 'unknown',
          lowerBoundUsd: null,
          reason: 'no transcript under /p',
        },
      },
    });
    const actual = await measureGoalActual(goal, readers);
    if (actual.kind !== 'measured') throw new Error(actual.kind);
    expect(actual.usd).toBe(10);
    expect(actual.incomplete).toEqual(['s2: no transcript under /p']);
  });

  test('a session whose chain could not be read is left out as could-belong, so the figure is a lower bound', async () => {
    const {goal, readers} = chainWorld({s1: known(10), s2: known(5)});
    const showBead = readers.attribution.showBead;
    const actual = await measureGoalActual(goal, {
      ...readers,
      attribution: {
        ...readers.attribution,
        showBead: (beadId) =>
          beadId === 'hb-m1'
            ? {kind: 'failed', reason: 'export unreadable'}
            : showBead(beadId),
      },
    });
    if (actual.kind !== 'measured') throw new Error(actual.kind);
    expect(actual.leftOut).toMatchObject([
      {couldBelong: true, sessionIds: ['m1']},
    ]);
    expect(actual.incomplete.join('\n')).toContain(
      '1 candidate session could not be tied or ruled out',
    );
  });
});

describe('pricing one session', () => {
  test('a missing transcript is unknown with the reason, never $0', async () => {
    mkdirSync(join(root, 'projects'), {recursive: true});
    const priced = await priceSession('nobody', env);
    expect(priced.cost).toMatchObject({
      kind: 'unknown',
      lowerBoundUsd: null,
    });
    expect(priced.cost.kind === 'unknown' && priced.cost.reason).toContain(
      'no transcript under',
    );
  });

  test('main plus subagents, each request once, with the typed commands', async () => {
    const dir = join(root, 'projects', '-x');
    const main = join(dir, 'sess.jsonl');
    mkdirSync(join(dir, 'sess', 'subagents'), {recursive: true});
    const assistant = (requestId: string, output: number) =>
      JSON.stringify({
        message: {
          id: `m-${requestId}`,
          model: 'claude-haiku-4-5',
          usage: {
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            input_tokens: 1000,
            output_tokens: output,
          },
        },
        requestId,
        timestamp: '2026-12-01T00:00:00Z',
        type: 'assistant',
      });
    writeFileSync(
      main,
      [
        JSON.stringify({
          message: {
            content:
              '<command-name>/conductor</command-name>\n<command-args>go</command-args>',
          },
          type: 'user',
        }),
        assistant('r1', 100),
      ].join('\n') + '\n',
    );
    writeFileSync(
      join(dir, 'sess', 'subagents', 'agent-a1.jsonl'),
      `${assistant('r2', 200)}\n${assistant('r1', 100)}\n`,
    );
    const priced = await priceSession('sess', env);
    expect(priced.commands).toEqual(['conductor']);
    const whole = await estimateTranscriptCost(main);
    expect(whole.estimate.requests).toBe(2);
    expect(priced.cost).toEqual({
      files: 2,
      kind: 'known',
      usd: whole.estimate.usd ?? -1,
    });
    expect(whole.estimate.usd ?? 0).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// First and latest, and the view
// ---------------------------------------------------------------------------

describe('thread estimates', () => {
  test('a re-estimate shows the first and the latest beside one actual', async () => {
    const here = beadsDirWith('repo', [{id: 'hb-goal', labels: GOAL_LABELS}]);
    record({args: args({usd: '40'}), here});
    record({args: args({basis: 'grew', usd: '60'}), here});
    const report = await gatherEstimates({
      actualReaders: chainWorld({s1: known(30), s2: known(15)}).readers,
      goalFilter: null,
      goalReaders: goalReaders(),
      ledger: readEstimatesLedger(env),
    });
    const [goal] = report.goals;
    expect(goal?.first.usd).toBe(40);
    expect(goal?.latest?.usd).toBe(60);
    expect(goal?.latest?.basis).toBe('grew');
    expect(goal?.recorded).toBe(2);
    const {exitCode, text} = renderEstimates(report, {
      goalFilter: null,
      style: PLAIN_STYLE,
    });
    expect(exitCode).toBe(0);
    expect(text).toContain('first estimate:   $40.00, 2 sessions');
    expect(text).toContain('latest estimate:  $60.00, 2 sessions');
    expect(text).toContain(
      'actual:           $45.00 over 2 sessions tied to this goal',
    );
    expect(text).toContain('1.13× the first estimate');
    expect(text).toContain('0.75× the latest estimate');
  });

  test('a lower bound reads "at least" in the view, the ratio too', async () => {
    const here = beadsDirWith('repo', [{id: 'hb-goal', labels: GOAL_LABELS}]);
    record({here});
    const report = await gatherEstimates({
      actualReaders: chainWorld({s1: known(30)}).readers,
      goalFilter: 'hb-goal',
      goalReaders: goalReaders(),
      ledger: readEstimatesLedger(env),
    });
    const {text} = renderEstimates(report, {
      goalFilter: 'hb-goal',
      style: PLAIN_STYLE,
    });
    expect(text).toMatch(/actual: +at least \$30\.00 over 2 sessions/);
    expect(text).toContain('why at least:');
    expect(text).toContain('s2: no price');
    expect(text).toContain('at least 0.75× the first estimate');
  });
});

describe('fix round: no tied session, and the old request shape', () => {
  const viewOf = async (
    goal: Parameters<typeof measureGoalActual>[0],
    readers: ActualReaders,
  ) => {
    const actual = await measureGoalActual(goal, readers);
    const line = {
      at: '2026-12-03T12:00:00.000Z',
      basis: 'b',
      beadsDir: '/x/.beads',
      goal: goal.id,
      repo: 'x',
      sessionBeadId: null,
      sessionId: null,
      sessions: null,
      usd: 40,
    };
    const {text} = renderEstimates(
      {
        goals: [
          {
            actual,
            first: line,
            goal: {bead: goal, kind: 'found'},
            goalId: goal.id,
            latest: null,
            recorded: 1,
          },
        ],
        ledger: {entries: [], kind: 'read', malformed: [], path: '/l'},
      },
      {goalFilter: null, style: PLAIN_STYLE},
    );
    return {actual, text};
  };

  test('F1: zero candidates is no figure at all, never $0.00 as a whole', async () => {
    const {goal, readers} = chainWorld({s1: known(10)});
    const {actual, text} = await viewOf(
      {...goal, labels: ['request']},
      readers,
    );
    expect(actual).toMatchObject({candidates: 0, kind: 'none-tied', usd: null});
    expect(text).toContain('no session is tied to this goal yet');
    expect(text).not.toContain('$0.00');
    expect(text).not.toContain('×');
  });

  test('F1: candidates all left out keep their reasons, with no dollars', async () => {
    const {goal, readers} = chainWorld({m1: known(30)});
    const {actual, text} = await viewOf(
      {...goal, labels: ['request', 'sid:m1']},
      readers,
    );
    expect(actual).toMatchObject({candidates: 1, kind: 'none-tied', usd: null});
    expect(text).toContain('no session is tied to this goal yet');
    expect(text).toContain('1: mayor coordination (never tied, D2)');
    expect(text).not.toContain('$0.00');
    expect(text).not.toContain('×');
  });

  test('F2: an old-shape goal (child of a session bead, no sid:) takes that session and its chain', async () => {
    const {goal, readers} = chainWorld({s1: known(10), s2: known(5)});
    const actual = await measureGoalActual(
      {...goal, labels: ['request'], parentIds: ['hb-s1']},
      readers,
    );
    if (actual.kind !== 'measured') throw new Error(actual.kind);
    expect(actual.candidates).toBe(2);
    expect(actual.usd).toBe(15);
  });
});
