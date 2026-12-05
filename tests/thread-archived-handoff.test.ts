/**
 * home-base-qzftf.10: a question archived and later unarchived stays visible
 * to Justin and to a session after its chain hands off.
 *
 * Real br in $TMPDIR workspaces (`needBr()` throws when br is missing); no
 * test writes a real bead. Every question carries the test-data marker.
 *
 * - H1: handoff pickup carries a question closed as archived to the
 *   successor (its `sid:` label), still closed, so the inbox's chain head
 *   holds it as triage's Archived mailbox reads it (closed + `archived`).
 * - H2: `thread item unarchive` of a question an older SDK left behind adds
 *   the chain head's `sid:` label, so the reopened question is in the
 *   head's Questions for you and the inbox; a head it cannot find is said.
 * - The design's first step: with triage's beadMarks off, an app archive is
 *   only a marks-file mark and the bead stays open, so the pickup carries it
 *   as an open question, and its label write moves `updatedAt`.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {brShow, brUpdate, runBr} from '../src/beads/br';
import {messageLogPath} from '../src/thread/archive';
import {fileAsk} from '../src/thread/ask';
import {ARCHIVED_LABEL} from '../src/thread/ask-format';
import {isUnfinishedHeadOf} from '../src/thread/chain-fold';
import {itemArchive} from '../src/thread/item-archive';
import {serializeMessageLine} from '../src/thread/message-log';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead} from '../src/thread/session-bead';
import {inboxJson, readInbox} from '../src/thread/session-inbox';
import {
  loadSessionReport,
  renderThreadStatus,
} from '../src/thread/session-report';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const MARKER = '[TEST_DATA_DELETABLE 938ab0f9-4f21-4e30-b1aa-e086e29d95e9 ]';
const A = 'a7c00000-1111-4222-8333-00000000000a';
const B = 'b7c00000-1111-4222-8333-00000000000b';
const C = 'c7c00000-1111-4222-8333-00000000000c';
const NOW = new Date('2030-01-01T12:00:00.000Z');
const HEADING = 'Questions for you';

setDefaultTimeout(120_000);

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  beads: Record<string, string>;
  env: Record<string, string | undefined>;
  repo: string;
}

function world(sessions: readonly string[]): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {enabled: true, nameWorkspaces: false, sessionBeads: true},
      },
    }),
  );
  const env: World['env'] = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_REPO_DIR: join(sb.path, 'no-threads-repo'),
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'archived-repo', {'README.md': '# a\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const beads: Record<string, string> = {};
  for (const session of sessions) {
    // Unmarked on purpose: the inbox hides a session whose first message
    // carries the test-data marker (F5, `isTestSession` in session-inbox.ts),
    // so a marked first prompt would hide the very rows `onHeads` reads.
    // This message log and session bead live only in the temp sandbox; every
    // question and request below carries the marker.
    const text = 'plan the move';
    const filed = ensureSessionBead({
      cwd: repo,
      env: {...env, CLAUDE_CODE_SESSION_ID: session},
      firstPrompt: {at: '2030-01-01T09:00:00.000Z', text},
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
        text,
      }),
    );
  }
  return {beads, env, repo};
}

function bead(w: World, session: string): string {
  const id = w.beads[session];
  if (id == null) throw new Error(`no bead for ${session}`);
  return id;
}

/**
 * An open request of `session`: the work every pickup adopts, so the newest
 * session is an unfinished chain head (a session with no open work is done,
 * and no reader of chain heads lists its questions).
 */
async function openWork(w: World, session: string): Promise<void> {
  const filed = await fileRequest({
    bead: null,
    cwd: w.repo,
    doneWhen: null,
    env: w.env,
    here: false,
    now: NOW,
    sessionId: session,
    title: `Move the archive ${MARKER}`,
  });
  if (filed.kind !== 'filed') throw new Error(JSON.stringify(filed));
}

async function ask(w: World, session: string, title: string): Promise<string> {
  const filed = await fileAsk({
    approve: false,
    context: [`Context ${MARKER}`],
    cwd: w.repo,
    default: 'I go on.',
    do: false,
    env: w.env,
    header: null,
    options: [],
    priority: '2',
    question: `${title} ${MARKER}`,
    recommend: null,
    sessionId: session,
    to: null,
  });
  if (filed.kind !== 'filed') throw new Error(JSON.stringify(filed));
  return filed.id;
}

function item(
  w: World,
  id: string,
  op: 'archive' | 'unarchive',
  dryRun = false,
) {
  return itemArchive({
    by: 'Justin',
    confirmBlocking: false,
    dryRun,
    env: w.env,
    id,
    op,
  });
}

