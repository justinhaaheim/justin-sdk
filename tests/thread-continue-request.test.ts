/**
 * `thread continue-request` (home-base-qzftf.42.1 criterion 3), on invented
 * questions in a temporary state folder and a temporary user config. The
 * session's questions come through the `readQuestions` seam, so no test reads
 * a real inbox, beads database or sessions index.
 *
 * NEGATIVE CONTROLS (run by hand, recorded on home-base-qzftf.42.1): each
 * refusal's check, each blocking rule B1 to B4, the user-only switch and the
 * atomic write were broken in turn in continue-request.ts or
 * continue-on-answers-knob.ts, and the matching test failed.
 */

import type {
  ChainQuestion,
  IndexRead,
  UnitQuestionInput,
  UnitSessionInput,
} from '../src/thread/blocking-units';
import type {ChainRead} from '../src/thread/continue-request';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {blockingOf} from '../src/thread/blocking-units';
import {
  BLOCKING_HEADING,
  EARLIER_SESSION_NOTE,
  OTHER_OPEN_HEADING,
} from '../src/thread/continue-message';
import {
  continueHeartbeatPath,
  continueRequest,
  continueRequestPath,
  continueRequestsDir,
  unitReadOf,
} from '../src/thread/continue-request';

const SID = 'c0ffee00-1111-4222-8333-444444444444';
const NOW = new Date('2030-01-01T12:00:00.000Z');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

interface World {
  cwd: string;
  env: Record<string, string>;
}

function world(
  userConfig:
    | null
    | string = '{"componentConfig":{"thread":{"continueOnAnswers":true}}}',
): World {
  const root = mkdtempSync(join(tmpdir(), 'continue-request-'));
  dirs.push(root);
  const cwd = join(root, 'repo');
  mkdirSync(cwd, {recursive: true});
  // A project config of its own, so no config above the temp folder is read.
  writeFileSync(join(cwd, 'justin-sdk.config.json'), '{}\n');
  const config = join(root, 'config');
  mkdirSync(join(config, 'justin-sdk'), {recursive: true});
  if (userConfig != null) {
    writeFileSync(join(config, 'justin-sdk', 'config.json'), userConfig);
  }
  return {
    cwd,
    env: {
      HOME: join(root, 'home'),
      JUSTIN_THREADS_STATE_DIR: join(root, 'state'),
      XDG_CONFIG_HOME: config,
    },
  };
}

function heartbeat(w: World, at: string = NOW.toISOString()): void {
  const path = continueHeartbeatPath(w.env, SID);
  mkdirSync(join(continueRequestsDir(w.env), 'mod'), {recursive: true});
  writeFileSync(
    path,
    JSON.stringify({at, pid: null, sessionId: SID, version: 1}),
  );
}

function question(patch: Partial<ChainQuestion>): ChainQuestion {
  return {
    answer: null,
    beadId: 'demo-q1',
    defaultKind: 'text',
    form: 'pick',
    id: 'Q901',
    labels: ['ask', 'default-judged', 'qid:901'],
    priority: 2,
    state: 'open',
    title: 'An open question',
    ...patch,
  };
}

const ANSWERED = question({
  answer: 'b: the second one',
  beadId: 'demo-a1',
  id: 'Q900',
  labels: ['ask', 'default-judged', 'qid:900'],
  state: 'answered',
  title: 'Which one?',
});

function reader(read: ChainRead) {
  return () => Promise.resolve(read);
}

async function run(
  w: World,
  questions: ChainQuestion[] | ChainRead,
  patch: {answered?: string[]; dryRun?: boolean} = {},
) {
  return await continueRequest({
    answered: patch.answered ?? ['Q900'],
    cwd: w.cwd,
    dryRun: patch.dryRun ?? false,
    env: w.env,
    now: NOW,
    readQuestions: reader(
      Array.isArray(questions) ? {kind: 'read', questions} : questions,
    ),
    sessionId: SID,
  });
}

function nothingWritten(w: World): void {
  expect(existsSync(continueRequestPath(w.env, SID))).toBe(false);
}

