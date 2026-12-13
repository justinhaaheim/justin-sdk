/**
 * The per-unit blocking list (home-base-5igc3.75 S1), on invented sessions
 * only: every input is built here, so no test reads an inbox, a beads
 * database or the sessions index.
 *
 * NEGATIVE CONTROLS: `bun run test:blockers:controls` from home-base's root
 * breaks each W rule, each not-placed cause, the placing and the groups in
 * blocking-units.ts in turn, runs this file, and names the tests that failed.
 */

import type {
  BlockingUnit,
  IndexRead,
  UnitQuestionInput,
  UnitSessionInput,
} from '../src/thread/blocking-units';

import {describe, expect, test} from 'bun:test';

import {renderAskDescription} from '../src/thread/ask-format';
import {
  blockingGroupOf,
  blockingUnits,
  countCheck,
  verdictOf,
} from '../src/thread/blocking-units';

const INDEX: IndexRead = {corruptLines: 0, kind: 'read', missing: false};

function ask(defaultText: null | string, form: 'answer' | 'do' = 'answer') {
  return renderAskDescription({
    context: ['Invented context.'],
    default:
      defaultText == null
        ? {kind: 'none', why: 'the session stops here'}
        : {kind: 'text', text: defaultText},
    form,
    header: null,
    options: [],
    recommended: null,
  });
}

function q(
  id: string,
  o: Partial<UnitQuestionInput> & {qid?: number} = {},
): UnitQuestionInput {
  const {qid, ...rest} = o;
  return {
    closeReason: null,
    description: ask('I go ahead with the invented default.'),
    id,
    labels: [
      ...(qid == null ? [] : [`qid:${qid}`]),
      'default-judged',
      `to:${id.split('-q')[0]}-r1`,
    ],
    priority: 2,
    status: 'open',
    title: `Invented question ${id}`,
    ...rest,
  };
}

type SessionSpec = {
  bead: null | string;
  exportBehind?: boolean | null;
  labels?: string[];
  lastActivityAt?: string;
  model?: false;
  pickup?: UnitSessionInput['pickup'];
  problems?: null | string[];
  questions?: UnitQuestionInput[];
  section?: string;
  sessionBeadFound?: boolean | null;
  tracked?: boolean;
};

function s(sessionId: string, spec: SessionSpec): UnitSessionInput {
  return {
    beadId: spec.bead,
    labels: spec.labels ?? [],
    lastActivityAt: spec.lastActivityAt ?? '2030-01-01T10:00:00.000Z',
    model:
      spec.model === false
        ? null
        : {
            beadsProblems: spec.problems === undefined ? [] : spec.problems,
            exportBehind:
              spec.exportBehind === undefined ? false : spec.exportBehind,
            questions: spec.questions ?? [],
            sessionBeadFound:
              spec.sessionBeadFound === undefined
                ? spec.tracked !== false
                : spec.sessionBeadFound,
            sessionMissing: null,
          },
    pickup: spec.pickup ?? {kind: 'read', words: null},
    section: spec.section ?? 'needsYou',
    sessionId,
    tracked: spec.tracked ?? true,
    unreadable: spec.model === false ? 'its beads could not be read' : null,
  };
}

function run(
  sessions: UnitSessionInput[],
  keys: Record<string, string> = {},
  index: IndexRead = INDEX,
) {
  return blockingUnits({
    chainKeyOf: (head) => keys[head] ?? null,
    index,
    sessions,
  });
}

function unitOf(result: ReturnType<typeof run>, key: string): BlockingUnit {
  const found = result.units.find((unit) => unit.key === key);
  if (found == null) throw new Error(`no unit ${key}`);
  return found;
}

function check(unit: BlockingUnit, id: string) {
  const found = unit.checks.find((entry) => entry.id === id);
  if (found == null) throw new Error(`no check ${id}`);
  return found;
}

/** A two-session chain: s1 handed off to s2, keyed by its root. */
function chain(o: {
  head?: Partial<SessionSpec>;
  headQuestions?: UnitQuestionInput[];
  old?: Partial<SessionSpec>;
  oldQuestions?: UnitQuestionInput[];
}): UnitSessionInput[] {
  return [
    s('sid-head', {
      bead: 'demo-s2',
      labels: ['continues:demo-s1'],
      questions: o.headQuestions ?? [],
      ...o.head,
    }),
    s('sid-old', {
      bead: 'demo-s1',
      labels: ['continued-by:demo-s2'],
      lastActivityAt: '2030-01-01T08:00:00.000Z',
      questions: o.oldQuestions ?? [],
      section: 'handedOff',
      ...o.old,
    }),
  ];
}

