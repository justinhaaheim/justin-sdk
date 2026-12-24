/**
 * `thread questions` (home-base-5igc3.95.1, D4 of home-base-5igc3.95): the
 * pure shaping and ordering of a session's open questions, and the whole
 * command run against a fixture sessions index and beads export (no br, no
 * real state: JUSTIN_THREADS_STATE_DIR points into a sandbox).
 *
 * Negative controls (recorded on home-base-5igc3.95.1): dropping the `isOpen`
 * filter in openQuestionItems fails "lists only open questions"; treating
 * tree problems as tracked fails "an unreadable export is a failure".
 * home-base-5igc3.95.2 (D12): reading `mayor` as false whatever the labels
 * fails "a session bead labelled session-role:mayor is a mayor".
 */

import type {SessionTree, TreeIssue} from '../src/thread/session-tree';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {join} from 'path';

import {renderAskDescription} from '../src/thread/ask-format';
import {
  openQuestionItems,
  outcomeOfTree,
  type QuestionBead,
  questionItemOf,
  questionsJsonOf,
  questionsTextOf,
  runThreadQuestions,
} from '../src/thread/open-questions';
import {createSandbox} from './sandbox';

const SESSION = '0e5e5510-aaaa-4bbb-8ccc-0123456789ab';
const SESSION_BEAD = 'fx-sess';

const PICK = renderAskDescription({
  context: ['Why it matters.'],
  default: {kind: 'text', text: 'I build the first one.'},
  form: 'pick',
  header: 'Pick one',
  options: [
    {label: 'Keep it', why: 'nothing changes'},
    {label: 'Move it', why: 'one place'},
  ],
  recommended: 1,
});

const DO = renderAskDescription({
  context: ['Step 1: open the app.'],
  default: {kind: 'none', why: 'the session stops here'},
  form: 'do',
  header: 'Watch test',
  options: [],
  recommended: null,
});

function bead(fields: Partial<QuestionBead> & {id: string}): QuestionBead {
  return {
    createdAt: '2030-01-01T10:00:00.000Z',
    description: DO,
    labels: ['ask'],
    priority: 2,
    status: 'open',
    title: `question ${fields.id}`,
    ...fields,
  };
}

describe('questionItemOf', () => {
  test('a pick question carries its recommended letter and label, and its Q id', () => {
    const item = questionItemOf(
      bead({
        description: PICK,
        id: 'fx-1',
        labels: ['ask', 'qid:701', `sid:${SESSION}`],
        priority: 1,
        title: 'Keep or move?',
      }),
    );
    expect(item).toEqual({
      beadId: 'fx-1',
      createdAt: '2030-01-01T10:00:00.000Z',
      form: 'pick',
      id: 'Q701',
      priority: 1,
      recommended: {label: 'Move it', letter: 'b'},
      title: 'Keep or move?',
    });
  });

  test('a do question has no recommendation', () => {
    const item = questionItemOf(bead({id: 'fx-2', labels: ['ask', 'qid:583']}));
    expect(item.form).toBe('do');
    expect(item.recommended).toBeNull();
    expect(item.id).toBe('Q583');
  });

  test('a description that does not parse is listed with form and recommended null', () => {
    const item = questionItemOf(
      bead({description: 'not an ask at all', id: 'fx-3'}),
    );
    expect(item.form).toBeNull();
    expect(item.recommended).toBeNull();
    expect(item.title).toBe('question fx-3');
  });

  test('no qid label, or an unreadable one, falls back to the bead id', () => {
    expect(questionItemOf(bead({id: 'fx-4'})).id).toBe('fx-4');
    expect(
      questionItemOf(bead({id: 'fx-5', labels: ['ask', 'qid:x']})).id,
    ).toBe('fx-5');
  });
});

describe('openQuestionItems', () => {
  test('lists only open questions', () => {
    const items = openQuestionItems([
      bead({id: 'fx-open'}),
      bead({id: 'fx-closed', status: 'closed'}),
      bead({id: 'fx-gone', status: 'tombstone'}),
    ]);
    expect(items.map((item) => item.beadId)).toEqual(['fx-open']);
  });

  test('orders by priority (P0 first), then oldest first; unknown priority last', () => {
    const items = openQuestionItems([
      bead({createdAt: '2030-01-03T00:00:00Z', id: 'p2-new', priority: 2}),
      bead({createdAt: '2030-01-01T00:00:00Z', id: 'none', priority: null}),
      bead({createdAt: '2030-01-02T00:00:00Z', id: 'p0', priority: 0}),
      bead({createdAt: '2030-01-01T00:00:00Z', id: 'p2-old', priority: 2}),
      bead({createdAt: null, id: 'p2-undated', priority: 2}),
    ]);
    expect(items.map((item) => item.beadId)).toEqual([
      'p0',
      'p2-old',
      'p2-new',
      'p2-undated',
      'none',
    ]);
  });
});

