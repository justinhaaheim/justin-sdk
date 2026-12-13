/**
 * `thread inbox --json`'s per-session `records` field (home-base-qx61b.2.2):
 * each session's OPEN fyi and reply records, for the triage app, which reads
 * only `thread inbox --json --all`. Real br in a $TMPDIR world, as the other
 * readInbox tests (readInbox takes no fake for beads); the records are filed
 * by `fileRecord`, the code `thread fyi` and `thread reply` run.
 *
 * - Session A: one request, one question, an fyi with detail, a reply (both
 *   linked to the request by `to:`), and an fyi that is then closed.
 * - Session B: one reply, linked to nothing.
 * - Session C: no records.
 *
 * The inbox JSON of session A is captured before and after its records are
 * filed: everything but the record lists must be the same.
 *
 * NEGATIVE CONTROLS: recorded in home-base-qx61b.2.2's notes.
 */

import type {InboxRecordsJson} from '../src/thread/inbox-records';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {brShow, runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {messageLogPath} from '../src/thread/archive';
import {fileAsk} from '../src/thread/ask';
import {recordJson, sessionRecordsJson} from '../src/thread/inbox-records';
import {serializeMessageLine} from '../src/thread/message-log';
import {fileRecord, type RecordKind} from '../src/thread/records';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead} from '../src/thread/session-bead';
import {
  inboxJson,
  type InboxRead,
  keptByOpenRecords,
  readInbox,
  renderInbox,
} from '../src/thread/session-inbox';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const NOW = new Date('2030-01-01T12:00:00.000Z');
const SESSION_A = 'a11c0000-1111-4222-8333-000000000001';
const SESSION_B = 'b22c0000-1111-4222-8333-000000000002';
const SESSION_C = 'c33c0000-1111-4222-8333-000000000003';

// Each test makes many real br calls; bun's 5 s default is too tight on a
// loaded Mac (thread-records.test.ts measured 5.0 to 5.3 s per call there).
setDefaultTimeout(120_000);

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  /** When each session's bead was filed: its first prompt. */
  atOf: Record<string, string>;
  beadOf: Record<string, string>;
  env: Record<string, string | undefined>;
  repo: string;
}

/** A state dir, the knobs, a beads repo, and a session bead per session. */
function world(sessions: readonly string[]): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true}},
    }),
  );
  const env: World['env'] = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    HOME: join(sb.path, 'home'),
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'records-inbox-repo', {'README.md': '# r\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const atOf: Record<string, string> = {};
  const beadOf: Record<string, string> = {};
  for (const [index, sessionId] of sessions.entries()) {
    const at = `2030-01-01T0${index + 1}:00:00.000Z`;
    atOf[sessionId] = at;
    const filed = ensureSessionBead({
      cwd: repo,
      env: {...env, CLAUDE_CODE_SESSION_ID: sessionId},
      firstPrompt: {at, text: `Session ${index + 1}`},
      now: new Date(at),
      sessionId,
    });
    if (filed.kind !== 'created') throw new Error(filed.detail);
    beadOf[sessionId] = filed.beadId;
  }
  return {atOf, beadOf, env, repo};
}

function envOf(w: World, sessionId: string): World['env'] {
  return {...w.env, CLAUDE_CODE_SESSION_ID: sessionId};
}

async function record(
  w: World,
  sessionId: string,
  kind: RecordKind,
  text: string,
  extra: {answer?: string; context?: string[]} = {},
): Promise<string> {
  const filed = await fileRecord({
    answer: extra.answer ?? null,
    context: extra.context ?? [],
    cwd: w.repo,
    env: envOf(w, sessionId),
    kind,
    sessionId: null,
    text,
    to: null,
  });
  if (filed.kind !== 'filed') {
    throw new Error(`record not filed: ${JSON.stringify(filed)}`);
  }
  return filed.id;
}

function createdAt(w: World, id: string): string {
  const shown = brShow({cwd: w.repo}, id);
  if (shown.kind !== 'ok') throw new Error(`br show ${id}: ${shown.kind}`);
  if (shown.issue.createdAt == null) throw new Error(`${id}: no created_at`);
  return shown.issue.createdAt;
}

