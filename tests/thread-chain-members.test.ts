/**
 * home-base-5igc3.87: continue-request's read loads only the named session's
 * chain, by the fold's either-half link rule (chain-members.ts), and falls
 * back to the whole read, saying why, whenever that chain may be short.
 *
 * Invented sessions only. The sessions index, each session bead's labels and
 * the inbox read all come through `readSessionQuestions`'s seams, so no test
 * reads his inbox, a beads export or the sessions index. The "whole read" a
 * chain read is compared with is `unitReadOf` over every invented session,
 * which is what the read did before home-base-5igc3.87.
 *
 * NEGATIVE CONTROLS (run by hand 2026-12-11, recorded on home-base-5igc3.87):
 * - readSessionQuestions passing `sessionIds: null` always: (1) and the four
 *   tests that check the ids loaded fail (5 of 19).
 * - chainComponent linking from `continues:` only (the walk's rule): the
 *   `continued-by:`-only half-written link and the two pure link tests fail
 *   (3 of 19). The G1 test writes both halves, so it passes under this one.
 * - chainComponent ignoring unknown labels: the export-gap test, the
 *   another-chain unreadable test, the pure unknown test and the refusal's
 *   questionsRead test fail (4 of 19).
 * - chainSessionsPlan reading the chain with no session bead found: the
 *   no-session-bead test fails (1 of 19).
 * - chainSessionsPlan reading the chain on an unreadable index: that test
 *   fails (1 of 19).
 */

import type {
  IndexRead,
  UnitQuestionInput,
  UnitSessionInput,
} from '../src/thread/blocking-units';
import type {BeadLabelsRead} from '../src/thread/chain-members';
import type {ChainRead, UnitSessionsRead} from '../src/thread/continue-request';
import type {SessionIndexRead} from '../src/thread/session-index';

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {
  chainComponent,
  chainSessionsPlan,
  indexedSessionBeads,
  readBeadLabels,
} from '../src/thread/chain-members';
import {
  continueHeartbeatPath,
  continueRequest,
  continueRequestsDir,
  readSessionQuestions,
  unitReadOf,
} from '../src/thread/continue-request';
import {indexParsedExport, parseExport} from '../src/thread/session-tree';

const NOW = new Date('2030-01-01T12:00:00.000Z');
const INDEX_OK: IndexRead = {corruptLines: 0, kind: 'read', missing: false};
const BEADS_DIR = '/invented/repo/.beads';

// Session ids: the named head, its predecessors, and an unrelated chain.
const S1 = 'a1111111-1111-4111-8111-111111111111';
const S2 = 'a2222222-2222-4222-8222-222222222222';
const S3 = 'a3333333-3333-4333-8333-333333333333';
const U1 = 'b1111111-1111-4111-8111-111111111111';
const U2 = 'b2222222-2222-4222-8222-222222222222';
const LONE = 'c1111111-1111-4111-8111-111111111111';

function unitQ(
  id: string,
  qid: number,
  o: Partial<UnitQuestionInput> = {},
): UnitQuestionInput {
  return {
    closeReason: null,
    description: null,
    id,
    labels: ['ask', `qid:${qid}`],
    priority: 1,
    status: 'open',
    title: `Invented question ${id}`,
    ...o,
  };
}

function session(
  sessionId: string,
  o: {
    bead: null | string;
    createdAt?: string;
    labels: string[];
    lastActivityAt: string;
    questions?: UnitQuestionInput[];
    section: string;
  },
): UnitSessionInput {
  return {
    beadId: o.bead,
    ...(o.createdAt == null ? {} : {createdAt: o.createdAt}),
    labels: o.labels,
    lastActivityAt: o.lastActivityAt,
    model: {
      beadsProblems: [],
      exportBehind: false,
      questions: o.questions ?? [],
      sessionBeadFound: o.bead != null,
      sessionMissing: null,
    },
    pickup: {kind: 'read', words: null},
    section: o.section,
    sessionId,
    tracked: o.bead != null,
    unreadable: null,
  };
}