function tree(fields: Partial<SessionTree>): SessionTree {
  return {
    problems: [],
    questions: [],
    records: [],
    requests: [],
    session: null,
    sessionMissing: null,
    ...fields,
  };
}

const SESSION_ISSUE = {
  ...bead({id: SESSION_BEAD, labels: [], title: 'the session'}),
  beadsDir: '/x',
  closeReason: null,
  closedAt: null,
  issueType: 'task',
  notes: null,
  parentIds: [],
  updatedAt: null,
} as TreeIssue;

describe('outcomeOfTree', () => {
  test('an export problem is a failure, never an empty list', () => {
    const outcome = outcomeOfTree(
      SESSION,
      tree({
        problems: ['/x/issues.jsonl does not exist'],
        session: SESSION_ISSUE,
      }),
    );
    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' ? outcome.reason : '').toContain(
      'does not exist',
    );
  });

  test('a session bead missing from its export is a failure', () => {
    const outcome = outcomeOfTree(
      SESSION,
      tree({sessionMissing: 'fx-sess is not in /x/issues.jsonl'}),
    );
    expect(outcome).toEqual({
      kind: 'failed',
      reason: 'fx-sess is not in /x/issues.jsonl',
    });
  });

  test('a readable tree is tracked', () => {
    expect(outcomeOfTree(SESSION, tree({session: SESSION_ISSUE}))).toEqual({
      kind: 'tracked',
      mayor: false,
      questions: [],
      sessionId: SESSION,
    });
  });

  test('D12: the mayor mark comes from the session bead’s labels', () => {
    const mayor = outcomeOfTree(
      SESSION,
      tree({
        session: {
          ...SESSION_ISSUE,
          labels: [`sid:${SESSION}`, 'session-role:mayor'],
        },
      }),
    );
    expect(mayor.kind === 'tracked' && mayor.mayor).toBe(true);
    const conductor = outcomeOfTree(
      SESSION,
      tree({
        session: {
          ...SESSION_ISSUE,
          labels: [`sid:${SESSION}`, 'session-role:conductor'],
        },
      }),
    );
    expect(conductor.kind === 'tracked' && conductor.mayor).toBe(false);
  });
});

describe('questionsJsonOf and questionsTextOf', () => {
  test('a failed read prints nothing', () => {
    expect(questionsJsonOf({kind: 'failed', reason: 'x'})).toBeNull();
    expect(questionsTextOf({kind: 'failed', reason: 'x'})).toBeNull();
  });

  test('an untracked session is ok, tracked false, no questions', () => {
    expect(
      JSON.parse(
        questionsJsonOf({kind: 'untracked', sessionId: SESSION}) ?? '',
      ),
    ).toEqual({
      mayor: false,
      ok: true,
      questions: [],
      sessionId: SESSION,
      tracked: false,
    });
  });
});

// ---------------------------------------------------------------------------
// The whole command, against a fixture index and export.
// ---------------------------------------------------------------------------

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface Fixture {
  beadsDir: string;
  env: Record<string, string | undefined>;
  sb: Sandbox;
}

function exportLine(record: Record<string, unknown>): string {
  return JSON.stringify({
    created_at: '2030-01-01T10:00:00.000Z',
    issue_type: 'question',
    priority: 2,
    status: 'open',
    updated_at: '2030-01-01T10:00:00.000Z',
    ...record,
  });
}

