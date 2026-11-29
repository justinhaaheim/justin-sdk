/**
 * Light records (home-base-qx61b.2): `thread fyi` and `thread reply` (R1, R3),
 * the one no-change test over the session tree, Part 1 of `thread status`,
 * the handoff pickup's carry lists and the session model the inbox prints
 * (R1), the adopt-candidate exclusion (R1), and `thread done` / `thread
 * archive` closing a session's open records (R2).
 *
 * Every test that touches beads runs the REAL `br` in a throwaway workspace
 * under $TMPDIR; `needBr()` THROWS when br is missing, so nothing passes
 * silently. Negative controls: recorded in home-base-qx61b.2's notes.
 */

import type {SessionTree} from '../src/thread/session-tree';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';

import {brChildren, brCreate, brShow, runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {fileAsk} from '../src/thread/ask';
import {
  FYI_LABEL,
  RECORD_BEAD_TYPE,
  REPLY_LABEL,
} from '../src/thread/ask-format';
import {predecessorWork} from '../src/thread/handoff-pickup';
import {
  describeRecordOutcome,
  fileRecord,
  type RecordKind,
  validateRecord,
} from '../src/thread/records';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead, toLabel} from '../src/thread/session-bead';
import {closeSession, unmarkSession} from '../src/thread/session-marks';
import {
  loadSessionReport,
  renderThreadStatus,
} from '../src/thread/session-report';
import {sessionBeadsLabelled} from '../src/thread/session-select';
import {adoptCandidates} from '../src/thread/session-status';
import {readSessionTree} from '../src/thread/session-tree';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-dddd-4eee-8fff-0123456789ab';
const NOW = new Date('2030-01-01T12:00:00.000Z');
const ON = {enabled: true, sessionBeads: true};

// Each test makes many real br calls: five timed out at about 5.0 to 5.3 s,
// bun's default, at a load average near 200 (2026-11-28).
setDefaultTimeout(60_000);

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  env: Record<string, string | undefined>;
  repo: string;
  sb: Sandbox;
  sessionBead: string;
}

/** A state dir, the knobs, a beads repo, and this session's bead filed in it. */
function world(sessionId = SESSION): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({componentConfig: {thread: ON}}),
  );
  // The status test's env: empty chores and vitals dirs, so Part 1 reads no
  // real health file from this Mac.
  const env: Record<string, string | undefined> = {
    CHORES_STATE_DIR: join(sb.path, 'chores-state'),
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: sessionId,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    VITALS_STATE_DIR: join(sb.path, 'vitals-state'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'records-repo', {'README.md': '# records\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: '2030-01-01T09:00:00.000Z', text: 'Look at the export'},
    now: new Date('2030-01-01T09:00:01.000Z'),
    sessionId,
  });
  if (filed.kind !== 'created') {
    throw new Error(`session bead not filed: ${filed.detail}`);
  }
  return {env, repo, sb, sessionBead: filed.beadId};
}

function show(w: World, id: string) {
  const shown = brShow({cwd: w.repo}, id);
  if (shown.kind !== 'ok') throw new Error(`br show ${id}: ${shown.kind}`);
  return shown.issue;
}

function childrenOf(w: World, id: string): string[] {
  const listed = brChildren({cwd: w.repo}, id);
  if (listed.kind !== 'ok')
    throw new Error(`br children ${id}: ${listed.kind}`);
  return listed.children.map((child) => child.id);
}

async function record(
  w: World,
  kind: RecordKind,
  overrides: {
    agentId?: string;
    answer?: null | string;
    context?: string[];
    text?: null | string;
    to?: null | string;
  } = {},
) {
  return await fileRecord({
    answer: kind === 'reply' ? 'Postgres, because it already runs.' : null,
    context: [],
    cwd: w.repo,
    env: w.env,
    kind,
    sessionId: null,
    text:
      kind === 'fyi'
        ? 'The nightly export now skips archived tables.'
        : 'Which database does the export use?',
    to: null,
    ...overrides,
  });
}