const CHAIN_KEY = {'sid-head': 'demo-s1'};

describe('the unit', () => {
  test('an unfinished chain is one unit, keyed by the chain key, its head the newest session', () => {
    const result = run(chain({headQuestions: [q('demo-q1')]}), CHAIN_KEY);
    expect(result.units).toHaveLength(1);
    const unit = unitOf(result, 'demo-s1');
    expect(unit.kind).toBe('chain');
    expect(unit.head).toEqual({
      sessionBeadId: 'demo-s2',
      sessionId: 'sid-head',
    });
    expect(unit.memberSessionIds).toEqual(['sid-head', 'sid-old']);
    expect(unit.whole).toBe(true);
  });

  test('any other unfinished head is a unit of its own session: its bead id, else its session id', () => {
    const result = run([
      s('sid-a', {bead: 'demo-a1', questions: [q('demo-a-q1')]}),
      s('sid-b', {bead: null, tracked: false}),
    ]);
    expect(result.units.map((unit) => [unit.key, unit.kind])).toEqual([
      ['demo-a1', 'session'],
      ['sid-b', 'session'],
    ]);
  });

  test('G1 (J3 a): a question left on an earlier member is listed and marked; a carried one is listed once, on the head', () => {
    const carried = q('demo-q1', {priority: 1, qid: 301});
    const result = run(
      chain({
        headQuestions: [carried],
        oldQuestions: [carried, q('demo-q7', {qid: 307}), q('demo-q8')],
      }),
      CHAIN_KEY,
    );
    const unit = unitOf(result, 'demo-s1');
    expect(
      unit.questions.map((question) => [
        question.beadId,
        question.id,
        question.sessionId,
        question.leftOnEarlierSession,
      ]),
    ).toEqual([
      ['demo-q1', 'Q301', 'sid-head', false],
      ['demo-q7', 'Q307', 'sid-old', true],
      ['demo-q8', 'demo-q8', 'sid-old', true],
    ]);
    expect(unit.whole).toBe(true);
    expect(result.counts).toEqual({inLoad: 3, notPlaced: 0, placed: 3});
  });

  test('each question carries its requests from its to: labels, and null when its labels are unknown', () => {
    const result = run([
      s('sid-a', {
        bead: 'demo-a1',
        questions: [
          q('demo-q1', {labels: ['to:demo-r1', 'to:demo-9ihcl:1']}),
          q('demo-q2', {labels: null}),
        ],
      }),
    ]);
    const [first, second] = unitOf(result, 'demo-a1').questions;
    expect(first?.requestIds).toEqual(['demo-r1', 'demo-9ihcl.1']);
    expect(second?.requestIds).toBeNull();
  });

  test('a carried question on two unit heads goes to the head with the newer activity', () => {
    const shared = q('demo-q1');
    const result = run([
      s('sid-old-head', {
        bead: 'demo-a1',
        lastActivityAt: '2030-01-01T01:00:00.000Z',
        questions: [shared],
      }),
      s('sid-new-head', {
        bead: 'demo-b1',
        lastActivityAt: '2030-01-01T09:00:00.000Z',
        questions: [shared],
      }),
    ]);
    expect(unitOf(result, 'demo-b1').questions.map((x) => x.beadId)).toEqual([
      'demo-q1',
    ]);
    expect(unitOf(result, 'demo-a1').questions).toEqual([]);
    expect(unitOf(result, 'demo-a1').whole).toBe(true);
    expect(result.counts).toEqual({inLoad: 1, notPlaced: 0, placed: 1});
  });
});