/** `thread request --continues <from>` run as session `to`: the real pickup. */
async function pickUp(w: World, from: string, to: string) {
  const outcome = await fileRequest({
    bead: null,
    continues: bead(w, from),
    cwd: w.repo,
    doneWhen: null,
    env: w.env,
    here: false,
    now: NOW,
    sessionId: to,
    title: null,
  });
  if (outcome.kind !== 'handoffPickup')
    throw new Error(JSON.stringify(outcome));
  return outcome.pickup;
}

function shown(w: World, id: string) {
  const read = brShow({cwd: w.repo}, id);
  if (read.kind !== 'ok') throw new Error(`br show ${id}: ${read.kind}`);
  return read.issue;
}

/** The session's Questions for you, from its heading to the ♒ line. */
async function questionsFor(w: World, session: string): Promise<string> {
  const load = await loadSessionReport({
    asIfYielded: true,
    cwd: w.repo,
    env: {...w.env, CLAUDE_CODE_SESSION_ID: session},
    now: NOW,
    selector: null,
    sessionId: session,
  });
  if (load.kind !== 'loaded') throw new Error(JSON.stringify(load));
  const text = renderThreadStatus(load, {
    now: NOW,
    style: {color: false, width: null},
    timeZone: 'UTC',
  });
  const start = text.indexOf(HEADING);
  if (start === -1) return '';
  const end = text.indexOf('♒', start);
  return text.slice(start, end === -1 ? undefined : end);
}

/**
 * What a reader of chain heads only sees: the question on each unfinished
 * chain head's row of `thread inbox --json` (`inboxJson` over `readInbox`),
 * with its status and labels. The head rule is the dashboard's
 * `isUnfinishedHead` exactly (`isUnfinishedHeadOf` over the row's labels and
 * its own section), which triage's `rankedQuestions` applies to open
 * questions and, through `withArchivedListed`, to closed `archived` ones (its
 * Archived mailbox). It refuses unless the inbox listed a row for every
 * session asked about, so an empty answer means "on no head", never "the
 * inbox listed nothing" (it hides a session whose first message carries the
 * test-data marker).
 */
async function onHeads(
  w: World,
  sessions: readonly string[],
  questionId: string,
): Promise<{labels: string[]; session: string; status: string}[]> {
  const read = await readInbox({
    beforeRestart: null,
    chainNamer: null,
    cwd: w.repo,
    days: 3650,
    env: w.env,
    now: NOW,
    repo: null,
    sessionIds: new Set(sessions),
  });
  if (read.kind !== 'read') throw new Error(read.reason);
  const json = JSON.parse(JSON.stringify(inboxJson(read.read))) as ReturnType<
    typeof inboxJson
  >;
  const listed = json.sessions.map((row) => row.sessionId).sort();
  if (JSON.stringify(listed) !== JSON.stringify([...sessions].sort())) {
    throw new Error(
      `the inbox listed ${JSON.stringify(listed)}, not every session of ${JSON.stringify(sessions)} (test sessions hidden: ${json.testSessions.length})`,
    );
  }
  return json.sessions
    .filter((row) =>
      isUnfinishedHeadOf({
        labels: row.model?.beads.session?.labels ?? null,
        section: row.section,
      }),
    )
    .flatMap((row) =>
      (row.model?.beads.questions ?? [])
        .filter((q) => q.id === questionId)
        .map((q) => ({
          labels: [...(q.labels ?? [])],
          session: row.sessionId,
          status: q.status,
        })),
    );
}

describe('the design’s first step: beadMarks off (home-base-qzftf.10)', () => {
  test('an app archive is only a marks-file mark: the bead stays open, the pickup carries it as an open question, and its label write moves updatedAt', async () => {
    const w = world([A, B]);
    const id = await ask(w, A, 'Keep the spare drive?');
    const before = shown(w, id).updatedAt;
    const pickup = await pickUp(w, A, B);
    expect(pickup).toMatchObject({
      carried: {questions: [{id}]},
      kind: 'picked-up',
    });
    expect(pickup.kind === 'picked-up' ? pickup.archived : 'x').toBeUndefined();
    const after = shown(w, id);
    expect(after.status).toBe('open');
    expect(after.labels).toContain(`sid:${B}`);
    // br bumps updated_at on a label add, so triage's file rule "an archived
    // item that changed comes back" (marks.ts foldMarks) ends such an
    // archive at the handoff. Recorded on the bead; not fixed here.
    expect(after.updatedAt).not.toBe(before);
  });
});