/** A session of `thread inbox --json`, through JSON as it is printed. */
type SessionJson = Record<string, unknown> & {
  model: null | (Record<string, unknown> & {beads: Record<string, unknown>});
  records: InboxRecordsJson;
  sessionId: string;
};

async function inboxSessions(w: World): Promise<Map<string, SessionJson>> {
  const inbox = await readInbox({
    cwd: w.repo,
    days: 30,
    env: w.env,
    now: NOW,
    repo: null,
  });
  if (inbox.kind !== 'read') throw new Error(inbox.reason);
  const json = JSON.parse(JSON.stringify(inboxJson(inbox.read))) as {
    sessions: SessionJson[];
  };
  return new Map(json.sessions.map((s) => [s.sessionId, s]));
}

function sessionOf(
  sessions: Map<string, SessionJson>,
  sessionId: string,
): SessionJson {
  const found = sessions.get(sessionId);
  if (found == null) throw new Error(`${sessionId} is not in the inbox`);
  return found;
}

/** A session's JSON without either record list: what a record must not change. */
function withoutRecords(session: SessionJson): unknown {
  const {model, records: _records, ...rest} = session;
  if (model == null) return rest;
  const {records: _treeRecords, ...beads} = model.beads;
  return {...rest, model: {...model, beads}};
}

// ---------------------------------------------------------------------------