/** A state dir whose index names SESSION's bead in a beads dir with `lines` as its export. */
function fixture(lines: string[] | null): Fixture {
  const sb = createSandbox();
  sandboxes.push(sb);
  // Not named `.beads`, so the export is the folder's own issues.jsonl and
  // no git checkout is consulted to locate it.
  const beadsDir = join(sb.path, 'beads');
  sb.mkdir('beads');
  if (lines != null)
    sb.writeFile('beads/issues.jsonl', `${lines.join('\n')}\n`);
  sb.writeFile(
    'state/sessions.jsonl',
    `${JSON.stringify({
      at: '2030-01-01T09:00:00.000Z',
      beadId: SESSION_BEAD,
      beadsDir,
      branch: 'main',
      checkoutPath: sb.path,
      event: 'created',
      repo: 'fixture',
      sessionId: SESSION,
    })}\n`,
  );
  return {
    beadsDir,
    env: {JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state')},
    sb,
  };
}

function run(
  env: Record<string, string | undefined>,
  sessionId: string,
): {code: number; stderr: string; stdout: string} {
  let stdout = '';
  let stderr = '';
  const code = runThreadQuestions({
    env,
    json: true,
    sessionId,
    stderr: (text) => {
      stderr += text;
    },
    stdout: (text) => {
      stdout += text;
    },
  });
  return {code, stderr, stdout};
}

const SESSION_LINE = exportLine({
  id: SESSION_BEAD,
  issue_type: 'task',
  labels: [`sid:${SESSION}`],
  title: 'the session',
});

describe('runThreadQuestions', () => {
  test('lists the session chain’s open questions from the export', () => {
    const {env} = fixture([
      SESSION_LINE,
      exportLine({
        created_at: '2030-01-02T00:00:00.000Z',
        description: PICK,
        id: 'fx-pick',
        labels: ['ask', 'qid:701', `sid:${SESSION}`],
        priority: 2,
        title: 'Keep or move?',
      }),
      exportLine({
        description: DO,
        id: 'fx-do',
        labels: ['ask', 'qid:583', 'sid:someone-else', `sid:${SESSION}`],
        priority: 0,
        title: 'Watch one test',
      }),
      exportLine({
        description: DO,
        id: 'fx-closed',
        labels: ['ask', 'qid:702', `sid:${SESSION}`],
        status: 'closed',
        title: 'answered already',
      }),
      exportLine({
        description: DO,
        id: 'fx-other',
        labels: ['ask', 'qid:703', 'sid:another-session'],
        title: 'another session’s question',
      }),
    ]);
    const result = run(env, SESSION);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const parsed = JSON.parse(result.stdout) as {
      questions: {id: string; recommended: unknown}[];
      tracked: boolean;
    };
    expect(parsed.tracked).toBe(true);
    expect(
      parsed.questions.map((question) => [question.id, question.recommended]),
    ).toEqual([
      ['Q583', null],
      ['Q701', {label: 'Move it', letter: 'b'}],
    ]);
  });

  test('a session with no session bead is tracked false, exit 0', () => {
    const {env} = fixture([SESSION_LINE]);
    const result = run(env, '11111111-2222-4333-8444-555555555555');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      mayor: false,
      ok: true,
      questions: [],
      sessionId: '11111111-2222-4333-8444-555555555555',
      tracked: false,
    });
  });

  test('D12: a session bead labelled session-role:mayor is a mayor; one without is not', () => {
    const marked = fixture([
      exportLine({
        id: SESSION_BEAD,
        issue_type: 'task',
        labels: [`sid:${SESSION}`, 'session-role:mayor'],
        title: 'the session',
      }),
    ]);
    const mayor = run(marked.env, SESSION);
    expect(mayor.code).toBe(0);
    expect((JSON.parse(mayor.stdout) as {mayor: unknown}).mayor).toBe(true);
    const plain = run(fixture([SESSION_LINE]).env, SESSION);
    expect(plain.code).toBe(0);
    expect((JSON.parse(plain.stdout) as {mayor: unknown}).mayor).toBe(false);
  });

  test('D12: a mark that cannot be read is a failure (exit 1), never mayor false', () => {
    const {env} = fixture([
      exportLine({
        id: SESSION_BEAD,
        issue_type: 'task',
        // Labels that are not a list of strings: the session bead's mark
        // cannot be read.
        labels: 'session-role:mayor',
        title: 'the session',
      }),
    ]);
    const result = run(env, SESSION);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('could not read');
  });

  test('an unreadable export is a failure: exit 1, nothing on stdout', () => {
    const {env} = fixture(null);
    const result = run(env, SESSION);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('issues.jsonl does not exist');
  });

  test('an invalid session id is a failure: exit 1, nothing on stdout', () => {
    const {env} = fixture([SESSION_LINE]);
    const result = run(env, '../not an id');
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('is not a valid id');
  });
});