const ANSWERED = unitQ('demo-a1', 900, {
  closeReason: 'answer: b: the second one',
  status: 'closed',
  title: 'Which one?',
});
const LEFT_BLOCKING = unitQ('demo-q7', 907, {title: 'Left blocking one'});
const UNRELATED_Q = unitQ('demo-u9', 990, {title: 'Another chain'});

/** An unrelated chain (U1 → U2) and a lone session, never in S2's chain. */
function strangers(): UnitSessionInput[] {
  return [
    session(U1, {
      bead: 'demo-u1',
      labels: ['continued-by:demo-u2'],
      lastActivityAt: '2030-01-01T08:00:00.000Z',
      questions: [UNRELATED_Q],
      section: 'handedOff',
    }),
    session(U2, {
      bead: 'demo-u2',
      labels: ['continues:demo-u1'],
      lastActivityAt: '2030-01-01T10:30:00.000Z',
      section: 'needsYou',
    }),
    session(LONE, {
      bead: 'demo-lone',
      labels: [],
      lastActivityAt: '2030-01-01T07:00:00.000Z',
      section: 'needsYou',
    }),
  ];
}

/** A world: every session, and the beads no export holds. */
interface World {
  /** Bead ids whose labels no export holds. */
  notInExport?: readonly string[];
  sessions: UnitSessionInput[];
}

function indexOf(sessions: readonly UnitSessionInput[]): SessionIndexRead {
  return {
    corrupt: [],
    kind: 'read',
    path: '/invented/sessions.jsonl',
    sessions: sessions.flatMap((entry) =>
      entry.beadId == null
        ? []
        : [
            {
              newestAt: '2030-01-01T00:00:00.000Z',
              sessionId: entry.sessionId,
              sightings: [
                {
                  at: '2030-01-01T00:00:00.000Z',
                  beadId: entry.beadId,
                  beadsDir: BEADS_DIR,
                  branch: 'main',
                  checkoutPath: '/invented/repo',
                  event: 'created' as const,
                  repo: 'repo',
                  sessionId: entry.sessionId,
                },
              ],
            },
          ],
    ),
  };
}

interface Run {
  /** What the inbox reader was asked for, each call. */
  calls: (null | string[])[];
  read: ChainRead;
}

async function chainRead(
  world: World,
  sessionId: string,
  index: SessionIndexRead = indexOf(world.sessions),
): Promise<Run> {
  const calls: (null | string[])[] = [];
  const labelsOf = new Map(
    world.sessions.flatMap((entry) =>
      entry.beadId == null ? [] : [[entry.beadId, entry.labels ?? []]],
    ),
  );
  const read = await readSessionQuestions({
    cwd: '/invented/repo',
    env: {},
    now: NOW,
    readers: {
      readIndex: () => index,
      readLabels: (bead): BeadLabelsRead =>
        world.notInExport?.includes(bead.beadId) === true
          ? {
              kind: 'unreadable',
              reason: `${bead.beadId} is in no export of ${BEADS_DIR}`,
            }
          : {kind: 'read', labels: labelsOf.get(bead.beadId) ?? []},
      readSessions: (input): Promise<UnitSessionsRead> => {
        const ids = input.sessionIds;
        calls.push(ids == null ? null : [...ids]);
        return Promise.resolve({
          index: INDEX_OK,
          kind: 'read',
          sessions: world.sessions.filter(
            (entry) => ids == null || ids.has(entry.sessionId.toLowerCase()),
          ),
        });
      },
    },
    sessionId,
  });
  return {calls, read};
}

function wholeRead(world: World, sessionId: string): ChainRead {
  return unitReadOf({index: INDEX_OK, sessionId, sessions: world.sessions});
}