describe('thread inbox --json: records (home-base-qx61b.2.2)', () => {
  test('lists each session’s open records with id, kind, title, answer, request and created time; a closed record is not listed; requests and questions are unchanged', async () => {
    const w = world([SESSION_A, SESSION_B, SESSION_C]);
    const request = await fileRequest({
      bead: null,
      cwd: w.repo,
      doneWhen: null,
      env: envOf(w, SESSION_A),
      here: false,
      sessionId: null,
      title: 'Build the nightly export',
    });
    if (request.kind !== 'filed') throw new Error(`request: ${request.kind}`);
    // A child id, so its `to:` label is spelled with `:` and decoded back.
    expect(request.id).toContain('.');
    const asked = await fileAsk({
      approve: false,
      context: [],
      cwd: w.repo,
      default: 'I use Postgres.',
      do: false,
      env: envOf(w, SESSION_A),
      header: null,
      options: [],
      priority: '3',
      question: 'Which database?',
      recommend: null,
      sessionId: null,
      to: null,
    });
    expect(asked.kind).toBe('filed');

    const before = sessionOf(await inboxSessions(w), SESSION_A);
    expect(before.records).toEqual({kind: 'read', open: [], problems: []});

    const fyi = await record(
      w,
      SESSION_A,
      'fyi',
      'The nightly export now skips archived tables.',
      {context: ['It saves a minute.']},
    );
    const reply = await record(
      w,
      SESSION_A,
      'reply',
      'Which database does the export use?',
      {answer: 'Postgres, because it already runs.'},
    );
    const closed = await record(w, SESSION_A, 'fyi', 'An fyi he archived.');
    const closing = runBr(w.repo, ['close', closed, '--reason', 'archived']);
    if (!closing.ok) throw new Error(`br close: ${closing.reason ?? '?'}`);
    const replyB = await record(w, SESSION_B, 'reply', 'Is B done?', {
      answer: 'Yes.\n\nBoth parts merged.',
    });

    const sessions = await inboxSessions(w);
    const a = sessionOf(sessions, SESSION_A);
    expect(a.records.kind).toBe('read');
    if (a.records.kind !== 'read') return;
    expect(a.records.problems).toEqual([]);
    const byId = (x: {id: string}, y: {id: string}): number =>
      x.id.localeCompare(y.id);
    expect([...a.records.open].sort(byId)).toEqual(
      [
        {
          answer: null,
          createdAt: createdAt(w, fyi),
          // home-base-qzftf.6.1 R-4: its --context line, the bead's description.
          detail: 'It saves a minute.',
          id: fyi,
          kind: 'fyi' as const,
          request: request.id,
          title: 'The nightly export now skips archived tables.',
        },
        {
          answer: 'Postgres, because it already runs.',
          createdAt: createdAt(w, reply),
          detail: null,
          id: reply,
          kind: 'reply' as const,
          request: request.id,
          title: 'Which database does the export use?',
        },
      ].sort(byId),
    );

    // The closed record is in the tree (open and closed, like questions) and
    // not in the list: the open filter is what leaves it out.
    expect(a.records.open.map((r) => r.id)).not.toContain(closed);
    const treeRecords = (a.model?.beads.records ?? []) as {id: string}[];
    expect(treeRecords.map((r) => r.id).sort()).toEqual(
      [fyi, reply, closed].sort(),
    );

    expect(sessionOf(sessions, SESSION_B).records).toEqual({
      kind: 'read',
      open: [
        {
          answer: 'Yes.\n\nBoth parts merged.',
          createdAt: createdAt(w, replyB),
          detail: null,
          id: replyB,
          kind: 'reply',
          request: null,
          title: 'Is B done?',
        },
      ],
      problems: [],
    });
    // Checked, and none: an empty list only from a read.
    expect(sessionOf(sessions, SESSION_C).records).toEqual({
      kind: 'read',
      open: [],
      problems: [],
    });

    // Requests and questions, the card, the status and the counts: the same
    // as before the records were filed. No record is a request or a question.
    expect(withoutRecords(a)).toEqual(withoutRecords(before));
    if (a.model == null) throw new Error('session A did not load');
    const beads = a.model.beads as {
      questions: {id: string}[];
      requests: {request: {id: string}}[];
    };
    const recordIds = [fyi, reply, closed];
    expect(beads.requests.map((node) => node.request.id)).toEqual([request.id]);
    expect(beads.questions).toHaveLength(1);
    for (const id of recordIds) {
      expect(beads.questions.map((q) => q.id)).not.toContain(id);
      expect(JSON.stringify(a.card)).not.toContain(id);
    }
  });

  test('a record whose session bead is not in the export is still listed, and the problem is named', async () => {
    const w = world([SESSION_A]);
    const fyi = await record(w, SESSION_A, 'fyi', 'Still listed.');
    const sessionBead = w.beadOf[SESSION_A] ?? '?';
    // What a lagging export looks like: the session bead's line is gone from
    // it, and the database still holds the bead (thread-pickup-export-behind).
    const path = join(w.repo, '.beads', 'issues.jsonl');
    const kept = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => !line.includes(`"id":${JSON.stringify(sessionBead)}`));
    writeFileSync(path, kept.join('\n'));

    const a = sessionOf(await inboxSessions(w), SESSION_A);
    expect(a.records.kind).toBe('read');
    if (a.records.kind !== 'read') return;
    expect(a.records.open.map((r) => r.id)).toEqual([fyi]);
    expect(a.records.problems).toEqual([
      `the session bead ${sessionBead} is in the database and not in the export, so the export may lack the session's newest records`,
    ]);
  });
});

// ---------------------------------------------------------------------------
// home-base-qx61b.2.4: an open record keeps its session past the --days window
// ---------------------------------------------------------------------------

/** 59 days after every world session's first prompt: all older than 30 days. */
const LATER = new Date('2030-03-01T12:00:00.000Z');

/**
 * The message log and transcript of one finished turn, at the session's first
 * prompt, so its status is one the window hides (💬 answered: no request, no
 * commit, the last word Claude's) and not ❔ unknown for want of a transcript.
 */