describe('H1: the pickup carries an archived question to the successor', () => {
  test('archived before the handoff: still closed and archived, labelled with the successor, on the chain head as Archived reads it; unarchived, it is in the head’s Questions for you and on the head', async () => {
    const w = world([A, B]);
    await openWork(w, A);
    const id = await ask(w, A, 'Sell the old bike?');
    expect(item(w, id, 'archive').json.written).toBe(true);

    const pickup = await pickUp(w, A, B);
    expect(pickup).toMatchObject({
      archived: {alreadyHeld: [], carried: [{id}]},
      carried: {questions: []},
      kind: 'picked-up',
    });
    const carried = shown(w, id);
    expect(carried.status).toBe('closed');
    for (const label of [ARCHIVED_LABEL, `sid:${A}`, `sid:${B}`]) {
      expect(carried.labels).toContain(label);
    }
    // Triage's Archived mailbox: closed with the archived label, on a head.
    const archivedRows = await onHeads(w, [A, B], id);
    expect(archivedRows.map((row) => row.session)).toEqual([B]);
    expect(archivedRows[0]?.status).toBe('closed');
    expect(archivedRows[0]?.labels).toContain(ARCHIVED_LABEL);
    expect(await questionsFor(w, B)).not.toContain('Sell the old bike?');

    const back = item(w, id, 'unarchive');
    expect(back.exitCode).toBe(0);
    expect(back.json).toMatchObject({reason: null, written: true});
    expect(back.lines.join('\n')).toContain(
      `Listed with:  ${bead(w, B)}, the newest session of its chain`,
    );
    expect(await questionsFor(w, B)).toContain('Sell the old bike?');
    const openRows = await onHeads(w, [A, B], id);
    expect(openRows.map((row) => [row.session, row.status])).toEqual([
      [B, 'open'],
    ]);
  });

  test('a second pickup writes nothing for it, and an answered question is not carried', async () => {
    const w = world([A, B]);
    const archived = await ask(w, A, 'Paint the fence?');
    const answered = await ask(w, A, 'Fix the gate?');
    item(w, archived, 'archive');
    const close = runBr(w.repo, ['close', answered, '--reason', 'answer: yes']);
    if (!close.ok) throw new Error('close failed');
    await pickUp(w, A, B);
    expect(shown(w, answered).labels).not.toContain(`sid:${B}`);
    const again = await pickUp(w, A, B);
    expect(again).toMatchObject({
      archived: {alreadyHeld: [{id: archived}], carried: []},
      kind: 'picked-up',
      wrote: false,
    });
  });
});

describe('H2: unarchive adds the chain head’s sid: label', () => {
  test('a question an older SDK left behind two handoffs back: unarchive labels it with the head, and it is in the head’s Questions for you and on the head', async () => {
    const w = world([A, B, C]);
    await openWork(w, A);
    const id = await ask(w, A, 'Ship the archive drive?');
    item(w, id, 'archive');
    await pickUp(w, A, B);
    await pickUp(w, B, C);
    // As an SDK before H1 left it: only the first session's label.
    const strip = brUpdate({cwd: w.repo}, id, {
      removeLabels: [`sid:${B}`, `sid:${C}`],
    });
    if (strip.kind === 'failed') throw new Error('strip failed');
    expect(await onHeads(w, [A, B, C], id)).toEqual([]);

    const dry = item(w, id, 'unarchive', true);
    expect(dry.json.labels).toContain(`sid:${C}`);
    expect(dry.lines.join('\n')).toContain(`Add label:    sid:${C}`);
    expect(shown(w, id).labels).not.toContain(`sid:${C}`);

    const back = item(w, id, 'unarchive');
    expect(back.exitCode).toBe(0);
    expect(back.json).toMatchObject({reason: null, written: true});
    expect(back.lines.join('\n')).toContain(
      `Added label:  sid:${C} (${bead(w, C)}, the newest session of its chain)`,
    );
    const reopened = shown(w, id);
    expect(reopened.status).toBe('open');
    expect(reopened.labels).toContain(`sid:${C}`);
    expect(reopened.labels).not.toContain(ARCHIVED_LABEL);
    expect(await questionsFor(w, C)).toContain('Ship the archive drive?');
    expect(
      (await onHeads(w, [A, B, C], id)).map((row) => [row.session, row.status]),
    ).toEqual([[C, 'open']]);
  });

  test('a head it cannot establish: it still reopens, exit 0, and says the question may not be listed', async () => {
    const w = world([A]);
    const id = await ask(w, A, 'Move the plants?');
    item(w, id, 'archive');
    const odd = brUpdate({cwd: w.repo}, id, {
      addLabels: ['sid:d7c00000-1111-4222-8333-00000000000d'],
    });
    if (odd.kind === 'failed') throw new Error('label failed');
    const back = item(w, id, 'unarchive');
    expect(back.exitCode).toBe(0);
    expect(back.json.written).toBe(true);
    expect(back.json.reason).toContain(
      'its chain head could not be established, so it may not be listed',
    );
    expect(back.lines.join('\n')).toContain('⚠️ Not listed:');
    expect(shown(w, id).status).toBe('open');
  });
});