describe('thread continue-request: refusals write nothing', () => {
  test('the switch is off with no user config', async () => {
    const w = world(null);
    heartbeat(w);
    const result = await run(w, [ANSWERED]);
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('continueOnAnswers is off');
    nothingWritten(w);
  });

  test('the switch is off when the user config cannot be parsed, with its reason', async () => {
    const w = world('{not json');
    heartbeat(w);
    const result = await run(w, [ANSWERED]);
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('continueOnAnswers is off');
    expect(result.reason).toContain('Config problems:');
    nothingWritten(w);
  });

  test('only the user config can turn it on: true in the project config is ignored', async () => {
    const w = world(null);
    writeFileSync(
      join(w.cwd, 'justin-sdk.config.json'),
      '{"componentConfig":{"thread":{"continueOnAnswers":true}}}',
    );
    heartbeat(w);
    const result = await run(w, [ANSWERED]);
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('cannot turn it on');
    nothingWritten(w);
  });

  test('false in the project config turns it off', async () => {
    const w = world();
    writeFileSync(
      join(w.cwd, 'justin-sdk.config.json'),
      '{"componentConfig":{"thread":{"continueOnAnswers":false}}}',
    );
    heartbeat(w);
    const result = await run(w, [ANSWERED]);
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('decided by the project config');
    nothingWritten(w);
  });

  test('the heartbeat is missing', async () => {
    const w = world();
    const result = await run(w, [ANSWERED]);
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain(
      "the session's tab has not loaded the Continue mod; start it again",
    );
    nothingWritten(w);
  });

  test('the heartbeat is older than 3 minutes', async () => {
    const w = world();
    heartbeat(w, new Date(NOW.getTime() - 3 * 60_000 - 1).toISOString());
    const result = await run(w, [ANSWERED]);
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('more than 3 minutes ago');
    nothingWritten(w);
  });

  test('a heartbeat just inside 3 minutes is fresh', async () => {
    const w = world();
    heartbeat(w, new Date(NOW.getTime() - 3 * 60_000).toISOString());
    expect((await run(w, [ANSWERED])).outcome).toBe('written');
  });

  test("the session's questions cannot be read (B5)", async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, {
      kind: 'unreadable',
      reason: 'the questions of session x may be incomplete: pickup not done',
    });
    expect(result.outcome).toBe('refused');
    expect(result.reason).toBe(
      'the questions of session x may be incomplete: pickup not done',
    );
    nothingWritten(w);
  });

  test('a named question that is still open is not his answer to send', async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, [ANSWERED, question({})], {
      answered: ['Q900', 'Q901'],
    });
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('Q901 (demo-q1) is not closed as answered');
    nothingWritten(w);
  });

  test('a named question closed another way (default used) is refused too', async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, [question({state: 'closedOther'})], {
      answered: ['demo-q1'],
    });
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('is not closed as answered');
  });

  test('a named question that is not of this session is refused', async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, [ANSWERED], {answered: ['Q999']});
    expect(result.outcome).toBe('refused');
    expect(result.reason).toBe('Q999 is not a question of this session');
  });

  test('no session, or no answered question, is refused', async () => {
    const w = world();
    heartbeat(w);
    const noSession = await continueRequest({
      answered: ['Q900'],
      cwd: w.cwd,
      dryRun: false,
      env: w.env,
      now: NOW,
      readQuestions: reader({kind: 'read', questions: [ANSWERED]}),
      sessionId: null,
    });
    expect(noSession.outcome).toBe('refused');
    expect(noSession.reason).toContain('no session was named');
    const noAnswers = await run(w, [ANSWERED], {answered: []});
    expect(noAnswers.reason).toContain('no answered question was named');
    nothingWritten(w);
  });
});