function finishedTurn(w: World, sessionId: string): void {
  const at = w.atOf[sessionId] ?? '?';
  const log = messageLogPath(sessionId, w.env);
  mkdirSync(dirname(log), {recursive: true});
  writeFileSync(
    log,
    [
      serializeMessageLine({
        at,
        cwd: w.repo,
        event: 'UserPromptSubmit',
        role: 'user',
        text: 'What does the old export do?',
      }),
      serializeMessageLine({
        at,
        cwd: w.repo,
        event: 'Stop',
        role: 'assistant',
        text: 'It copies the tables.',
      }),
    ].join(''),
  );
  const transcript = join(
    w.env.JUSTIN_THREADS_TRANSCRIPTS_ROOT ?? '?',
    w.repo.replace(/[^a-zA-Z0-9]/g, '-'),
    `${sessionId}.jsonl`,
  );
  mkdirSync(dirname(transcript), {recursive: true});
  writeFileSync(
    transcript,
    [
      {
        cwd: w.repo,
        message: {content: 'hi', role: 'user'},
        sessionId,
        timestamp: at,
        type: 'user',
      },
      {
        cwd: w.repo,
        message: {
          role: 'assistant',
          usage: {
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 1000,
            input_tokens: 10,
          },
        },
        sessionId,
        timestamp: at,
        type: 'assistant',
      },
      {subtype: 'turn_duration', timestamp: at, type: 'system'},
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n'),
  );
}

/** The inbox read at LATER with --days 30, and its sessions as printed. */
async function laterInbox(w: World): Promise<{
  counts: Record<string, number>;
  read: InboxRead;
  sessions: Map<string, SessionJson>;
}> {
  const inbox = await readInbox({
    cwd: w.repo,
    days: 30,
    env: w.env,
    now: LATER,
    repo: null,
  });
  if (inbox.kind !== 'read') throw new Error(inbox.reason);
  const json = JSON.parse(JSON.stringify(inboxJson(inbox.read))) as {
    olderShownCounts: Record<string, number>;
    sessions: SessionJson[];
  };
  return {
    counts: json.olderShownCounts,
    read: inbox.read,
    sessions: new Map(json.sessions.map((s) => [s.sessionId, s])),
  };
}

function renderLater(read: InboxRead): string {
  return renderInbox(read, {
    all: false,
    days: 30,
    now: LATER,
    order: 'recent',
    style: PLAIN_STYLE,
    timeZone: 'UTC',
  });
}

const OPEN_RECORDS_HEADING =
  '## 📬 Older than 30 days, with an FYI or answer you have not archived (1)';

describe('thread inbox: an open record keeps its session past the --days window (home-base-qx61b.2.4)', () => {
  test('a session older than the window with an open record has a row in --json, olderShown openRecords, and its record; the printed inbox lists it last under its own heading', async () => {
    const w = world([SESSION_A, SESSION_C]);
    finishedTurn(w, SESSION_A);
    finishedTurn(w, SESSION_C);
    const fyi = await record(w, SESSION_A, 'fyi', 'The old export finished.');

    const {counts, read, sessions} = await laterInbox(w);
    const a = sessionOf(sessions, SESSION_A);
    // A status the window hides: only the record keeps this row.
    expect((a.status as {kind: string} | null)?.kind).toBe('answered');
    expect(a.olderShown).toBe('openRecords');
    expect(a.records).toEqual({
      kind: 'read',
      open: [
        {
          answer: null,
          createdAt: createdAt(w, fyi),
          // No --context: null, never ''.
          detail: null,
          id: fyi,
          kind: 'fyi',
          request: null,
          title: 'The old export finished.',
        },
      ],
      problems: [],
    });
    expect(counts.openRecords).toBe(1);
    // Session C is as old, with no record: hidden and counted, as before.
    expect(sessions.has(SESSION_C)).toBe(false);
    expect(read.hiddenByAge).toEqual({answered: 1});

    const text = renderLater(read);
    const heading = text.indexOf(OPEN_RECORDS_HEADING);
    expect(heading).toBeGreaterThan(-1);
    expect(text.split(`--resume ${SESSION_A}`).length - 1).toBe(1);
    expect(text.indexOf(`--resume ${SESSION_A}`)).toBeGreaterThan(heading);
    expect(text).toContain(
      '- **🕰️ Older than 30 days, shown anyway:** 1 (1 with an FYI or answer you have not archived), listed last',
    );
  });

  test('the same session whose only record is closed is hidden as before, and counted in hiddenByAge', async () => {
    const w = world([SESSION_A]);
    finishedTurn(w, SESSION_A);
    const closed = await record(w, SESSION_A, 'fyi', 'An fyi he archived.');
    const closing = runBr(w.repo, ['close', closed, '--reason', 'archived']);
    if (!closing.ok) throw new Error(`br close: ${closing.reason ?? '?'}`);

    const {counts, read, sessions} = await laterInbox(w);
    expect(sessions.has(SESSION_A)).toBe(false);
    expect(read.hiddenByAge).toEqual({answered: 1});
    expect(counts.openRecords).toBe(0);
    expect(renderLater(read)).not.toContain('📬');
  });

  test('a session another rule keeps keeps that rule’s reason: waiting on you stays waiting', async () => {
    const w = world([SESSION_A]);
    finishedTurn(w, SESSION_A);
    const asked = await fileAsk({
      approve: false,
      context: [],
      cwd: w.repo,
      default: null,
      do: false,
      env: envOf(w, SESSION_A),
      header: null,
      options: [],
      priority: '0',
      question: 'Still want the old export?',
      recommend: null,
      sessionId: null,
      to: null,
    });
    expect(asked.kind).toBe('filed');
    const fyi = await record(w, SESSION_A, 'fyi', 'The old export finished.');

    const {counts, read, sessions} = await laterInbox(w);
    const a = sessionOf(sessions, SESSION_A);
    expect(a.olderShown).toBe('waiting');
    expect(
      a.records.kind === 'read' ? a.records.open.map((r) => r.id) : null,
    ).toEqual([fyi]);
    expect(counts.openRecords).toBe(0);
    expect(counts.waiting).toBe(1);
    const text = renderLater(read);
    expect(text).toContain('## 🛑 Older than 30 days, waiting on you (1)');
    expect(text).not.toContain('📬');
  });

  test('a session whose records were read with problems is shown as before: export behind stays export behind', async () => {
    const w = world([SESSION_A]);
    finishedTurn(w, SESSION_A);
    const fyi = await record(w, SESSION_A, 'fyi', 'Still listed.');
    const sessionBead = w.beadOf[SESSION_A] ?? '?';
    const path = join(w.repo, '.beads', 'issues.jsonl');
    const kept = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => !line.includes(`"id":${JSON.stringify(sessionBead)}`));
    writeFileSync(path, kept.join('\n'));

    const {counts, sessions} = await laterInbox(w);
    const a = sessionOf(sessions, SESSION_A);
    expect(a.olderShown).toBe('exportBehind');
    expect(a.records.kind).toBe('read');
    if (a.records.kind !== 'read') return;
    expect(a.records.open.map((r) => r.id)).toEqual([fyi]);
    expect(a.records.problems).not.toEqual([]);
    expect(counts.openRecords).toBe(0);
  });
});