async function request(w: World, title: string) {
  const filed = await fileRequest({
    bead: null,
    cwd: w.repo,
    doneWhen: null,
    env: w.env,
    here: false,
    sessionId: null,
    title,
  });
  if (filed.kind !== 'filed') throw new Error(`request: ${filed.kind}`);
  return filed;
}

// ---------------------------------------------------------------------------

describe('validateRecord: only the one line, and the answer for a reply', () => {
  const refusals: [string, Parameters<typeof validateRecord>[0], RegExp][] = [
    [
      'an fyi with no text',
      {answer: null, context: [], kind: 'fyi', text: '  '},
      /give the one line Justin should know/,
    ],
    [
      'a reply with no question',
      {answer: 'yes', context: [], kind: 'reply', text: null},
      /give his question, in his words/,
    ],
    [
      'a reply with no answer',
      {answer: ' ', context: [], kind: 'reply', text: 'Why?'},
      /give the answer/,
    ],
    [
      'a text over 500 characters',
      {answer: null, context: [], kind: 'fyi', text: 'x'.repeat(501)},
      /the text is 501 characters; the limit is 500/,
    ],
  ];
  for (const [name, input, reason] of refusals) {
    test(`refuses ${name}, in one line`, () => {
      const result = validateRecord(input);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.reason).toMatch(reason);
      expect(result.reason).not.toContain('\n');
    });
  }

  test('the answer is free text: kept as written, several lines included', () => {
    const result = validateRecord({
      answer: 'Yes.\n\nBecause:\n- it runs\n- it is backed up',
      context: [],
      kind: 'reply',
      text: 'Should we keep  Postgres?',
    });
    expect(result).toEqual({
      description: 'Yes.\n\nBecause:\n- it runs\n- it is backed up',
      ok: true,
      title: 'Should we keep Postgres?',
    });
  });
});

