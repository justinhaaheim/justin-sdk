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

import {brChildren, brClose, brCreate, brShow, runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {fileAsk} from '../src/thread/ask';
import {
  FYI_LABEL,
  RECORD_BEAD_TYPE,
  REPLY_LABEL,
} from '../src/thread/ask-format';
import {
  flagText,
  repeatedFlags,
  repeatedFlagsReason,
} from '../src/thread/flag-values';
import {predecessorWork} from '../src/thread/handoff-pickup';
import {
  describeRecordOutcome,
  fileRecord,
  type RecordKind,
  recordToFlag,
  validateRecord,
} from '../src/thread/records';
import {describeRequestOutcome, fileRequest} from '../src/thread/request';
import {ensureSessionBead, toLabel} from '../src/thread/session-bead';
import {
  closeSession,
  describeCloseOutcome,
  describeUnmarkOutcome,
  unmarkSession,
} from '../src/thread/session-marks';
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
    answerFile?: null | string;
    context?: string[];
    contextFile?: null | string;
    noTo?: boolean;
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

async function filedRecord(
  w: World,
  kind: RecordKind,
  text: string,
): Promise<string> {
  const outcome = await record(w, kind, {text});
  if (outcome.kind !== 'filed') throw new Error(`record: ${outcome.kind}`);
  return outcome.id;
}

/** Every fyi or reply bead in the world's DB, open or closed. */
function recordsIn(w: World): {id: string; labels: string[]}[] {
  const listed = runBr(w.repo, ['list', '--all', '--json', '--limit', '0']);
  if (!listed.ok) throw new Error(`br list: ${listed.reason ?? '?'}`);
  const parsed = JSON.parse(listed.stdout) as {
    issues: {id: string; labels?: string[]}[];
  };
  return parsed.issues
    .map((issue) => ({id: issue.id, labels: issue.labels ?? []}))
    .filter(
      (issue) =>
        issue.labels.includes(FYI_LABEL) || issue.labels.includes(REPLY_LABEL),
    );
}

/** `thread …` through the real CLI, in the world (temp state, temp beads). */
function cli(w: World, args: string[]) {
  const cliEntry = join(import.meta.dirname, '..', 'src', 'cli.ts');
  const env = Object.fromEntries(
    Object.entries({...process.env, ...w.env}).filter(
      (entry): entry is [string, string] => entry[1] != null,
    ),
  );
  const run = Bun.spawnSync([process.execPath, cliEntry, 'thread', ...args], {
    cwd: w.repo,
    env,
    stdin: 'ignore',
  });
  return {
    code: run.exitCode,
    err: run.stderr.toString(),
    out: run.stdout.toString(),
  };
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
    // F4 (home-base-qx61b.2.3): and nothing was filed.
    expect(recordsIn(w)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// home-base-qx61b.2.3: the review's fix round.

describe('F8: one-value flags as yargs hands them back', () => {
  test('repeatedFlags names the arrays; flagText passes strings and numbers, nulls the rest', () => {
    const argv = {answer: ['a', 'b'], session: 's', to: ['x', false]};
    expect(repeatedFlags(argv, ['answer', 'session', 'to', 'nope'])).toEqual([
      'answer',
      'to',
    ]);
    expect(repeatedFlagsReason([])).toBeNull();
    expect(repeatedFlagsReason(['answer'])).toBe(
      '--answer was given more than once; give it once',
    );
    expect(repeatedFlagsReason(['answer', 'to'])).toBe(
      '--answer, --to were each given more than once; give each once',
    );
    expect([
      flagText('t'),
      flagText(7),
      flagText(false),
      flagText(['a']),
      flagText(undefined),
    ]).toEqual(['t', '7', null, null, null]);
  });

  test('recordToFlag reads --to, --no-to, both, and --to twice', () => {
    expect(recordToFlag(undefined)).toEqual({
      noTo: false,
      repeated: false,
      to: null,
    });
    expect(recordToFlag('t-1')).toEqual({
      noTo: false,
      repeated: false,
      to: 't-1',
    });
    expect(recordToFlag(false)).toEqual({
      noTo: true,
      repeated: false,
      to: null,
    });
    expect(recordToFlag(['t-1', false])).toEqual({
      noTo: true,
      repeated: false,
      to: 't-1',
    });
    expect(recordToFlag(['t-1', 't-2'])).toEqual({
      noTo: false,
      repeated: true,
      to: 't-1',
    });
  });

  test('the CLI refuses a flag given twice with exit 2 and one line, and files nothing', () => {
    const w = world();
    const runs = [
      cli(w, ['reply', 'Why?', '--answer', 'a', '--answer', 'b']),
      cli(w, ['fyi', 'Note', '--to', 't-1', '--to', 't-2']),
      cli(w, ['fyi', 'Note', '--session', SESSION, '--session', SESSION]),
    ];
    const reasons = [
      'thread reply: refused — --answer was given more than once; give it once',
      'thread fyi: refused — --to was given more than once; give it once',
      'thread fyi: refused — --session was given more than once; give it once',
    ];
    for (const [index, run] of runs.entries()) {
      expect(run.code).toBe(2);
      expect(run.err.trim()).toBe(reasons[index] ?? '');
      expect(run.out).toBe('');
    }
    expect(recordsIn(w)).toEqual([]);
  });
});

describe('F3: --no-to files a record with no to: label', () => {
  test('with one request in progress, --no-to links none; --to with --no-to is refused (exit 2), nothing filed', async () => {
    const w = world();
    await request(w, 'Build the export');
    const side = await record(w, 'reply', {noTo: true});
    expect(side.kind).toBe('filed');
    if (side.kind !== 'filed') return;
    expect(side.request).toBeNull();
    expect(show(w, side.id).labels.sort()).toEqual(
      [REPLY_LABEL, `sid:${SESSION}`].sort(),
    );
    expect(describeRecordOutcome('thread reply', side).lines[0]).toContain(
      '(not linked to a request: --no-to)',
    );

    const both = await record(w, 'fyi', {noTo: true, to: side.id});
    expect(both.kind).toBe('invalid');
    expect(describeRecordOutcome('thread fyi', both)).toEqual({
      exitCode: 2,
      lines: [
        'thread fyi: refused — --to and --no-to together: give --to <id> to link a request, or --no-to to link none',
      ],
    });
    expect(recordsIn(w).map((item) => item.id)).toEqual([side.id]);
  });

  test('the CLI reads --no-to (yargs gives to: false) and refuses --to with --no-to', () => {
    const w = world();
    const filed = cli(w, ['fyi', 'A side note', '--no-to']);
    expect(filed.err).toBe('');
    expect(filed.code).toBe(0);
    expect(filed.out).toContain('(not linked to a request: --no-to)');
    const id = /^fyi (\S+) · /.exec(filed.out)?.[1] ?? '';
    expect(show(w, id).labels.some((label) => label.startsWith('to:'))).toBe(
      false,
    );
    const both = cli(w, ['fyi', 'Another', '--to', id, '--no-to']);
    expect(both.code).toBe(2);
    expect(both.err).toContain('--to and --no-to together');
    expect(recordsIn(w).map((item) => item.id)).toEqual([id]);
  });
});

describe('F1b: --answer-file and --context-file', () => {
  test('a multi-line answer from a file is kept as written', async () => {
    const w = world();
    const path = join(w.sb.path, 'answer.md');
    writeFileSync(path, 'Yes.\n\n- it runs\n- it is backed up\n');
    const outcome = await record(w, 'reply', {answer: null, answerFile: path});
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(show(w, outcome.id).description).toBe(
      'Yes.\n\n- it runs\n- it is backed up',
    );
  });

  test('a detail file is the fyi’s description, kept as written', async () => {
    const w = world();
    const path = join(w.sb.path, 'detail.md');
    writeFileSync(path, '  Line one.\nLine two.\n');
    const outcome = await record(w, 'fyi', {contextFile: path});
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(show(w, outcome.id).description).toBe('Line one.\nLine two.');
  });

  test('refused, nothing filed: an unreadable file (exit 1), an empty one (exit 2), and each file flag with its inline flag (exit 2)', async () => {
    const w = world();
    const empty = join(w.sb.path, 'empty.md');
    writeFileSync(empty, '  \n');
    const missing = join(w.sb.path, 'no-such-file.md');
    const cases: [Awaited<ReturnType<typeof record>>, 1 | 2, string][] = [
      [
        await record(w, 'reply', {answer: null, answerFile: missing}),
        1,
        `--answer-file ${missing} could not be read, so nothing was filed`,
      ],
      [
        await record(w, 'fyi', {contextFile: missing}),
        1,
        `--context-file ${missing} could not be read, so nothing was filed`,
      ],
      [
        await record(w, 'reply', {answer: null, answerFile: empty}),
        2,
        `--answer-file ${empty} is empty: put the answer in it`,
      ],
      [
        await record(w, 'fyi', {contextFile: empty}),
        2,
        `--context-file ${empty} is empty`,
      ],
      [
        await record(w, 'reply', {answer: 'Inline', answerFile: empty}),
        2,
        '--answer and --answer-file together',
      ],
      [
        await record(w, 'fyi', {context: ['Inline'], contextFile: empty}),
        2,
        '--context and --context-file together',
      ],
    ];
    for (const [outcome, exitCode, reason] of cases) {
      const printed = describeRecordOutcome('thread reply', outcome);
      expect(printed.exitCode).toBe(exitCode);
      expect(printed.lines).toHaveLength(1);
      expect(printed.lines[0]).toContain(reason);
    }
    expect(recordsIn(w)).toEqual([]);
  });

  test('the CLI passes --answer-file through', () => {
    const w = world();
    const path = join(w.sb.path, 'cli-answer.md');
    writeFileSync(path, 'First line.\nSecond line.\n');
    const run = cli(w, ['reply', 'What changed?', '--answer-file', path]);
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    const id = /^reply (\S+) · /.exec(run.out)?.[1] ?? '';
    expect(show(w, id).description).toBe('First line.\nSecond line.');
  });
});

describe('F13: thread request --bead refuses a record', () => {
  test('adopting an fyi record is refused (exit 2) and its labels are unchanged', async () => {
    const w = world();
    const fyi = await filedRecord(w, 'fyi', 'The export is faster.');
    const before = show(w, fyi).labels.sort();
    const outcome = await fileRequest({
      bead: fyi,
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      sessionId: null,
      title: null,
    });
    expect(outcome.kind).toBe('usage');
    const printed = describeRequestOutcome(outcome);
    expect(printed.exitCode).toBe(2);
    expect(printed.lines[0]).toContain(
      `${fyi} is a light record (label fyi) for Justin's triage inbox, not work`,
    );
    expect(show(w, fyi).labels.sort()).toEqual(before);
    expect(show(w, fyi).status).toBe('open');
  });
});

// ---------------------------------------------------------------------------
// R1's no-change test.

/** The tree without its `records` list: every part a record must not change. */
function withoutRecords(tree: SessionTree): Omit<SessionTree, 'records'> {
  const {problems, questions, requests, session, sessionMissing} = tree;
  return {problems, questions, requests, session, sessionMissing};
}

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
    // home-base-qx61b.2.2: the tree's `records` list is the one part that
    // changes (the inbox JSON's record list reads it); everything else,
    // requests and questions first, is the same.
    expect(before.tree.records).toEqual([]);
    expect(before.model.records).toEqual([]);
    if (fyi.kind === 'filed' && reply.kind === 'filed') {
      expect(after.tree.records.map((issue) => issue.id).sort()).toEqual(
        [fyi.id, reply.id].sort(),
      );
      expect(after.model.records.map((issue) => issue.id).sort()).toEqual(
        [fyi.id, reply.id].sort(),
      );
    }
    expect(withoutRecords(after.tree)).toEqual(withoutRecords(before.tree));
    expect(after.carry).toEqual(before.carry);
    expect(withoutRecords(after.model)).toEqual(withoutRecords(before.model));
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
    records: [],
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

/** Add labels to a bead with plain br. */
function addLabels(w: World, id: string, labels: string[]): void {
  const added = runBr(w.repo, [
    'update',
    id,
    ...labels.flatMap((label) => ['--add-label', label]),
  ]);
  if (!added.ok) throw new Error(`br update ${id}: ${added.reason ?? '?'}`);
}

describe('F4: the gaps the review named in R2', () => {
  for (const mode of ['done', 'archive'] as const) {
    test(`${mode}: a record that carries this session’s sid: and another session’s loses only this session’s label, stays open, and thread unmark gives it back`, async () => {
      const w = world();
      const shared = await filedRecord(w, 'fyi', 'Both sessions saw this.');
      addLabels(w, shared, [`sid:${OTHER_SESSION}`]);
      const outcome = await closeSession(mode, {
        cwd: w.repo,
        env: w.env,
        reason: 'wrapped up',
        selector: null,
        sessionId: null,
      });
      expect(outcome.kind).toBe('closed');
      if (outcome.kind !== 'closed') return;
      expect(outcome.failures).toEqual([]);
      expect(outcome.closed.map((bead) => bead.id)).not.toContain(shared);
      expect(outcome.leftWithOthers.map((bead) => bead.id)).toEqual([shared]);
      const after = show(w, shared);
      expect(after.status).toBe('open');
      expect(after.labels.sort()).toEqual(
        [FYI_LABEL, `sid:${OTHER_SESSION}`].sort(),
      );
      expect(after.labels).not.toContain('archived');

      const undone = await unmarkSession({
        cwd: w.repo,
        env: w.env,
        mark: outcome.undoId,
        session: null,
      });
      expect(undone.kind).toBe('unmarked');
      expect(show(w, shared).labels.sort()).toEqual(
        [FYI_LABEL, `sid:${OTHER_SESSION}`, `sid:${SESSION}`].sort(),
      );
    });
  }

  test('archive: a record whose label is written and whose close then fails is reported as NOT closed (exit 1), never as closed', async () => {
    const w = world();
    const fyi = await filedRecord(w, 'fyi', 'The export is faster.');
    const reply = await filedRecord(w, 'reply', 'Is it faster?');
    const failingClose: typeof brClose = (target, id, reason, options) =>
      id === fyi
        ? {
            command: `br close ${id}`,
            detail: [],
            kind: 'failed',
            reason: 'the close failed (test)',
          }
        : brClose(target, id, reason, options);
    const outcome = await closeSession('archive', {
      closeBead: failingClose,
      cwd: w.repo,
      env: w.env,
      reason: 'parked',
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('closed');
    if (outcome.kind !== 'closed') return;
    expect(outcome.closed.map((bead) => bead.id)).toEqual([reply]);
    expect(outcome.failures).toHaveLength(1);
    expect(outcome.failures[0]).toContain(
      `${fyi} (The export is faster.) was NOT closed, though it now carries the label "archived"`,
    );
    expect(outcome.failures[0]).toContain('the close failed (test)');
    const printed = describeCloseOutcome('thread archive', outcome);
    expect(printed.exitCode).toBe(1);
    expect(printed.lines).toContain('⚠️ Not closed:');
    // What the report says is what is there: open, carrying the label.
    expect(show(w, fyi).status).toBe('open');
    expect(show(w, fyi).labels).toContain('archived');
    expect(show(w, reply).status).toBe('closed');
  });
});

// ---------------------------------------------------------------------------
// F2: thread done and thread archive close the records of every session
// before the marked one in its handoff chain.

const FIRST_SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';
const PREVIOUS_SESSION = '5e551011-bbbb-4ccc-8ddd-0123456789ab';
const NEXT_SESSION = '5e551011-cccc-4ddd-8eee-0123456789ab';

/** Another session's bead in the same DB and index. */
function sessionBeadFor(w: World, sessionId: string): string {
  const filed = ensureSessionBead({
    cwd: w.repo,
    env: {...w.env, CLAUDE_CODE_SESSION_ID: sessionId},
    firstPrompt: {at: '2030-01-01T09:00:00.000Z', text: 'Carry on'},
    now: new Date('2030-01-01T09:00:01.000Z'),
    sessionId,
  });
  if (filed.kind !== 'created') {
    throw new Error(`session bead not filed: ${filed.detail}`);
  }
  return filed.beadId;
}

/** `newer` continues `older`: the two labels a handoff writes. */
function link(w: World, older: string, newer: string): void {
  addLabels(w, newer, [`continues:${older}`]);
  addLabels(w, older, [`continued-by:${newer}`]);
}

/** A record of another session, filed by the command as that session. */
async function recordAs(
  w: World,
  sessionId: string,
  kind: RecordKind,
  text: string,
): Promise<string> {
  const outcome = await fileRecord({
    answer: kind === 'reply' ? 'An answer.' : null,
    context: [],
    cwd: w.repo,
    env: {...w.env, CLAUDE_CODE_SESSION_ID: sessionId},
    kind,
    sessionId: null,
    text,
    to: null,
  });
  if (outcome.kind !== 'filed') throw new Error(`record: ${outcome.kind}`);
  return outcome.id;
}

interface Chain {
  first: {bead: string; fyi: string};
  next: {bead: string; fyi: string};
  previous: {
    bead: string;
    closedFyi: string;
    fyi: string;
    reply: string;
    sharedOutside: string;
  };
  sharedWithPrevious: string;
  w: World;
}

/** first → previous → this session (SESSION) → next, each with records. */
async function chainWorld(): Promise<Chain> {
  const w = world();
  const first = sessionBeadFor(w, FIRST_SESSION);
  const previous = sessionBeadFor(w, PREVIOUS_SESSION);
  const next = sessionBeadFor(w, NEXT_SESSION);
  link(w, first, previous);
  link(w, previous, w.sessionBead);
  link(w, w.sessionBead, next);
  const chain: Chain = {
    first: {
      bead: first,
      fyi: await recordAs(w, FIRST_SESSION, 'fyi', 'First session note.'),
    },
    next: {
      bead: next,
      fyi: await recordAs(w, NEXT_SESSION, 'fyi', 'Next session note.'),
    },
    previous: {
      bead: previous,
      closedFyi: await recordAs(w, PREVIOUS_SESSION, 'fyi', 'Already read.'),
      fyi: await recordAs(w, PREVIOUS_SESSION, 'fyi', 'Previous note.'),
      reply: await recordAs(w, PREVIOUS_SESSION, 'reply', 'Previous answer?'),
      sharedOutside: await recordAs(
        w,
        PREVIOUS_SESSION,
        'fyi',
        'Also held by a session outside the chain.',
      ),
    },
    sharedWithPrevious: await filedRecord(w, 'fyi', 'Held by this one too.'),
    w,
  };
  const closedOut = runBr(w.repo, [
    'close',
    chain.previous.closedFyi,
    '--reason=archived: read it',
  ]);
  if (!closedOut.ok) throw new Error('close failed');
  addLabels(w, chain.previous.sharedOutside, [`sid:${OTHER_SESSION}`]);
  addLabels(w, chain.sharedWithPrevious, [`sid:${PREVIOUS_SESSION}`]);
  return chain;
}

describe('F2: the records of the earlier sessions in the chain', () => {
  test('done closes the open records of every session before this one, and its own; leaves a successor’s, a closed one and one held outside the chain; thread unmark reopens them', async () => {
    const chain = await chainWorld();
    const {w} = chain;
    const own = await filedRecord(w, 'reply', 'Is it done?');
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
    expect(outcome.chainProblems).toEqual([]);
    const closedNow = [
      own,
      chain.sharedWithPrevious,
      chain.previous.fyi,
      chain.previous.reply,
      chain.first.fyi,
    ];
    expect(outcome.closed.map((bead) => bead.id).sort()).toEqual(
      [...closedNow].sort(),
    );
    for (const id of closedNow) {
      expect(show(w, id).status).toBe('closed');
      expect(show(w, id).closeReason).toBe('done: Justin — wrapped up');
    }
    expect(show(w, chain.next.fyi).status).toBe('open');
    expect(show(w, chain.previous.closedFyi).closeReason).toBe(
      'archived: read it',
    );
    expect(show(w, chain.previous.sharedOutside).status).toBe('open');
    expect(show(w, chain.previous.sharedOutside).labels.sort()).toEqual(
      [FYI_LABEL, `sid:${OTHER_SESSION}`, `sid:${PREVIOUS_SESSION}`].sort(),
    );
    expect(outcome.chainLeft.map((bead) => bead.id)).toEqual([
      chain.previous.sharedOutside,
    ]);
    // The earlier sessions' own beads are not this mark's to close.
    expect(show(w, chain.previous.bead).status).toBe('in_progress');
    expect(show(w, chain.first.bead).status).toBe('in_progress');
    const printed = describeCloseOutcome('thread done', outcome);
    expect(printed.exitCode).toBe(0);
    expect(printed.lines.join('\n')).toContain(
      'Records of earlier sessions in this chain left open (a session outside the chain also holds them, so nothing was changed on them): 1',
    );

    const undone = await unmarkSession({
      cwd: w.repo,
      env: w.env,
      mark: outcome.undoId,
      session: null,
    });
    expect(undone.kind).toBe('unmarked');
    if (undone.kind !== 'unmarked') return;
    expect(undone.failures).toEqual([]);
    for (const id of closedNow) expect(show(w, id).status).toBe('open');
  });

  test('archive labels the earlier sessions’ records archived; thread unmark reopens them and removes the label, and says so', async () => {
    const chain = await chainWorld();
    const {w} = chain;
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
    const earlier = [
      chain.previous.fyi,
      chain.previous.reply,
      chain.first.fyi,
      chain.sharedWithPrevious,
    ];
    for (const id of earlier) {
      expect(show(w, id).status).toBe('closed');
      expect(show(w, id).closeReason).toBe('archived: parked');
      expect(show(w, id).labels).toContain('archived');
    }
    expect(show(w, chain.next.fyi).labels).not.toContain('archived');
    expect(show(w, chain.previous.sharedOutside).labels).not.toContain(
      'archived',
    );

    const undone = await unmarkSession({
      cwd: w.repo,
      env: w.env,
      mark: outcome.undoId,
      session: null,
    });
    expect(undone.kind).toBe('unmarked');
    if (undone.kind !== 'unmarked') return;
    expect(undone.failures).toEqual([]);
    for (const id of earlier) {
      expect(show(w, id).status).toBe('open');
      expect(show(w, id).labels).not.toContain('archived');
    }
    // F12: undoing an archive REMOVES the label, and the line says so.
    const lines = describeUnmarkOutcome(undone).lines.join('\n');
    expect(lines).toContain('Label changes undone (archived removed): ');
    expect(lines).not.toContain('Labels put back');
  });

  test('a chain that cannot be read whole: this session’s records are still closed, and one line names what could not be read (exit 1)', async () => {
    const w = world();
    const own = await filedRecord(w, 'fyi', 'The export is faster.');
    addLabels(w, w.sessionBead, ['continues:t-gone']);
    const outcome = await closeSession('done', {
      cwd: w.repo,
      env: w.env,
      reason: null,
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('closed');
    if (outcome.kind !== 'closed') return;
    expect(outcome.closed.map((bead) => bead.id)).toEqual([own]);
    expect(show(w, own).status).toBe('closed');
    expect(outcome.chainProblems).toHaveLength(1);
    expect(outcome.chainProblems[0]).toContain(
      `${w.sessionBead} names continues:t-gone, but t-gone could not be read`,
    );
    const printed = describeCloseOutcome('thread done', outcome);
    expect(printed.exitCode).toBe(1);
    const warned = printed.lines.filter((line) =>
      line.startsWith(
        '⚠️ The records of the earlier sessions in this chain could not all be found, so some may still be open: ',
      ),
    );
    expect(warned).toHaveLength(1);
  });
});