describe('keptByOpenRecords: only an open record read with no problems keeps a session', () => {
  const open = {
    answer: null,
    createdAt: null,
    detail: null,
    id: 't-1',
    kind: 'fyi' as const,
    request: null,
    title: 'x',
  };

  test('an open record, read with no problems: kept', () => {
    expect(keptByOpenRecords({kind: 'read', open: [open], problems: []})).toBe(
      true,
    );
  });

  test('no open record: not kept', () => {
    expect(keptByOpenRecords({kind: 'read', open: [], problems: []})).toBe(
      false,
    );
  });

  test('an open record from a read with problems: not kept by the record alone', () => {
    expect(
      keptByOpenRecords({
        kind: 'read',
        open: [open],
        problems: ['the export could not be read'],
      }),
    ).toBe(false);
  });

  test('records that could not be read: not kept', () => {
    expect(keptByOpenRecords({kind: 'unknown', reason: 'did not load'})).toBe(
      false,
    );
  });
});

describe('sessionRecordsJson: a session that did not load is unknown, never "no records"', () => {
  test('a tracked session that did not load: unknown, with why', () => {
    expect(
      sessionRecordsJson({
        loaded: null,
        tracked: true,
        unreadable: '/x/.beads/issues.jsonl does not exist',
      }),
    ).toEqual({
      kind: 'unknown',
      reason:
        'the session did not load, so its records were not read: /x/.beads/issues.jsonl does not exist',
    });
  });

  test('an untracked session: unknown, because it has no session bead', () => {
    expect(
      sessionRecordsJson({loaded: null, tracked: false, unreadable: null}),
    ).toEqual({
      kind: 'unknown',
      reason: 'the session has no session bead, so no records were read for it',
    });
  });
});