/** The read without how it was read, for comparing with the whole read. */
function withoutReadWith(read: ChainRead): ChainRead {
  const {readWith: _readWith, ...rest} = read;
  return rest;
}

const sorted = (ids: readonly string[] | null): null | string[] =>
  ids == null ? null : [...ids].sort();

/** G1: S2 continues S1 (both halves written); S1 still holds an open question. */
function g1World(): World {
  return {
    sessions: [
      session(S2, {
        bead: 'demo-s2',
        labels: ['continues:demo-s1'],
        lastActivityAt: '2030-01-01T11:00:00.000Z',
        questions: [ANSWERED],
        section: 'needsYou',
      }),
      session(S1, {
        bead: 'demo-s1',
        labels: ['continued-by:demo-s2'],
        lastActivityAt: '2030-01-01T09:00:00.000Z',
        questions: [LEFT_BLOCKING],
        section: 'handedOff',
      }),
      ...strangers(),
    ],
  };
}

describe('chainComponent: the fold link rule, from either half', () => {
  test('a link written on either bead joins the two', () => {
    expect(
      chainComponent({
        beads: [
          {beadId: 'b3', labels: ['continues:b2']},
          {beadId: 'b2', labels: []},
          {beadId: 'b1', labels: ['continued-by:b2']},
          {beadId: 'x', labels: []},
        ],
        start: 'b3',
      }),
    ).toEqual({beadIds: ['b3', 'b2', 'b1'], kind: 'component'});
  });

  test('a fork: both successors and their predecessor are one component', () => {
    expect(
      chainComponent({
        beads: [
          {beadId: 'p', labels: ['continued-by:a', 'continued-by:b']},
          {beadId: 'a', labels: ['continues:p']},
          {beadId: 'b', labels: []},
        ],
        start: 'a',
      }),
    ).toEqual({beadIds: ['a', 'p', 'b'], kind: 'component'});
  });

  test('a bead with unknown labels makes the component unknown, linked or not', () => {
    expect(
      chainComponent({
        beads: [
          {beadId: 'a', labels: []},
          {beadId: 'far', labels: null},
        ],
        start: 'a',
      }),
    ).toEqual({kind: 'unknown', unreadable: ['far']});
  });

  test('a bead only a label names (not in the index) is kept in the component', () => {
    expect(
      chainComponent({
        beads: [{beadId: 'a', labels: ['continues:gone']}],
        start: 'a',
      }),
    ).toEqual({beadIds: ['a', 'gone'], kind: 'component'});
  });
});