describe('blocking, in two groups (J1 a)', () => {
  test('B1 is "blocking"; B2, B3 and B4 are "its default cannot be taken"; the rest null', () => {
    expect(blockingGroupOf('B1')).toBe('blocking');
    expect(blockingGroupOf('B2')).toBe('defaultCannotBeTaken');
    expect(blockingGroupOf('B3')).toBe('defaultCannotBeTaken');
    expect(blockingGroupOf('B4')).toBe('defaultCannotBeTaken');
    const cases: [UnitQuestionInput, null | string][] = [
      [q('x-q0', {priority: 0}), 'B1 blocking'],
      [q('x-q1', {priority: 1}), 'B1 blocking'],
      [q('x-q2', {priority: null}), 'B2 defaultCannotBeTaken'],
      [
        q('x-q3', {labels: ['risky-default'], priority: 3}),
        'B3 defaultCannotBeTaken',
      ],
      [q('x-q4', {labels: [], priority: 2}), 'B3 defaultCannotBeTaken'],
      [q('x-q5', {labels: null, priority: 2}), 'B3 defaultCannotBeTaken'],
      [
        q('x-q6', {
          closeReason: 'archived: by Justin; no answer was given',
          labels: ['archived'],
          priority: 0,
          status: 'closed',
        }),
        'B4 defaultCannotBeTaken',
      ],
      [q('x-q7', {priority: 2}), null],
      [q('x-q8', {description: ask('x', 'do'), labels: [], priority: 2}), null],
      [q('x-q9', {priority: 4}), null],
    ];
    for (const [question, expected] of cases) {
      const verdict = verdictOf(question);
      expect(verdict == null ? null : `${verdict.rule} ${verdict.group}`).toBe(
        expected,
      );
    }
  });

  test('a unit lists the blocking group first, then the other group, then the rest, and counts each', () => {
    const result = run([
      s('sid-a', {
        bead: 'demo-a1',
        questions: [
          q('demo-q1'),
          q('demo-q2', {labels: ['risky-default']}),
          q('demo-q3', {priority: 0}),
        ],
      }),
    ]);
    const unit = unitOf(result, 'demo-a1');
    expect(unit.questions.map((x) => x.beadId)).toEqual([
      'demo-q3',
      'demo-q2',
      'demo-q1',
    ]);
    expect(unit.counts).toEqual({
      blocking: 1,
      defaultCannotBeTaken: 1,
      questions: 3,
    });
  });

  test('an answered or otherwise closed question is not listed; one archived without an answer is', () => {
    const result = run([
      s('sid-a', {
        bead: 'demo-a1',
        questions: [
          q('demo-q1', {closeReason: 'answer: a: Yes', status: 'closed'}),
          q('demo-q2', {closeReason: 'not needed', status: 'closed'}),
          q('demo-q3', {status: 'tombstone'}),
          q('demo-q4', {
            closeReason: 'archived: by Justin; no answer was given',
            labels: ['archived'],
            status: 'closed',
          }),
        ],
      }),
    ]);
    const unit = unitOf(result, 'demo-a1');
    expect(unit.questions.map((x) => [x.beadId, x.state])).toEqual([
      ['demo-q4', 'archivedUnanswered'],
    ]);
    expect(result.counts.inLoad).toBe(1);
  });
});

describe('W1: the sessions index', () => {
  test('a clean index passes', () => {
    expect(check(unitOf(run(chain({}), CHAIN_KEY), 'demo-s1'), 'W1').ok).toBe(
      true,
    );
  });

  test('an index that could not be checked fails with its reason', () => {
    const unit = unitOf(
      run(chain({}), CHAIN_KEY, {kind: 'unknown', reason: 'not carried'}),
      'demo-s1',
    );
    expect(check(unit, 'W1')).toEqual({
      id: 'W1',
      ok: false,
      reasons: [
        'whether the sessions index was read whole is not known: not carried',
      ],
    });
    expect(unit.whole).toBe(false);
  });

  test('a missing index and corrupt lines each fail', () => {
    const unit = unitOf(
      run(chain({}), CHAIN_KEY, {corruptLines: 2, kind: 'read', missing: true}),
      'demo-s1',
    );
    expect(check(unit, 'W1').reasons).toEqual([
      'the sessions index does not exist, so no session was read',
      '2 lines of the sessions index could not be parsed, so their sessions are not in this load',
    ]);
    expect(unit.whole).toBe(false);
  });
});