/** A record bead as the session tree holds it, with the description given. */
function recordIssue(label: 'fyi' | 'reply', description: string | null) {
  return {
    beadsDir: '/x/.beads',
    closeReason: null,
    closedAt: null,
    createdAt: '2030-01-01T00:00:00.000Z',
    description,
    id: 't-9',
    issueType: 'docs',
    labels: [label, 'sid:a11c0000'],
    notes: null,
    parentIds: [],
    priority: 4,
    status: 'open',
    title: 'One line',
    updatedAt: null,
  };
}

describe('recordJson: an fyi carries its detail, a reply never does (home-base-qzftf.6.1 R-4)', () => {
  test('an fyi with --context lines: detail is the description, trimmed', () => {
    const json = recordJson(
      recordIssue('fyi', '  It saves a minute.\nThe old one took two.\n\n'),
    );
    expect(json.detail).toBe('It saves a minute.\nThe old one took two.');
    expect(json.answer).toBeNull();
  });

  test('an fyi with no description, or a blank one: detail null, never ""', () => {
    expect(recordJson(recordIssue('fyi', null)).detail).toBeNull();
    expect(recordJson(recordIssue('fyi', ' \n ')).detail).toBeNull();
  });

  test('a reply: its description is the answer, and detail is null', () => {
    const json = recordJson(recordIssue('reply', 'Postgres.'));
    expect(json.answer).toBe('Postgres.');
    expect(json.detail).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// home-base-5igc3.77 step 1 (F3): questions closed inside the window in a
// session the window hides by age are printed in `closedInHiddenSessions`.
// Kept in this file for its world: a session the window hides (finishedTurn)
// read at LATER. br writes a real closing time, so each test sets the
// export's `closed_at` by hand to a time inside or before the window.
// NEGATIVE CONTROL (run 2026-12-11, in the bead's notes): with the
// `hiddenClosedOf` call in readInboxOnce removed, the first test fails on the
// missing session.
// ---------------------------------------------------------------------------

/** A P4 question of the session, closed with `reason`. */
async function closedQuestion(
  w: World,
  sessionId: string,
  question: string,
  reason: string,
): Promise<string> {
  const asked = await fileAsk({
    approve: false,
    context: [],
    cwd: w.repo,
    default: null,
    do: false,
    env: envOf(w, sessionId),
    header: null,
    options: [],
    priority: '4',
    question,
    recommend: null,
    sessionId: null,
    to: null,
  });
  if (asked.kind !== 'filed') throw new Error(JSON.stringify(asked));
  const closing = runBr(w.repo, ['close', asked.id, '--reason', reason]);
  if (!closing.ok) throw new Error(`br close: ${closing.reason ?? '?'}`);
  return asked.id;
}

/**
 * Each named bead's export line given that `closed_at`, after every br write
 * (br rewrites the whole export on each write, so a patch made earlier is
 * lost).
 */
function setClosedAt(w: World, closedAt: Record<string, string>): void {
  const exportPath = join(w.repo, '.beads', 'issues.jsonl');
  const lines = readFileSync(exportPath, 'utf8').split('\n');
  let found = 0;
  const patched = lines.map((line) => {
    if (line.trim() === '') return line;
    const issue = JSON.parse(line) as Record<string, unknown>;
    const at = typeof issue.id === 'string' ? closedAt[issue.id] : undefined;
    if (at == null) return line;
    found += 1;
    return JSON.stringify({...issue, closed_at: at});
  });
  const wanted = Object.keys(closedAt).length;
  if (found !== wanted) throw new Error(`${found} of ${wanted} export lines`);
  writeFileSync(exportPath, patched.join('\n'));
}

type HiddenJson = {
  days: number;
  sessions: {
    questions:
      | {closeReason: null | string; closedAt: null | string; id: string}[]
      | null;
    reason: null | string;
    sessionBeadId: null | string;
    sessionId: string;
    statusKind: string;
  }[];
};

async function hiddenKeyLater(w: World): Promise<HiddenJson | null> {
  const inbox = await readInbox({
    cwd: w.repo,
    days: 30,
    env: w.env,
    now: LATER,
    repo: null,
  });
  if (inbox.kind !== 'read') throw new Error(inbox.reason);
  const json = JSON.parse(JSON.stringify(inboxJson(inbox.read))) as {
    closedInHiddenSessions: HiddenJson | null;
  };
  return json.closedInHiddenSessions;
}

describe('thread inbox --json: closedInHiddenSessions (home-base-5igc3.77 step 1)', () => {
  test('a hidden session: its question closed inside the window is in the key; one closed before the window is not', async () => {
    const w = world([SESSION_A]);
    const inside = await closedQuestion(
      w,
      SESSION_A,
      'Keep the old export?',
      'answer: yes',
    );
    const before = await closedQuestion(
      w,
      SESSION_A,
      'Rename the export?',
      'answer: no',
    );
    setClosedAt(w, {
      [before]: '2030-01-10T09:00:00.000Z',
      [inside]: '2030-02-20T09:00:00.000Z',
    });
    finishedTurn(w, SESSION_A);

    const key = await hiddenKeyLater(w);
    expect(key?.days).toBe(30);
    expect(key?.sessions.map((s) => s.sessionId)).toEqual([SESSION_A]);
    const [session] = key?.sessions ?? [];
    expect(session?.sessionBeadId).toBe(w.beadOf[SESSION_A] ?? '?');
    expect(session?.statusKind).toBe('answered');
    expect(session?.reason).toBeNull();
    expect(session?.questions?.map((q) => q.id)).toEqual([inside]);
    expect(session?.questions?.[0]?.closeReason).toBe('answer: yes');
    expect(session?.questions?.[0]?.closedAt).toBe('2030-02-20T09:00:00.000Z');
    expect(JSON.stringify(key)).not.toContain(before);
  });

  test('a session the window shows is not in the key, though its question closed inside the window', async () => {
    const w = world([SESSION_A]);
    const inside = await closedQuestion(
      w,
      SESSION_A,
      'Keep the old export?',
      'answer: yes',
    );
    setClosedAt(w, {[inside]: '2030-02-20T09:00:00.000Z'});
    // Its last turn inside the window: shown, so its question is the row's.
    w.atOf[SESSION_A] = '2030-02-25T09:00:00.000Z';
    finishedTurn(w, SESSION_A);

    const key = await hiddenKeyLater(w);
    expect(key).toEqual({days: 30, sessions: []});
  });

  test('a hidden session with no question closed inside the window is not listed', async () => {
    const w = world([SESSION_A]);
    const before = await closedQuestion(
      w,
      SESSION_A,
      'Rename the export?',
      'answer: no',
    );
    setClosedAt(w, {[before]: '2030-01-10T09:00:00.000Z'});
    finishedTurn(w, SESSION_A);
    const {read} = await laterInbox(w);
    // Hidden by age, as in the first test, so the empty key is the rule.
    expect(read.hiddenByAge).toEqual({answered: 1});
    expect(await hiddenKeyLater(w)).toEqual({days: 30, sessions: []});
  });

  test('a read built by hand prints the key as null: not read, never an empty list', () => {
    const json = inboxJson({
      beforeRestart: {ok: false, reason: 'not read'},
      corrupt: [],
      hiddenByAge: {},
      indexPath: '/nowhere',
      inputDrafts: {kind: 'failed', reason: 'not read'},
      missing: false,
      panes: {ok: false, reason: 'not looked up'},
      readMarks: {kind: 'read'},
      rows: [],
      sessionDirt: [],
      testSessions: [],
      untracked: {
        devRoot: '/nowhere',
        failures: [],
        oldReports: null,
        outsideRoot: {directories: 0, sessions: 0},
        unattributed: [],
        unplaced: 0,
      },
    });
    expect(json.closedInHiddenSessions).toBeNull();
  });
});