describe('thread continue-request: written and dry run', () => {
  test('written: the exact JSON, atomically (no temp file left)', async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, [ANSWERED, question({})]);
    expect(result.outcome).toBe('written');
    const path = continueRequestPath(w.env, SID);
    expect(result.path).toBe(path);
    const file = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    expect(file).toEqual({
      by: 'triage-app',
      expiresAt: '2030-01-01T12:02:00.000Z',
      questionIds: ['Q900'],
      requestedAt: '2030-01-01T12:00:00.000Z',
      sessionId: SID,
      text: result.text,
      version: 1,
    });
    expect(result.text).toContain(
      '- Q900: Which one?\n  His answer: b: the second one',
    );
    expect(result.text).toContain('- Q901 (P2): An open question');
    expect(
      readdirSync(continueRequestsDir(w.env)).filter((name) =>
        name.endsWith('.tmp'),
      ),
    ).toEqual([]);
  });

  test('a dry run prints the same request and writes nothing', async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, [ANSWERED], {dryRun: true});
    expect(result.outcome).toBe('dryRun');
    expect(result.request?.text).toBe(result.text ?? '');
    expect(result.request?.questionIds).toEqual(['Q900']);
    nothingWritten(w);
  });

  test('an open blocking question does not refuse: it is listed under still-blocking (Q581 default a)', async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, [
      ANSWERED,
      question({beadId: 'demo-p0', id: 'Q902', priority: 0, title: 'Stop?'}),
    ]);
    expect(result.outcome).toBe('written');
    expect(result.text).toContain(
      'Do not go past these: act only on what his answers unblock.\n- Q902 (P0): Stop?',
    );
    expect(result.blocking.map((entry) => entry.rule)).toEqual(['B1']);
  });
});

describe('the blocking rule, B1 to B4', () => {
  test('B1: open at P0 or P1', () => {
    expect(blockingOf(question({priority: 0}))?.rule).toBe('B1');
    expect(blockingOf(question({priority: 1}))?.rule).toBe('B1');
  });

  test('B2: open with an unknown priority', () => {
    expect(blockingOf(question({priority: null}))?.rule).toBe('B2');
  });

  test('B3: a risky default, or riskiness unknown with a text default or an unreadable ask', () => {
    expect(
      blockingOf(question({labels: ['ask', 'default-judged', 'risky-default']}))
        ?.rule,
    ).toBe('B3');
    expect(blockingOf(question({labels: ['ask']}))?.rule).toBe('B3');
    expect(
      blockingOf(question({defaultKind: null, form: null, labels: ['ask']}))
        ?.rule,
    ).toBe('B3');
  });

  test('B4: archived without an answer at P0, P1, unknown priority or risky', () => {
    expect(
      blockingOf(question({priority: 0, state: 'archivedUnanswered'}))?.rule,
    ).toBe('B4');
    expect(
      blockingOf(question({priority: 1, state: 'archivedUnanswered'}))?.rule,
    ).toBe('B4');
    expect(
      blockingOf(question({priority: null, state: 'archivedUnanswered'}))?.rule,
    ).toBe('B4');
    expect(
      blockingOf(
        question({
          labels: ['ask', 'risky-default'],
          state: 'archivedUnanswered',
        }),
      )?.rule,
    ).toBe('B4');
  });

  test('not blocking: a judged P2 or P3, a P4, a do or default-waits question with riskiness unknown, an answered or archived P2', () => {
    expect(blockingOf(question({priority: 2}))).toBeNull();
    expect(blockingOf(question({priority: 3}))).toBeNull();
    expect(
      blockingOf(question({defaultKind: 'none', labels: ['ask'], priority: 4})),
    ).toBeNull();
    expect(blockingOf(question({form: 'do', labels: ['ask']}))).toBeNull();
    expect(blockingOf(question({labels: ['ask', 'default-waits']}))).toBeNull();
    expect(
      blockingOf(question({labels: ['ask'], state: 'answered'})),
    ).toBeNull();
    expect(blockingOf(question({state: 'archivedUnanswered'}))).toBeNull();
  });

  test('each rule lists its question under still-blocking in the message', async () => {
    const w = world();
    heartbeat(w);
    const result = await run(w, [
      ANSWERED,
      question({beadId: 'b1', id: 'Q911', priority: 1, title: 'B1 one'}),
      question({beadId: 'b2', id: 'Q912', priority: null, title: 'B2 one'}),
      question({beadId: 'b3', id: 'Q913', labels: ['ask'], title: 'B3 one'}),
      question({
        beadId: 'b4',
        id: 'Q914',
        priority: 0,
        state: 'archivedUnanswered',
        title: 'B4 one',
      }),
      question({beadId: 'ok', id: 'Q915', title: 'Fine one'}),
    ]);
    expect(result.outcome).toBe('written');
    expect(result.blocking.map((entry) => `${entry.id}:${entry.rule}`)).toEqual(
      ['Q911:B1', 'Q912:B2', 'Q913:B3', 'Q914:B4'],
    );
    const text = result.text ?? '';
    const blockingPart = text.slice(
      text.indexOf('still block you'),
      text.indexOf('He did not answer these open questions'),
    );
    for (const line of [
      '- Q911 (P1): B1 one',
      '- Q912 (priority unknown): B2 one',
      '- Q913 (P2): B3 one',
      '- Q914 (P0): B4 one',
    ]) {
      expect(blockingPart).toContain(line);
    }
    expect(blockingPart).not.toContain('Fine one');
    expect(text).toContain('- Q915 (P2): Fine one');
  });
});

