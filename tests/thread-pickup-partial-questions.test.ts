/**
 * home-base-5erbf: right after a handoff, `thread status` listed 4 of the 10
 * questions the pickup carried over, with nothing saying others were missing.
 *
 * Measured 2026-11-30 on session home-base-a9dip: the capture child labelled the
 * 10 questions one br write at a time, from 11:29:10.2Z to 11:29:13.5Z, and
 * `picked-up` at 11:29:14.7Z. The session's first `thread status` ran from
 * 11:29:10.8Z to 11:29:17.5Z. It read the export after the 4th write, then read
 * `picked-up` from the database, and printed "done" over the 4.
 *
 * Real br in $TMPDIR workspaces. The export a reader saw mid-pickup is made
 * from the real export after a real pickup, by taking out the labels written
 * after the read.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {runBr} from '../src/beads/br';
import {captureLockPath, messageLogPath} from '../src/thread/archive';
import {fileAsk} from '../src/thread/ask';
import {isUnfinishedHeadOf} from '../src/thread/chain-fold';
import {runAutoPickup} from '../src/thread/handoff-auto-pickup-run';
import {serializeMessageLine} from '../src/thread/message-log';
import {QUESTION_LIST_INCOMPLETE} from '../src/thread/part-one';
import {kickoffText} from '../src/thread/respawn';
import {ensureSessionBead} from '../src/thread/session-bead';
import {
  type InboxJson,
  inboxJson,
  PICKUP_WINDOW_MS,
  readInbox,
  renderInbox,
} from '../src/thread/session-inbox';
import {loadSession} from '../src/thread/session-model';
import {readModelBeadFromDb} from '../src/thread/session-pickup';
import {
  loadSessionReport,
  renderThreadStatus,
} from '../src/thread/session-report';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const OLD = '5e0b0000-1111-4222-8333-000000000002';
const NEW = '5e0b0000-1111-4222-8333-000000000003';
const NOW = new Date('2030-01-01T12:00:00.000Z');
const INCOMPLETE = '⚠️ This list may be incomplete:';
const DONE_LINE = 'Handoff pickup: done.';
const HEADING = 'Questions for you';
const QUESTIONS = [
  'Which table do I index first?',
  'Should the old column stay for a week?',
  'Do I run the backfill tonight?',
] as const;
/** Five minutes before NOW: a successor whose pickup may still be running. */
const FRESH_START = '2030-01-01T11:55:00.000Z';
/** A live process that is not this one: the lock holder of a running pickup. */
const RUNNING_PID = process.ppid;

setDefaultTimeout(90_000);

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  beads: Record<string, string>;
  env: Record<string, string | undefined>;
  questionIds: string[];
  repo: string;
}

async function world(): Promise<World> {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {
          enabled: true,
          handoff: {autoPickup: true},
          nameWorkspaces: false,
          sessionBeads: true,
        },
      },
    }),
  );
  const env: World['env'] = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_REPO_DIR: join(sb.path, 'no-threads-repo'),
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'partial-questions-repo', {'README.md': '# p\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const beads: Record<string, string> = {};
  for (const session of [OLD, NEW]) {
    const filed = ensureSessionBead({
      cwd: repo,
      env: {...env, CLAUDE_CODE_SESSION_ID: session},
      firstPrompt: {at: '2030-01-01T09:00:00.000Z', text: 'migrate the db'},
      now: new Date('2030-01-01T09:00:00.000Z'),
      sessionId: session,
    });
    if (filed.kind !== 'created') throw new Error(filed.detail);
    beads[session] = filed.beadId;
    const log = messageLogPath(session, env);
    mkdirSync(dirname(log), {recursive: true});
    writeFileSync(
      log,
      serializeMessageLine({
        at: '2030-01-01T09:00:00.000Z',
        cwd: repo,
        event: 'UserPromptSubmit',
        role: 'user',
        text: 'migrate the db',
      }),
    );
  }
  const questionIds: string[] = [];
  for (const question of QUESTIONS) {
    const asked = await fileAsk({
      approve: false,
      context: [],
      cwd: repo,
      default: 'I go with the first option.',
      do: false,
      env,
      header: null,
      options: [],
      priority: '3',
      question,
      recommend: null,
      sessionId: OLD,
      to: null,
    });
    if (asked.kind !== 'filed') throw new Error(JSON.stringify(asked));
    questionIds.push(asked.id);
  }
  return {beads, env, questionIds, repo};
}