describe('readSessionQuestions loads only the named session’s chain (home-base-5igc3.87)', () => {
  test('(1) the inbox reader is called with exactly the component’s session ids', async () => {
    const run = await chainRead(g1World(), S2);
    expect(run.calls).toHaveLength(1);
    expect(sorted(run.calls[0] ?? null)).toEqual(sorted([S2, S1]));
    expect(run.read.readWith).toEqual({
      read: 'chain',
      sessionsLoaded: 2,
      wholeBecause: null,
    });
  });

  test('(3) G1: the earlier session’s question is read, and the chain read equals the whole read', async () => {
    const world = g1World();
    const run = await chainRead(world, S2);
    expect(run.read.kind).toBe('read');
    expect(
      run.read.kind === 'read'
        ? run.read.questions.map((q) => [q.beadId, q.leftOnEarlierSession])
        : null,
    ).toEqual([
      ['demo-a1', false],
      ['demo-q7', true],
    ]);
    expect(withoutReadWith(run.read)).toEqual(wholeRead(world, S2));
  });

  test('(3) a half-written link, only `continues:` on the newer bead: same as the whole read', async () => {
    const world: World = {
      sessions: [
        session(S2, {
          bead: 'demo-s2',
          labels: ['continues:demo-s1'],
          lastActivityAt: '2030-01-01T11:00:00.000Z',
          questions: [ANSWERED],
          section: 'needsYou',
        }),
        session(S1, {
          bead: 'demo-s1',
          labels: [],
          lastActivityAt: '2030-01-01T09:00:00.000Z',
          questions: [LEFT_BLOCKING],
          section: 'needsYou',
        }),
        ...strangers(),
      ],
    };
    const run = await chainRead(world, S2);
    expect(sorted(run.calls[0] ?? null)).toEqual(sorted([S2, S1]));
    expect(run.read.readWith?.read).toBe('chain');
    expect(withoutReadWith(run.read)).toEqual(wholeRead(world, S2));
  });

  test('(3) a half-written link, only `continued-by:` on the older bead: the older session is loaded and its question read', async () => {
    const world: World = {
      sessions: [
        session(S2, {
          bead: 'demo-s2',
          labels: [],
          lastActivityAt: '2030-01-01T11:00:00.000Z',
          questions: [ANSWERED],
          section: 'needsYou',
        }),
        session(S1, {
          bead: 'demo-s1',
          labels: ['continued-by:demo-s2'],
          lastActivityAt: '2030-01-01T09:00:00.000Z',
          questions: [LEFT_BLOCKING],
          section: 'handedOff',
        }),
        ...strangers(),
      ],
    };
    const run = await chainRead(world, S2);
    expect(sorted(run.calls[0] ?? null)).toEqual(sorted([S2, S1]));
    expect(
      run.read.kind === 'read' ? run.read.questions.map((q) => q.beadId) : null,
    ).toEqual(['demo-a1', 'demo-q7']);
    expect(withoutReadWith(run.read)).toEqual(wholeRead(world, S2));
  });

  test('(3) a fork: the predecessor naming two successors goes with the newest, as in the whole read', async () => {
    const world: World = {
      sessions: [
        session(S1, {
          bead: 'demo-s1',
          createdAt: '2030-01-01T06:00:00.000Z',
          labels: ['continued-by:demo-s2', 'continued-by:demo-s3'],
          lastActivityAt: '2030-01-01T09:00:00.000Z',
          questions: [LEFT_BLOCKING],
          section: 'handedOff',
        }),
        session(S2, {
          bead: 'demo-s2',
          createdAt: '2030-01-01T07:00:00.000Z',
          labels: ['continues:demo-s1'],
          lastActivityAt: '2030-01-01T10:00:00.000Z',
          section: 'needsYou',
        }),
        session(S3, {
          bead: 'demo-s3',
          createdAt: '2030-01-01T08:00:00.000Z',
          labels: ['continues:demo-s1'],
          lastActivityAt: '2030-01-01T11:00:00.000Z',
          questions: [ANSWERED],
          section: 'needsYou',
        }),
        ...strangers(),
      ],
    };
    for (const named of [S2, S3]) {
      const run = await chainRead(world, named);
      expect(sorted(run.calls[0] ?? null)).toEqual(sorted([S1, S2, S3]));
      expect(withoutReadWith(run.read)).toEqual(wholeRead(world, named));
    }
    // The fold puts S1 with its newest successor, S3.
    const s3 = await chainRead(world, S3);
    expect(
      s3.read.kind === 'read' ? s3.read.questions.map((q) => q.beadId) : null,
    ).toEqual(['demo-a1', 'demo-q7']);
  });

  test('(3) a member whose bead is not in its export: the whole inbox is read, and why is named', async () => {
    const world: World = {...g1World(), notInExport: ['demo-s1']};
    const run = await chainRead(world, S2);
    expect(run.calls).toEqual([null]);
    expect(run.read.readWith?.read).toBe('whole');
    expect(run.read.readWith?.wholeBecause).toContain(
      '1 session bead of the sessions index could not be read from its export',
    );
    expect(run.read.readWith?.wholeBecause).toContain('demo-s1');
    expect(withoutReadWith(run.read)).toEqual(wholeRead(world, S2));
  });
});