// ---------------------------------------------------------------------------
// home-base-5igc3.75 S3: the WHOLE chain, through blockingUnits. Invented
// sessions only; `unitReadOf` is the pure half of the real read, and its
// result goes through the `readQuestions` seam, so nothing reads his inbox.
// NEGATIVE CONTROLS (run 2026-12-11, in the bead's notes): with unitReadOf
// reading the head's questions only, the G1 tests fail; with its wholeness
// refusal removed, every W test fails on its refusal. Each W test is paired
// with the same input made whole, which writes.
// ---------------------------------------------------------------------------

const INDEX_OK: IndexRead = {corruptLines: 0, kind: 'read', missing: false};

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

function member(
  sessionId: string,
  o: {
    bead: string;
    exportBehind?: boolean;
    labels: string[];
    lastActivityAt: string;
    pickupWords?: null | string;
    questions: UnitQuestionInput[];
    section: string;
  },
): UnitSessionInput {
  return {
    beadId: o.bead,
    labels: o.labels,
    lastActivityAt: o.lastActivityAt,
    model: {
      beadsProblems: [],
      exportBehind: o.exportBehind ?? false,
      questions: o.questions,
      sessionBeadFound: true,
      sessionMissing: null,
    },
    pickup: {kind: 'read', words: o.pickupWords ?? null},
    section: o.section,
    sessionId,
    tracked: true,
    unreadable: null,
  };
}

const OLD_SID = 'old00000-1111-4222-8333-444444444444';
const ANSWERED_ON_HEAD = unitQ('demo-a1', 900, {
  closeReason: 'answer: b: the second one',
  status: 'closed',
  title: 'Which one?',
});
const LEFT_BLOCKING = unitQ('demo-q7', 907, {title: 'Left blocking one'});
const LEFT_OPEN = unitQ('demo-q8', 908, {
  priority: 4,
  title: 'Left fine one',
});

/** G1: the head (SID) continues an earlier session that still holds two open questions. */
function g1Chain(
  o: {
    exportBehind?: boolean;
    headLabels?: string[];
    pickupWords?: null | string;
  } = {},
): UnitSessionInput[] {
  return [
    member(SID, {
      bead: 'demo-s2',
      labels: o.headLabels ?? ['continues:demo-s1'],
      lastActivityAt: '2030-01-01T11:00:00.000Z',
      pickupWords: o.pickupWords ?? null,
      questions: [ANSWERED_ON_HEAD],
      section: 'needsYou',
    }),
    member(OLD_SID, {
      bead: 'demo-s1',
      exportBehind: o.exportBehind ?? false,
      labels: ['continued-by:demo-s2'],
      lastActivityAt: '2030-01-01T09:00:00.000Z',
      questions: [LEFT_BLOCKING, LEFT_OPEN],
      section: 'handedOff',
    }),
  ];
}

function readOf(
  sessions: UnitSessionInput[],
  index: IndexRead = INDEX_OK,
  sessionId: string = SID,
): ChainRead {
  return unitReadOf({index, sessionId, sessions});
}