describe('thread fyi and thread reply (real br)', () => {
  test('each files ONE docs bead labelled fyi or reply plus sid:, with NO parent, at P4, and exits 0', async () => {
    const w = world();
    const fyi = await record(w, 'fyi', {context: ['It saves a minute.']});
    const reply = await record(w, 'reply');
    expect([fyi.kind, reply.kind]).toEqual(['filed', 'filed']);
    if (fyi.kind !== 'filed' || reply.kind !== 'filed') return;

    const fyiBead = show(w, fyi.id);
    expect(fyiBead.issueType).toBe(RECORD_BEAD_TYPE);
    expect(fyiBead.issueType).toBe('docs');
    expect(fyiBead.labels.sort()).toEqual([FYI_LABEL, `sid:${SESSION}`]);
    expect(fyiBead.title).toBe('The nightly export now skips archived tables.');
    expect(fyiBead.description).toBe('It saves a minute.');
    expect(fyiBead.priority).toBe(4);
    expect(fyiBead.status).toBe('open');

    const replyBead = show(w, reply.id);
    expect(replyBead.issueType).toBe('docs');
    expect(replyBead.labels.sort()).toEqual([REPLY_LABEL, `sid:${SESSION}`]);
    expect(replyBead.title).toBe('Which database does the export use?');
    expect(replyBead.description).toBe('Postgres, because it already runs.');

    // No parent: neither is a child of the session bead (br's own answer),
    // and neither has a child id under it.
    expect(childrenOf(w, w.sessionBead)).toEqual([]);
    for (const id of [fyi.id, reply.id]) {
      expect(id.startsWith(`${w.sessionBead}.`)).toBe(false);
      for (const label of ['ask', 'request']) {
        expect(show(w, id).labels).not.toContain(label);
      }
    }

    const printed = describeRecordOutcome('thread fyi', fyi);
    expect(printed.exitCode).toBe(0);
    expect(printed.lines).toEqual([
      `fyi ${fyi.id} · for session ${w.sessionBead} (not linked to a request: no request is in progress)`,
    ]);
  });

  test('a missing text, question or answer exits 2 with one line and files NOTHING', async () => {
    const w = world();
    const refused = [
      await record(w, 'fyi', {text: ''}),
      await record(w, 'reply', {text: null}),
      await record(w, 'reply', {answer: ''}),
    ];
    for (const outcome of refused) {
      expect(outcome.kind).toBe('invalid');
      const printed = describeRecordOutcome('thread reply', outcome);
      expect(printed.exitCode).toBe(2);
      expect(printed.lines).toHaveLength(1);
      expect(printed.lines[0]).toMatch(/^thread reply: refused — /);
    }
    const listed = runBr(w.repo, ['list', '--all', '--json']);
    expect(listed.ok).toBe(true);
    expect(listed.stdout).not.toContain('"fyi"');
    expect(listed.stdout).not.toContain('"reply"');
  });

  test('a subagent is refused (exit 1) and nothing is filed', async () => {
    const w = world();
    const outcome = await record(w, 'fyi', {agentId: 'agent-123'});
    expect(outcome.kind).toBe('subagent');
    const printed = describeRecordOutcome('thread fyi', outcome);
    expect(printed.exitCode).toBe(1);
    expect(printed.lines[0]).toContain(
      'this is a subagent (agent_id=agent-123)',
    );
    const listed = runBr(w.repo, ['list', '--all', '--json']);
    expect(listed.stdout).not.toContain('"fyi"');
  });

  test('links the only in-progress request by a to: label, never a parent; --to links the named bead; an unknown --to fails (exit 1)', async () => {
    const w = world();
    const first = await request(w, 'Build the export');
    const linked = await record(w, 'fyi');
    expect(linked.kind).toBe('filed');
    if (linked.kind !== 'filed') return;
    expect(linked.request?.id).toBe(first.id);
    expect(show(w, linked.id).labels.sort()).toEqual(
      [FYI_LABEL, `sid:${SESSION}`, toLabel(first.id)].sort(),
    );
    expect(childrenOf(w, first.id)).toEqual([]);

    const other = brCreate({cwd: w.repo}, {title: 'Some task', type: 'task'});
    if (other.kind !== 'ok') throw new Error('task not filed');
    const named = await record(w, 'reply', {to: other.id});
    expect(named.kind === 'filed' && named.request?.id).toBe(other.id);
    if (named.kind === 'filed') {
      expect(show(w, named.id).labels).toContain(toLabel(other.id));
    }

    // Two in progress: linked to none, and it says why.
    await request(w, 'Fix the import');
    const unlinked = await record(w, 'fyi', {text: 'Both run nightly.'});
    expect(unlinked.kind).toBe('filed');
    if (unlinked.kind !== 'filed') return;
    expect(unlinked.request).toBeNull();
    expect(unlinked.unlinkedWhy).toContain('2 requests are in progress');

    const missing = await record(w, 'reply', {to: 't-nope'});
    expect(missing.kind).toBe('failed');
    if (missing.kind !== 'failed') return;
    expect(missing.reason).toContain(
      "is in neither this session's beads DB nor the current directory's",
    );
    expect(describeRecordOutcome('thread reply', missing).exitCode).toBe(1);
  });

  test('knob off: refused (exit 1), nothing filed', async () => {
    const w = world();
    const outcome = await fileRecord({
      answer: null,
      context: [],
      cwd: w.repo,
      env: {...w.env, XDG_CONFIG_HOME: join(w.sb.path, 'off-xdg')},
      kind: 'fyi',
      sessionId: null,
      text: 'Anything',
      to: null,
    });
    expect(outcome.kind).toBe('disabled');
    expect(describeRecordOutcome('thread fyi', outcome).exitCode).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// R1's no-change test.

/** Everything a record must not change, captured in one go. */
async function readersOf(w: World): Promise<{
  carry: unknown;
  model: SessionTree;
  partOne: string;
  tree: SessionTree;
}> {
  const tree = readSessionTree({
    beadsDirs: [join(w.repo, '.beads')],
    sessionBeadId: w.sessionBead,
    sessionId: SESSION,
  });
  const carry = predecessorWork({
    env: w.env,
    oldBeadId: w.sessionBead,
    oldDb: join(w.repo, '.beads', 'beads.db'),
    readTree: readSessionTree,
    sessionId: SESSION,
  });
  const load = await loadSessionReport({
    asIfYielded: true,
    cwd: w.repo,
    env: w.env,
    now: NOW,
    selector: null,
    sessionId: null,
  });
  if (load.kind !== 'loaded') {
    throw new Error(`not loaded: ${JSON.stringify(load)}`);
  }
  return {
    carry,
    // The session model's tree: what `thread inbox --json` prints under
    // model.beads, which home-base's session-restart reads.
    model: load.model.beads,
    partOne: renderThreadStatus(load, {
      now: NOW,
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    }),
    tree,
  };
}

describe('R1: a record changes nothing a session reader shows', () => {
  test('the session tree, thread status, the handoff carry lists and the session model are the same after one fyi and one reply', async () => {
    const w = world();
    const work = await request(w, 'Build the export');
    const asked = await fileAsk({
      approve: false,
      context: [],
      cwd: w.repo,
      default: 'I use Postgres.',
      do: false,
      env: w.env,
      header: null,
      options: [],
      priority: '3',
      question: 'Which database?',
      recommend: null,
      sessionId: null,
      to: null,
    });
    expect(asked.kind).toBe('filed');

    const before = await readersOf(w);
    // The fixture is what it claims: one request, one question, no problem.
    expect(before.tree.problems).toEqual([]);
    expect(before.tree.requests.map((node) => node.request.id)).toEqual([
      work.id,
    ]);
    expect(before.tree.questions).toHaveLength(1);

    const fyi = await record(w, 'fyi');
    const reply = await record(w, 'reply');
    expect([fyi.kind, reply.kind]).toEqual(['filed', 'filed']);

    const after = await readersOf(w);
    expect(after.tree).toEqual(before.tree);
    expect(after.carry).toEqual(before.carry);
    expect(after.model).toEqual(before.model);
    expect(after.partOne).toBe(before.partOne);
  });

  test('negative control: the same record filed WITH the session bead as its parent shows as a request', () => {
    const w = world();
    const before = readSessionTree({
      beadsDirs: [join(w.repo, '.beads')],
      sessionBeadId: w.sessionBead,
      sessionId: SESSION,
    });
    expect(before.requests).toEqual([]);
    const parented = brCreate(
      {cwd: w.repo},
      {
        labels: [FYI_LABEL, `sid:${SESSION}`],
        parent: w.sessionBead,
        title: 'A record under the session bead',
        type: RECORD_BEAD_TYPE,
      },
    );
    if (parented.kind !== 'ok') throw new Error('not filed');
    const after = readSessionTree({
      beadsDirs: [join(w.repo, '.beads')],
      sessionBeadId: w.sessionBead,
      sessionId: SESSION,
    });
    expect(after.requests.map((node) => node.request.id)).toEqual([
      parented.id,
    ]);
  });
});

describe('R1: adoptCandidates never offers a record for adoption', () => {
  const empty: SessionTree = {
    problems: [],
    questions: [],
    requests: [],
    session: null,
    sessionMissing: null,
  };
  const bead = (id: string, labels: string[]) => ({
    beadsDir: '/x/.beads',
    closeReason: null,
    closedAt: null,
    createdAt: '2030-01-01T09:00:00.000Z',
    description: null,
    id,
    issueType: 'task',
    labels,
    notes: null,
    parentIds: [],
    priority: 2,
    status: 'open',
    title: id,
    updatedAt: null,
  });

  test('a bead labelled fyi or reply is skipped; a plain bead is offered', () => {
    const offered = adoptCandidates(empty, [
      bead('t-plain', []),
      bead('t-fyi', [FYI_LABEL]),
      bead('t-reply', [REPLY_LABEL]),
    ]);
    expect(offered.map((group) => group.bead.id)).toEqual(['t-plain']);
  });
});

// ---------------------------------------------------------------------------
// R2: thread done and thread archive close the session's open records.

const OTHER_SESSION = '5e551011-eeee-4fff-8aaa-0123456789ab';

/** A record of ANOTHER session, filed in the same DB with plain br. */
function othersRecord(w: World): string {
  const filed = brCreate(
    {cwd: w.repo},
    {
      labels: [FYI_LABEL, `sid:${OTHER_SESSION}`],
      title: 'Another session’s note',
      type: RECORD_BEAD_TYPE,
    },
  );
  if (filed.kind !== 'ok') throw new Error('not filed');
  return filed.id;
}

async function filedRecord(
  w: World,
  kind: RecordKind,
  text: string,
): Promise<string> {
  const outcome = await record(w, kind, {text});
  if (outcome.kind !== 'filed') throw new Error(`record: ${outcome.kind}`);
  return outcome.id;
}

describe('R2: thread done and thread archive close the session’s open records', () => {
  test('done closes its open fyi and reply records with the done reason; a closed record and another session’s record are left alone', async () => {
    const w = world();
    const fyi = await filedRecord(w, 'fyi', 'The export is faster.');
    const reply = await filedRecord(w, 'reply', 'Is it faster?');
    const closedEarlier = await filedRecord(w, 'fyi', 'Already read.');
    const closedOut = runBr(w.repo, [
      'close',
      closedEarlier,
      '--reason=archived: read it',
    ]);
    expect(closedOut.ok).toBe(true);
    const theirs = othersRecord(w);

    const outcome = await closeSession('done', {
      cwd: w.repo,
      env: w.env,
      reason: 'wrapped up',
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('closed');
    if (outcome.kind !== 'closed') return;
    expect(outcome.failures).toEqual([]);
    expect(outcome.closed.map((bead) => bead.id).sort()).toEqual(
      [fyi, reply].sort(),
    );
    for (const id of [fyi, reply]) {
      expect(show(w, id).status).toBe('closed');
      expect(show(w, id).closeReason).toBe('done: Justin — wrapped up');
      expect(show(w, id).labels).not.toContain('archived');
    }
    expect(show(w, closedEarlier).closeReason).toBe('archived: read it');
    expect(show(w, theirs).status).toBe('open');
    expect(show(w, w.sessionBead).status).toBe('closed');
  });

  test('archive closes them with "archived: …", labels each archived, and thread unmark puts both back', async () => {
    const w = world();
    const fyi = await filedRecord(w, 'fyi', 'The export is faster.');
    const reply = await filedRecord(w, 'reply', 'Is it faster?');
    const theirs = othersRecord(w);
    const outcome = await closeSession('archive', {
      cwd: w.repo,
      env: w.env,
      reason: 'parked',
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('closed');
    if (outcome.kind !== 'closed') return;
    expect(outcome.failures).toEqual([]);
    for (const id of [fyi, reply]) {
      expect(show(w, id).status).toBe('closed');
      expect(show(w, id).closeReason).toBe('archived: parked');
      expect(show(w, id).labels).toContain('archived');
    }
    expect(show(w, theirs).status).toBe('open');
    expect(show(w, theirs).labels).not.toContain('archived');

    const undone = await unmarkSession({
      cwd: w.repo,
      env: w.env,
      mark: outcome.undoId,
      session: null,
    });
    expect(undone.kind).toBe('unmarked');
    if (undone.kind !== 'unmarked') return;
    expect(undone.failures).toEqual([]);
    for (const id of [fyi, reply]) {
      expect(show(w, id).status).toBe('open');
      expect(show(w, id).labels).not.toContain('archived');
    }
  });

  test('nothing is closed when the session’s records cannot be listed, even though its questions and requests can', async () => {
    const w = world();
    const work = await request(w, 'Build the export');
    const fyi = await filedRecord(w, 'fyi', 'The export is faster.');
    const failingFyi: typeof sessionBeadsLabelled = (session, filters, env) =>
      filters.label === FYI_LABEL
        ? {issues: [], problems: ['could not read the fyi records (test)']}
        : sessionBeadsLabelled(session, filters, env);
    const outcome = await closeSession('done', {
      cwd: w.repo,
      env: w.env,
      listLabelled: failingFyi,
      reason: null,
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.reason).toContain('nothing was closed');
    expect(outcome.reason).toContain('could not read the fyi records (test)');
    expect(show(w, fyi).status).toBe('open');
    expect(show(w, work.id).status).toBe('in_progress');
    expect(show(w, w.sessionBead).status).toBe('in_progress');
  });
});