function bead(w: World, session: string): string {
  const id = w.beads[session];
  if (id == null) throw new Error(`no bead for ${session}`);
  return id;
}

/** The successor's own environment, marked as `thread handoff` marks it. */
function ownEnv(w: World): World['env'] {
  return {
    ...w.env,
    CLAUDE_CODE_SESSION_ID: NEW,
    JUSTIN_SDK_CONTINUES: bead(w, OLD),
  };
}

function exportPath(w: World): string {
  return join(w.repo, '.beads', 'issues.jsonl');
}

/** The capture child's pickup, run for real: every question carried. */
async function pickUp(w: World): Promise<void> {
  const outcome = await runAutoPickup({
    cwd: w.repo,
    env: ownEnv(w),
    now: NOW,
    sessionId: NEW,
  });
  if (outcome?.kind !== 'picked-up' || outcome.carriedQuestions !== 3) {
    throw new Error(`pickup: ${JSON.stringify(outcome)}`);
  }
}

/**
 * The export as a reader saw it after the first question was carried: the
 * other two lack this session's sid, and the session bead lacks `picked-up`.
 * The database keeps all of it.
 */
function midPickupExport(w: World, full: string): string {
  const late = new Set(w.questionIds.slice(1));
  const sid = `sid:${NEW}`;
  return full
    .split('\n')
    .map((line) => {
      if (line.trim() === '') return line;
      const record = JSON.parse(line) as {id: string; labels?: string[]};
      const labels = record.labels ?? [];
      if (late.has(record.id)) {
        record.labels = labels.filter((label) => label !== sid);
      } else if (record.id === bead(w, NEW)) {
        record.labels = labels.filter((label) => label !== 'picked-up');
      } else {
        return line;
      }
      return JSON.stringify(record);
    })
    .join('\n');
}

async function status(
  w: World,
  read: typeof loadSession = loadSession,
): Promise<string> {
  const load = await loadSessionReport({
    asIfYielded: true,
    cwd: w.repo,
    env: ownEnv(w),
    loadSession: read,
    now: NOW,
    selector: null,
    sessionId: NEW,
  });
  if (load.kind !== 'loaded') throw new Error(JSON.stringify(load));
  return renderThreadStatus(load, {
    now: NOW,
    style: {color: false, width: null},
    timeZone: 'UTC',
  });
}

/** Questions for you, from its heading to the ♒ line that ends Part 1. */
function questionsSection(text: string): string {
  const start = text.indexOf(HEADING);
  if (start === -1) return '';
  const end = text.indexOf('♒', start);
  return text.slice(start, end === -1 ? undefined : end);
}