describe('thread continue-request reads the whole chain (home-base-5igc3.75 S3)', () => {
  test('G1: questions left on an earlier session are in the message, each marked, under its own heading', async () => {
    const read = readOf(g1Chain());
    expect(read.kind).toBe('read');
    const w = world();
    heartbeat(w);
    const result = await run(w, read);
    expect(result.outcome).toBe('written');
    const text = result.text ?? '';
    const [, afterBlocking = ''] = text.split(BLOCKING_HEADING);
    const [blockingPart = '', otherPart = ''] =
      afterBlocking.split(OTHER_OPEN_HEADING);
    expect(blockingPart).toContain(
      `- Q907 (P1): Left blocking one ${EARLIER_SESSION_NOTE}`,
    );
    expect(otherPart).toContain(
      `- Q908 (P4): Left fine one ${EARLIER_SESSION_NOTE}`,
    );
    expect(result.blocking.map((entry) => entry.id)).toEqual(['Q907']);
    // Q581 default a: the heading is unchanged.
    expect(BLOCKING_HEADING).toBe(
      'These questions of this session still block you, and he has not answered them. Do not go past these: act only on what his answers unblock.',
    );
  });

  test('an answered question may sit on an earlier member: it is found and sent', async () => {
    const chain = g1Chain();
    const [head, old] = chain;
    if (head?.model == null || old?.model == null) throw new Error('shape');
    const moved = [
      {...head, model: {...head.model, questions: []}},
      {
        ...old,
        model: {
          ...old.model,
          questions: [...old.model.questions, ANSWERED_ON_HEAD],
        },
      },
    ];
    const w = world();
    heartbeat(w);
    const result = await run(w, readOf(moved));
    expect(result.outcome).toBe('written');
    expect(result.request?.questionIds).toEqual(['Q900']);
  });

  test('W2: an earlier member whose export is behind refuses and writes nothing; the same chain whole writes', async () => {
    const read = readOf(g1Chain({exportBehind: true}));
    expect(read.kind).toBe('unreadable');
    const w = world();
    heartbeat(w);
    const result = await run(w, read);
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('W2: the beads export of session');
    expect(result.reason).toContain(OLD_SID);
    nothingWritten(w);
    expect(readOf(g1Chain({exportBehind: false})).kind).toBe('read');
  });

  test('W3: the head pickup still carrying questions refuses with its words; done, it reads', async () => {
    const read = readOf(
      g1Chain({pickupWords: 'the handoff pickup is running'}),
    );
    expect(read.kind === 'unreadable' ? read.reason : '').toContain(
      'W3: the handoff pickup of the head session has not carried every question of the session before: the handoff pickup is running',
    );
    const w = world();
    heartbeat(w);
    expect((await run(w, read)).outcome).toBe('refused');
    nothingWritten(w);
    expect(readOf(g1Chain({pickupWords: null})).kind).toBe('read');
  });

  test('W4: a chain linking to a session the load does not hold refuses, naming it; without the link it reads', async () => {
    const withOldLink = g1Chain();
    const [, old] = withOldLink;
    if (old == null) throw new Error('shape');
    const linked = [
      withOldLink[0],
      {...old, labels: [...(old.labels ?? []), 'continues:demo-s0']},
    ].flatMap((session) => (session == null ? [] : [session]));
    const read = readOf(linked);
    expect(read.kind === 'unreadable' ? read.reason : '').toContain(
      'W4: the chain links to 1 session this load does not hold (demo-s0)',
    );
    const w = world();
    heartbeat(w);
    expect((await run(w, read)).outcome).toBe('refused');
    nothingWritten(w);
    expect(readOf(g1Chain()).kind).toBe('read');
  });

  test('W1: a sessions index with a corrupt line refuses; a clean one reads', () => {
    const read = readOf(g1Chain(), {
      corruptLines: 1,
      kind: 'read',
      missing: false,
    });
    expect(read.kind === 'unreadable' ? read.reason : '').toContain(
      'W1: 1 line of the sessions index could not be parsed',
    );
    expect(readOf(g1Chain(), INDEX_OK).kind).toBe('read');
  });

  test('a session that heads no unfinished work, or is not in the load, refuses', () => {
    const notHead = readOf(g1Chain(), INDEX_OK, OLD_SID);
    expect(notHead.kind === 'unreadable' ? notHead.reason : '').toContain(
      'is not the newest session of an unfinished piece of work',
    );
    const absent = readOf(
      g1Chain(),
      INDEX_OK,
      'abc00000-0000-4000-8000-000000000000',
    );
    expect(absent.kind === 'unreadable' ? absent.reason : '').toContain(
      'is not in the sessions index',
    );
  });
});