describe('readSessionQuestions falls back to the whole read, and says why (home-base-5igc3.87)', () => {
  test('(2) the sessions index cannot be read', async () => {
    const run = await chainRead(g1World(), S2, {
      error: 'EACCES: invented',
      kind: 'failed',
      path: '/invented/sessions.jsonl',
    });
    expect(run.calls).toEqual([null]);
    expect(run.read.readWith).toEqual({
      read: 'whole',
      sessionsLoaded: 5,
      wholeBecause:
        'the sessions index /invented/sessions.jsonl could not be read: EACCES: invented',
    });
  });

  test('(2) there is no sessions index', async () => {
    const run = await chainRead(g1World(), S2, {
      kind: 'missing',
      path: '/invented/sessions.jsonl',
    });
    expect(run.calls).toEqual([null]);
    expect(run.read.readWith?.wholeBecause).toBe(
      'there is no sessions index at /invented/sessions.jsonl',
    );
  });

  test('(2) the named session has no session bead in the index', async () => {
    const world = g1World();
    const index = indexOf(world.sessions.filter((s) => s.sessionId !== S2));
    const run = await chainRead(world, S2, index);
    expect(run.calls).toEqual([null]);
    expect(run.read.readWith?.wholeBecause).toBe(
      `the sessions index records no session bead for session ${S2}`,
    );
  });

  test('(2) a session bead of ANOTHER chain is unreadable: the whole inbox is read, never a chain that may be short', async () => {
    const run = await chainRead({...g1World(), notInExport: ['demo-u1']}, S2);
    expect(run.calls).toEqual([null]);
    expect(run.read.readWith?.read).toBe('whole');
    expect(run.read.readWith?.wholeBecause).toContain('demo-u1');
  });
});

describe('the session beads of the index and their labels', () => {
  test('each session’s newest `created` sighting, its own .beads first, sessions sharing a bead together', () => {
    const read = indexOf(g1World().sessions);
    if (read.kind !== 'read') throw new Error('invented index');
    const [first] = read.sessions;
    const [created] = first?.sightings ?? [];
    if (first == null || created == null) throw new Error('invented index');
    first.sightings.push({
      ...created,
      at: '2029-12-31T00:00:00.000Z',
      beadId: 'demo-other',
      beadsDir: '/invented/other/.beads',
      event: 'adopted-in',
    });
    const beads = indexedSessionBeads(read.sessions);
    expect(beads[0]).toEqual({
      beadId: 'demo-s2',
      beadsDirs: [BEADS_DIR, '/invented/other/.beads'],
      sessionIds: [S2],
    });
    expect(beads.map((bead) => bead.beadId)).toEqual([
      'demo-s2',
      'demo-s1',
      'demo-u1',
      'demo-u2',
      'demo-lone',
    ]);
  });

  test('readBeadLabels: the newest record over every export, or unreadable with why', () => {
    const line = (labels: string[], updatedAt: string): string =>
      JSON.stringify({
        created_at: '2030-01-01T00:00:00Z',
        id: 'demo-s1',
        issue_type: 'task',
        labels,
        priority: 2,
        status: 'open',
        title: 'Invented session bead',
        updated_at: updatedAt,
      });
    const exports = new Map([
      [
        '/a/.beads',
        indexParsedExport(
          parseExport('/a/issues.jsonl', line(['old'], '2030-01-01T01:00:00Z')),
          '/a/.beads',
        ),
      ],
      [
        '/b/.beads',
        indexParsedExport(
          parseExport(
            '/b/issues.jsonl',
            line(['continues:demo-s0'], '2030-01-01T02:00:00Z'),
          ),
          '/b/.beads',
        ),
      ],
    ]);
    const readIndex = (dir: string) =>
      exports.get(dir) ?? {
        kind: 'failed' as const,
        path: `${dir}/issues.jsonl`,
        reason: `no export in ${dir}`,
      };
    expect(
      readBeadLabels({
        beadId: 'demo-s1',
        beadsDirs: ['/a/.beads', '/gone/.beads', '/b/.beads'],
        readIndex,
      }),
    ).toEqual({kind: 'read', labels: ['continues:demo-s0']});
    expect(
      readBeadLabels({
        beadId: 'demo-s1',
        beadsDirs: ['/gone/.beads'],
        readIndex,
      }),
    ).toEqual({
      kind: 'unreadable',
      reason: 'demo-s1 could not be read: no export in /gone/.beads',
    });
    expect(
      readBeadLabels({beadId: 'demo-zz', beadsDirs: ['/a/.beads'], readIndex}),
    ).toEqual({
      kind: 'unreadable',
      reason: 'demo-zz is in no export of /a/.beads',
    });
  });

  test('chainSessionsPlan maps the component back to its sessions, the named session first', () => {
    const world = g1World();
    expect(
      chainSessionsPlan({
        index: indexOf(world.sessions),
        readLabels: (bead) => ({
          kind: 'read',
          labels:
            world.sessions.find((s) => s.beadId === bead.beadId)?.labels ?? [],
        }),
        sessionId: S2.toUpperCase(),
      }),
    ).toEqual({kind: 'chain', sessionIds: [S2, S1]});
  });
});