describe('thread status right after a handoff pickup (home-base-5erbf)', () => {
  test('the export behind the database: Questions for you says the list may be incomplete, and why', async () => {
    const w = await world();
    await pickUp(w);
    writeFileSync(
      exportPath(w),
      midPickupExport(w, readFileSync(exportPath(w), 'utf8')),
    );

    const text = await status(w);
    const section = questionsSection(text);

    expect(text).toContain(DONE_LINE);
    expect(section).toContain(QUESTIONS[0]);
    expect(section).not.toContain(QUESTIONS[1]);
    expect(section).toContain(INCOMPLETE);
    expect(section).toContain(
      'the handoff pickup is done in the beads database, but the bead export this list is read from does not show it yet',
    );
  });

  test('the export catches up while the report is read: the second read lists every carried question', async () => {
    const w = await world();
    await pickUp(w);
    const full = readFileSync(exportPath(w), 'utf8');
    let reads = 0;
    const racing: typeof loadSession = async (input) => {
      reads += 1;
      if (reads > 1) return await loadSession(input);
      // The first read sees the export mid-pickup; the pickup's later writes
      // land before the database is asked about `picked-up`.
      writeFileSync(exportPath(w), midPickupExport(w, full));
      const first = await loadSession(input);
      writeFileSync(exportPath(w), full);
      return first;
    };

    const text = await status(w, racing);
    const section = questionsSection(text);

    for (const question of QUESTIONS) expect(section).toContain(question);
    expect(text).not.toContain(INCOMPLETE);
    expect(text).not.toContain(DONE_LINE);
    expect(reads).toBe(2);
  });

  test('a pickup still running: Questions for you prints the note even before any question is carried', async () => {
    const w = await world();
    const lock = captureLockPath(NEW, w.env);
    mkdirSync(dirname(lock), {recursive: true});
    writeFileSync(lock, String(RUNNING_PID));

    const section = questionsSection(await status(w));

    expect(section).toContain(INCOMPLETE);
    expect(section).toContain(
      `the handoff pickup is still running (process ${RUNNING_PID})`,
    );
    for (const question of QUESTIONS) expect(section).not.toContain(question);
  });

  test('control: a pickup the export shows is whole, so no note and every question', async () => {
    const w = await world();
    await pickUp(w);

    const text = await status(w);
    const section = questionsSection(text);

    for (const question of QUESTIONS) expect(section).toContain(question);
    expect(text).not.toContain(INCOMPLETE);
    expect(text).not.toContain(DONE_LINE);
  });
});

/** The one line of Part 1 that carries `label`, as printed. */
function partLine(text: string, label: string): string {
  const lines = text
    .split('\n')
    .filter((line) => line.replaceAll('*', '').trimStart().startsWith(label));
  if (lines.length !== 1) {
    throw new Error(`${lines.length} lines start with ${label}:\n${text}`);
  }
  return lines[0] ?? '';
}