describe('W2: every member loaded, not only the head', () => {
  const cases: [string, Partial<SessionSpec>, string][] = [
    [
      'no model',
      {model: false},
      'were not loaded: its beads could not be read',
    ],
    ['the export behind', {exportBehind: true}, 'is behind its database'],
    [
      'export behind not carried',
      {exportBehind: null},
      'behind its database is not known',
    ],
    [
      'a beads problem',
      {problems: ['line 3 is not JSON']},
      'could not be read: line 3 is not JSON',
    ],
    [
      'beads problems not carried',
      {problems: null},
      'without problems is not known',
    ],
    ['the session bead not found', {sessionBeadFound: false}, 'was not found'],
    [
      'the session bead not carried',
      {sessionBeadFound: null},
      'was found is not known',
    ],
  ];
  for (const [name, old, words] of cases) {
    test(`${name} on the earlier member fails W2 alone`, () => {
      const unit = unitOf(run(chain({old}), CHAIN_KEY), 'demo-s1');
      const w2 = check(unit, 'W2');
      expect(w2.ok).toBe(false);
      expect(w2.reasons).toHaveLength(1);
      expect(w2.reasons[0]).toContain('session sid-old');
      expect(w2.reasons[0]).toContain(words);
      expect(unit.checks.filter((entry) => !entry.ok).map((x) => x.id)).toEqual(
        ['W2'],
      );
      expect(unit.whole).toBe(false);
    });
  }

  test('an untracked session with no model holds no question bead and runs no pickup, so it passes W2 and W3', () => {
    const unit = unitOf(
      run([
        s('sid-u', {
          bead: null,
          model: false,
          pickup: {kind: 'unknown', reason: 'no model'},
          tracked: false,
        }),
      ]),
      'sid-u',
    );
    expect(check(unit, 'W3').ok).toBe(true);
    expect(check(unit, 'W2').ok).toBe(true);
    expect(unit.whole).toBe(true);
  });

  test('a tracked session with no model is named in sessionsNotRead, with its unit', () => {
    const result = run(chain({old: {model: false}}), CHAIN_KEY);
    expect(result.sessionsNotRead).toEqual([
      {
        reason:
          'the questions of session sid-old were not loaded: its beads could not be read',
        sessionBeadId: 'demo-s1',
        sessionId: 'sid-old',
        unitKey: 'demo-s1',
      },
    ]);
  });
});

describe('W3: the head handoff pickup', () => {
  test('a pickup still carrying questions fails with its words', () => {
    const unit = unitOf(
      run(
        chain({head: {pickup: {kind: 'read', words: 'pickup still running'}}}),
        CHAIN_KEY,
      ),
      'demo-s1',
    );
    expect(check(unit, 'W3').reasons).toEqual([
      'the handoff pickup of the head session has not carried every question of the session before: pickup still running',
    ]);
    expect(unit.whole).toBe(false);
  });

  test('a pickup fact that is unknown fails with its reason, never whole', () => {
    const unit = unitOf(
      run(
        chain({head: {pickup: {kind: 'unknown', reason: 'no fact carried'}}}),
        CHAIN_KEY,
      ),
      'demo-s1',
    );
    expect(check(unit, 'W3')).toEqual({
      id: 'W3',
      ok: false,
      reasons: ['no fact carried'],
    });
    expect(unit.whole).toBe(false);
  });

  test('only the head pickup counts: an earlier member still marked running does not fail W3', () => {
    const unit = unitOf(
      run(
        chain({old: {pickup: {kind: 'read', words: 'old words'}}}),
        CHAIN_KEY,
      ),
      'demo-s1',
    );
    expect(check(unit, 'W3').ok).toBe(true);
  });
});

describe('W4: no member outside the load', () => {
  test('a chain that links to a session the load does not hold fails, naming it', () => {
    const sessions = chain({});
    const [, old] = sessions;
    if (old == null) throw new Error('no old session');
    old.labels = ['continued-by:demo-s2', 'continues:demo-s0'];
    const unit = unitOf(run(sessions, CHAIN_KEY), 'demo-s1');
    const w4 = check(unit, 'W4');
    expect(w4.ok).toBe(false);
    expect(w4.reasons[0]).toContain('(demo-s0)');
    expect(unit.checks.filter((entry) => !entry.ok).map((x) => x.id)).toEqual([
      'W4',
    ]);
  });
});

describe('W5: the count', () => {
  const members = [
    s('sid-a', {bead: 'demo-a1', questions: [q('demo-q1'), q('demo-q2')]}),
  ];

  test('a list that holds every counted question passes', () => {
    expect(
      countCheck({
        listed: [{beadId: 'demo-q1'}, {beadId: 'demo-q2'}],
        members,
        placedElsewhere: new Set(),
      }).ok,
    ).toBe(true);
  });

  test('a question placed by another unit counts as placed', () => {
    expect(
      countCheck({
        listed: [{beadId: 'demo-q1'}],
        members,
        placedElsewhere: new Set(['demo-q2']),
      }).ok,
    ).toBe(true);
  });

  test('a counted question in no list is named as a bug', () => {
    expect(
      countCheck({
        listed: [{beadId: 'demo-q1'}],
        members,
        placedElsewhere: new Set(),
      }).reasons,
    ).toEqual([
      "a bug: 1 question read from this work's sessions is in no list (demo-q2)",
    ]);
  });

  test('a question listed twice, or listed and never read, is named as a bug', () => {
    expect(
      countCheck({
        listed: [
          {beadId: 'demo-q1'},
          {beadId: 'demo-q1'},
          {beadId: 'demo-q2'},
          {beadId: 'demo-q9'},
        ],
        members,
        placedElsewhere: new Set(),
      }).reasons,
    ).toEqual([
      'a bug: 1 question is listed twice',
      "a bug: 1 listed question was not read from this work's sessions (demo-q9)",
    ]);
  });
});