// ---------------------------------------------------------------------------
// continue-request's JSON output says which read ran (in a temporary state
// folder and user config; the questions come through the readers above).
// ---------------------------------------------------------------------------

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function tempWorld(): {cwd: string; env: Record<string, string>} {
  const root = mkdtempSync(join(tmpdir(), 'chain-members-'));
  dirs.push(root);
  const cwd = join(root, 'repo');
  mkdirSync(cwd, {recursive: true});
  writeFileSync(join(cwd, 'justin-sdk.config.json'), '{}\n');
  const config = join(root, 'config');
  mkdirSync(join(config, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(config, 'justin-sdk', 'config.json'),
    '{"componentConfig":{"thread":{"continueOnAnswers":true}}}',
  );
  const env = {
    HOME: join(root, 'home'),
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(root, 'state'),
    XDG_CONFIG_HOME: config,
  };
  mkdirSync(join(continueRequestsDir(env), 'mod'), {recursive: true});
  writeFileSync(
    continueHeartbeatPath(env, S2),
    JSON.stringify({
      at: NOW.toISOString(),
      pid: null,
      sessionId: S2,
      version: 1,
    }),
  );
  return {cwd, env};
}

describe('continue-request carries which read ran', () => {
  test('a dry run over the chain read says read chain, and lists the earlier session’s question', async () => {
    const w = tempWorld();
    const world = g1World();
    const result = await continueRequest({
      answered: ['Q900'],
      cwd: w.cwd,
      dryRun: true,
      env: w.env,
      now: NOW,
      readQuestions: async (input) =>
        (await chainRead(world, input.sessionId)).read,
      sessionId: S2,
    });
    expect(result.outcome).toBe('dryRun');
    expect(result.questionsRead).toEqual({
      read: 'chain',
      sessionsLoaded: 2,
      wholeBecause: null,
    });
    expect(result.blocking.map((entry) => entry.id)).toEqual(['Q907']);
    const json = JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
    expect(json.questionsRead).toEqual(result.questionsRead);
  });

  test('a refusal after the read still says which read ran', async () => {
    const w = tempWorld();
    const world: World = {...g1World(), notInExport: ['demo-u2']};
    const result = await continueRequest({
      answered: ['Q999'],
      cwd: w.cwd,
      dryRun: true,
      env: w.env,
      now: NOW,
      readQuestions: async (input) =>
        (await chainRead(world, input.sessionId)).read,
      sessionId: S2,
    });
    expect(result.outcome).toBe('refused');
    expect(result.questionsRead?.read).toBe('whole');
    expect(result.questionsRead?.wholeBecause).toContain('demo-u2');
  });
});