describe('the Status and You need to lines during a handoff pickup (home-base-pcy3m)', () => {
  test('the export behind the database: neither line gives its count as whole', async () => {
    const w = await world();
    await pickUp(w);
    writeFileSync(
      exportPath(w),
      midPickupExport(w, readFileSync(exportPath(w), 'utf8')),
    );

    const text = await status(w);

    expect(partLine(text, 'Status:')).toContain(
      `(1 optional question; ${QUESTION_LIST_INCOMPLETE})`,
    );
    expect(partLine(text, 'You need to:')).toContain(
      `(${QUESTION_LIST_INCOMPLETE})`,
    );
    // F2: the Optional line counts the same short list.
    expect(partLine(text, 'Optional:')).toContain(
      `(${QUESTION_LIST_INCOMPLETE})`,
    );
  });

  test('a pickup still running with nothing carried yet: the lines say so instead of a count of none', async () => {
    const w = await world();
    const lock = captureLockPath(NEW, w.env);
    mkdirSync(dirname(lock), {recursive: true});
    writeFileSync(lock, String(RUNNING_PID));

    const text = await status(w);

    expect(partLine(text, 'Status:')).toContain(
      `(${QUESTION_LIST_INCOMPLETE})`,
    );
    expect(partLine(text, 'You need to:')).toContain(
      `(${QUESTION_LIST_INCOMPLETE})`,
    );
  });

  test('control: a pickup the export shows leaves both lines as they were', async () => {
    const w = await world();
    await pickUp(w);

    const text = await status(w);
    const statusLine = partLine(text, 'Status:');
    const needLine = partLine(text, 'You need to:');

    expect(statusLine).toMatch(/\(3 optional questions\)$/u);
    expect(statusLine).not.toContain(QUESTION_LIST_INCOMPLETE);
    expect(needLine).not.toContain(QUESTION_LIST_INCOMPLETE);
    // The action's own words, then its command, and nothing after it.
    expect(needLine).toMatch(/`bun run justin-sdk thread show [^`]+`$/u);
    expect(partLine(text, 'Optional:')).not.toContain(QUESTION_LIST_INCOMPLETE);
  });
});

/**
 * The successor's first user line as `thread handoff` types it: the inbox
 * runs in another session's environment, so it sees a successor by this line.
 */
function startAsSuccessor(w: World, at: string = FRESH_START): void {
  writeFileSync(
    messageLogPath(NEW, w.env),
    serializeMessageLine({
      at,
      cwd: w.repo,
      event: 'UserPromptSubmit',
      role: 'user',
      text: kickoffText('the handoff block', bead(w, OLD), null, {
        autoPickup: true,
      }),
    }),
  );
}

interface InboxRun {
  /** The JSON as `thread inbox --json --all` prints it, parsed back. */
  json: InboxJson;
  /** Each session whose bead labels were read from the database, per read. */
  labelReads: string[];
  /** The printed inbox, every session shown. */
  text: string;
}

/** The inbox over the two sessions, read by the real reader. */
async function inbox(w: World): Promise<InboxRun> {
  const labelReads: string[] = [];
  const read = await readInbox({
    beforeRestart: null,
    chainNamer: null,
    cwd: w.repo,
    days: 3650,
    env: w.env,
    now: NOW,
    readPickupLabels: (model, env) => {
      labelReads.push(model.sessionId);
      return readModelBeadFromDb(model, env);
    },
    repo: null,
    sessionIds: new Set([OLD, NEW]),
  });
  if (read.kind !== 'read') throw new Error(read.reason);
  return {
    json: JSON.parse(JSON.stringify(inboxJson(read.read))) as InboxJson,
    labelReads,
    text: renderInbox(read.read, {
      all: true,
      days: 3650,
      now: NOW,
      order: 'status',
      style: {color: false, width: null},
      timeZone: 'UTC',
    }),
  };
}

/**
 * One card's lines in the printed inbox (no color, so markdown): the block,
 * between empty lines, that holds the session's own Resume line.
 */
function printedCard(text: string, session: string): string {
  const resume = text.indexOf(`- **Resume:** \`claude --resume ${session}\``);
  if (resume === -1) throw new Error(`no printed card for ${session}`);
  const start = text.lastIndexOf('\n\n', resume);
  const end = text.indexOf('\n\n', resume);
  return text.slice(start === -1 ? 0 : start, end === -1 ? undefined : end);
}

function row(json: InboxJson, session: string): InboxJson['sessions'][number] {
  const found = json.sessions.find((entry) => entry.sessionId === session);
  if (found == null) throw new Error(`no inbox row for ${session}`);
  return found;
}

function rowQuestionIds(json: InboxJson, session: string): string[] {
  return (row(json, session).model?.beads.questions ?? []).map((q) => q.id);
}

/** Whether a reader that lists questions of chain heads only lists this row's. */
function isHead(json: InboxJson, session: string): boolean {
  const entry = row(json, session);
  return isUnfinishedHeadOf({
    labels: entry.model?.beads.session?.labels ?? null,
    section: entry.section,
  });
}

describe('thread inbox during a handoff pickup (home-base-j2k6m)', () => {
  test('check: a question not yet carried is on the old card only, and the old card is no chain head', async () => {
    const w = await world();
    await pickUp(w);
    writeFileSync(
      exportPath(w),
      midPickupExport(w, readFileSync(exportPath(w), 'utf8')),
    );

    const {json} = await inbox(w);
    const [first, ...late] = w.questionIds;

    // The old session's card still holds every question (a carried one keeps
    // its old sid: label) ...
    expect(rowQuestionIds(json, OLD).sort()).toEqual([...w.questionIds].sort());
    // ... the new one only the question carried so far ...
    expect(rowQuestionIds(json, NEW)).toEqual([first ?? '']);
    // ... and the link, written before any question is carried, has made the
    // old session no chain head, so `rankedQuestions` (the dashboard and
    // `triage items`) and `thread inbox --unfinished` read only the new one.
    expect(isHead(json, OLD)).toBe(false);
    expect(isHead(json, NEW)).toBe(true);
    for (const id of late) {
      expect(rowQuestionIds(json, NEW)).not.toContain(id);
    }
  });

  test('the export behind the database: the successor card says its question list may be incomplete, in the text and the JSON', async () => {
    const w = await world();
    startAsSuccessor(w);
    await pickUp(w);
    writeFileSync(
      exportPath(w),
      midPickupExport(w, readFileSync(exportPath(w), 'utf8')),
    );

    const run = await inbox(w);
    const words = row(run.json, NEW).card.questionsIncomplete ?? '';

    expect(words).toContain(INCOMPLETE);
    expect(words).toContain(
      'the handoff pickup is done in the beads database, but the bead export this list is read from does not show it yet',
    );
    expect(words).toContain('Run thread inbox again');
    expect(printedCard(run.text, NEW)).toContain(
      `- **Questions:** **${INCOMPLETE}`,
    );
    expect(row(run.json, OLD).card.questionsIncomplete).toBeNull();
    // The old card still counts all three, the new one the one carried.
    expect(printedCard(run.text, OLD)).toContain('3 optional questions');
    expect(printedCard(run.text, NEW)).toContain('1 optional question;');
    expect(printedCard(run.text, OLD)).not.toContain(INCOMPLETE);
    // br is asked about the marked successor only, never the old session.
    expect(run.labelReads).toEqual([NEW]);
  });

  test('a pickup still running: the successor card says so before any question is carried', async () => {
    const w = await world();
    startAsSuccessor(w);
    const lock = captureLockPath(NEW, w.env);
    mkdirSync(dirname(lock), {recursive: true});
    writeFileSync(lock, String(RUNNING_PID));

    const run = await inbox(w);

    expect(row(run.json, NEW).card.questionsIncomplete ?? '').toContain(
      `the handoff pickup is still running (process ${RUNNING_PID})`,
    );
    expect(printedCard(run.text, NEW)).toContain(INCOMPLETE);
    expect(rowQuestionIds(run.json, NEW)).toEqual([]);
  });

  test('F1: a successor older than the pickup window, its pickup not done, gets no mark and nothing is read', async () => {
    const w = await world();
    // Started three hours before NOW, never picked up: the state is "not
    // done", which the live inbox showed on cards 23 to 27 days old.
    startAsSuccessor(w, '2030-01-01T09:00:00.000Z');
    expect(NOW.getTime() - Date.parse('2030-01-01T09:00:00.000Z')).toBe(
      3 * PICKUP_WINDOW_MS,
    );

    const run = await inbox(w);

    expect(row(run.json, NEW).card.questionsIncomplete).toBeNull();
    expect(run.text).not.toContain(INCOMPLETE);
    expect(run.labelReads).toEqual([]);
  });

  test('control: a pickup the export shows is settled, so no card says anything and br is not asked', async () => {
    const w = await world();
    startAsSuccessor(w);
    await pickUp(w);

    const run = await inbox(w);

    expect(row(run.json, NEW).card.questionsIncomplete).toBeNull();
    expect(row(run.json, OLD).card.questionsIncomplete).toBeNull();
    expect(run.text).not.toContain(INCOMPLETE);
    expect(rowQuestionIds(run.json, NEW).sort()).toEqual(
      [...w.questionIds].sort(),
    );
    expect(run.labelReads).toEqual([]);
  });
});