describe('accounting of the whole load', () => {
  test('G2: a session handed off to one the load does not hold: its questions are in no unit, with why', () => {
    const result = run([
      s('sid-g2', {
        bead: 'demo-g2',
        labels: ['continued-by:demo-gone'],
        questions: [q('demo-q1', {priority: 0}), q('demo-q2')],
        section: 'waiting',
      }),
    ]);
    expect(result.units).toEqual([]);
    expect(result.notPlaced.map((x) => [x.beadId, x.cause, x.why])).toEqual([
      [
        'demo-q1',
        'successorNotInLoad',
        'its session handed off to demo-gone, which this load does not hold, so no unfinished chain holds it',
      ],
      [
        'demo-q2',
        'successorNotInLoad',
        'its session handed off to demo-gone, which this load does not hold, so no unfinished chain holds it',
      ],
    ]);
    expect(result.notPlaced[0]?.blocking?.group).toBe('blocking');
    expect(result.counts).toEqual({inLoad: 2, notPlaced: 2, placed: 0});
    expect(result.accounting).toEqual({ok: true});
  });

  const causes: [string, Partial<SessionSpec>, string][] = [
    ['sessionDone', {section: 'done'}, 'its session is marked Done'],
    [
      'sessionArchived',
      {section: 'archived'},
      'its session is marked Archived',
    ],
    [
      'handedOffNoSuccessor',
      {section: 'handedOff'},
      'its session is marked handed off and names no session it handed off to',
    ],
  ];
  for (const [cause, spec, why] of causes) {
    test(`${cause}: its open questions are in no unit, with why`, () => {
      const result = run([
        s('sid-x', {bead: 'demo-x1', questions: [q('demo-q1')], ...spec}),
      ]);
      expect(result.units).toEqual([]);
      expect(result.notPlaced.map((x) => [x.cause, x.why])).toEqual([
        [cause, why],
      ]);
      expect(result.counts).toEqual({inLoad: 1, notPlaced: 1, placed: 0});
    });
  }

  test('handoffLoop: sessions the fold could not place under any head', () => {
    const result = run([
      s('sid-a', {
        bead: 'demo-a1',
        labels: ['continued-by:demo-b1'],
        questions: [q('demo-q1')],
      }),
      s('sid-b', {bead: 'demo-b1', labels: ['continued-by:demo-a1']}),
    ]);
    expect(result.units).toEqual([]);
    expect(result.notPlaced.map((x) => [x.beadId, x.cause])).toEqual([
      ['demo-q1', 'handoffLoop'],
    ]);
  });

  test('a question carried from a finished session to an unfinished chain is placed once, in the unit', () => {
    const carried = q('demo-q1');
    const result = run([
      s('sid-done', {bead: 'demo-d1', questions: [carried], section: 'done'}),
      s('sid-live', {bead: 'demo-l1', questions: [carried]}),
    ]);
    expect(result.notPlaced).toEqual([]);
    expect(unitOf(result, 'demo-l1').questions.map((x) => x.beadId)).toEqual([
      'demo-q1',
    ]);
    expect(result.counts).toEqual({inLoad: 1, notPlaced: 0, placed: 1});
  });

  test('every question is placed exactly once over a mixed load', () => {
    const result = run(
      [
        ...chain({
          headQuestions: [q('demo-q1'), q('demo-q2', {priority: 0})],
          oldQuestions: [q('demo-q3')],
        }),
        s('sid-lone', {bead: 'demo-l1', questions: [q('demo-q4')]}),
        s('sid-done', {
          bead: 'demo-d1',
          questions: [q('demo-q5')],
          section: 'done',
        }),
      ],
      CHAIN_KEY,
    );
    const placed = result.units.flatMap((unit) =>
      unit.questions.map((x) => x.beadId),
    );
    const notPlaced = result.notPlaced.map((x) => x.beadId);
    expect([...placed, ...notPlaced].sort()).toEqual([
      'demo-q1',
      'demo-q2',
      'demo-q3',
      'demo-q4',
      'demo-q5',
    ]);
    expect(result.counts).toEqual({inLoad: 5, notPlaced: 1, placed: 4});
    expect(result.accounting).toEqual({ok: true});
  });
});
