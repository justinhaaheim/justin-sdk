/**
 * home-base-dfilh.9: a session whose `thread handoff` was refused or deferred,
 * with no successor, is still the live one. Its status is derived as if no
 * handoff had run (D1), Part 1 and the inbox card add one line saying what
 * happened (D2), and a later real handoff still derives Handed off (D3).
 *
 * Real br in a $TMPDIR workspace, the real handOff() (which labels the bead
 * handed-off and writes its note) and the real recordRefusal / recordDeferral
 * (which label it handoff-refused / handoff-deferred), as `thread handoff`
 * runs them on exit 3 and 4. Nothing touches the real state folder or beads.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {brShow, brUpdate, runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {messageLogPath} from '../src/thread/archive';
import {recordDeferral, recordRefusal} from '../src/thread/handoff-gate';
import {serializeMessageLine} from '../src/thread/message-log';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead} from '../src/thread/session-bead';
import {handOff} from '../src/thread/session-handoff';
import {inboxJson, readInbox} from '../src/thread/session-inbox';
import {handedOffNotice} from '../src/thread/session-line';
import {
  loadSessionReport,
  renderThreadStatus,
} from '../src/thread/session-report';
import {selectSession} from '../src/thread/session-select';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SID = '0dfi1a90-1111-4222-8333-000000000009';
const NOW = new Date('2030-01-01T12:00:00.000Z');

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

/** A session with one open request, stopped: its own status is ⚠️ Open work. */
async function world() {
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
  const env: Record<string, string | undefined> = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SID,
    // Blank the runner's own launch variables (justin-sdk CLAUDE.md gotcha).
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'refused-repo', {'README.md': '# r\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: '2030-01-01T09:00:00.000Z', text: 'migrate the db'},
    now: new Date('2030-01-01T09:00:00.000Z'),
    sessionId: SID,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  const log = messageLogPath(SID, env);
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
  // The transcript's last record is 2 hours before NOW: stopped, not working.
  const dir = join(sb.path, 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, `${SID}.jsonl`),
    `${JSON.stringify({
      cwd: repo,
      message: {content: 'hello', role: 'user'},
      sessionId: SID,
      timestamp: '2030-01-01T10:00:00.000Z',
      type: 'user',
    })}\n`,
  );
  const request = await fileRequest({
    bead: null,
    cwd: repo,
    doneWhen: null,
    env,
    here: false,
    now: NOW,
    sessionId: SID,
    title: 'Migrate the orders table',
  });
  if (request.kind !== 'filed') throw new Error(JSON.stringify(request));
  const selected = selectSession({env, selector: null, sessionIdOption: null});
  if (selected.kind !== 'found') throw new Error(selected.kind);
  return {beadId: filed.beadId, db: selected.session.db, env, repo};
}
type World = Awaited<ReturnType<typeof world>>;

async function handOffHere(w: World): Promise<void> {
  const outcome = await handOff({
    cwd: w.repo,
    env: w.env,
    note: 'the backfill is half written',
    now: NOW,
    sessionId: SID,
    timeZone: 'UTC',
    to: null,
  });
  if (outcome.kind !== 'handedOff') throw new Error(JSON.stringify(outcome));
}

function refuse(w: World): void {
  const written = recordRefusal({
    beadId: w.beadId,
    db: w.db,
    detail: 'the week window is at 92 %',
    env: w.env,
    now: NOW,
    reason: 'usageHigh',
  });
  if (written.kind !== 'recorded') throw new Error(written.reason);
}

function defer(w: World): void {
  const written = recordDeferral({
    beadId: w.beadId,
    db: w.db,
    detail: 'cmux did not answer a ping',
    env: w.env,
    now: NOW,
    reason: 'cmuxSlow',
  });
  if (written.kind !== 'recorded') throw new Error(written.reason);
}

function addLabels(w: World, labels: string[]): void {
  const written = brUpdate({db: w.db, env: w.env}, w.beadId, {
    addLabels: labels,
  });
  if (written.kind === 'failed') throw new Error('br update failed');
}

async function load(w: World, asIfYielded: boolean) {
  const report = await loadSessionReport({
    asIfYielded,
    cwd: w.repo,
    env: w.env,
    now: NOW,
    selector: null,
    sessionId: SID,
  });
  if (report.kind !== 'loaded') throw new Error(report.kind);
  return report;
}

async function partOne(w: World): Promise<string> {
  return renderThreadStatus(await load(w, false), {
    now: NOW,
    style: PLAIN_STYLE,
    timeZone: 'UTC',
  });
}

async function card(w: World): Promise<string> {
  const inbox = await readInbox({
    cwd: w.repo,
    days: 30,
    env: w.env,
    now: NOW,
    repo: null,
  });
  if (inbox.kind !== 'read') throw new Error(inbox.reason);
  const entry = inboxJson(inbox.read).sessions.find(
    (session) => session.sessionId === SID,
  );
  if (entry == null) throw new Error('the session is not in the inbox');
  return entry.card.status;
}

/** The stamp appendNote writes, as the note line holds it. */
const STAMP = String.raw`\d{4}-\d{2}-\d{2} \d{2}:\d{2}`;
const LIVE = 'no new session started; this session is still the live one.';

describe('thread status: a refused or deferred handoff (home-base-dfilh.9)', () => {
  test('D1: refused, no successor: the status it had before the handoff, never Handed off', async () => {
    const w = await world();
    const before = (await load(w, false)).status;
    const beforeYield = (await load(w, true)).status;
    expect(before.kind).toBe('openWork');
    await handOffHere(w);
    refuse(w);
    expect((await load(w, false)).status).toEqual(before);
    expect((await load(w, true)).status).toEqual(beforeYield);
    // The prompt-time notice reads the bead's own labels the same way.
    const shown = brShow({db: w.db, env: w.env}, w.beadId);
    if (shown.kind !== 'ok') throw new Error(shown.kind);
    expect(shown.issue.labels).toContain('handed-off');
    expect(handedOffNotice(shown.issue.labels)).toEqual({
      kind: 'noSuccessor',
      why: 'refused',
    });
  });

  test('D2: refused: Part 1 says Open work, adds the refused line, and never says Handed off', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    const text = await partOne(w);
    // The added line sits right under Status, in the same field group.
    expect(text).toMatch(
      new RegExp(
        String.raw`\n\* \*\*Status:\*\* ⚠️ Open work, no blocker\n\* \*\*Handoff:\*\* ⛔ Its handoff was refused at ${STAMP} \(usageHigh\): ${LIVE.replace(/\./g, String.raw`\.`)}\n`,
      ),
    );
    expect(text).toContain(
      'If you stop now the inbox will say: ⚠️ Open work, no blocker',
    );
    expect(text).not.toContain('Handed off');
  });

  test('D2: deferred: the same, with the deferred line', async () => {
    const w = await world();
    const before = (await load(w, false)).status;
    await handOffHere(w);
    defer(w);
    expect((await load(w, false)).status).toEqual(before);
    const text = await partOne(w);
    expect(text).toMatch(
      new RegExp(
        String.raw`\*\*Handoff:\*\* ⏳ Its handoff was deferred at ${STAMP} \(cmuxSlow\): no new session started`,
      ),
    );
    expect(text).not.toContain('Handed off');
  });

  test('D2: the inbox card: Open work with the refused line, not Handed off', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    const status = await card(w);
    expect(status).toMatch(
      new RegExp(
        String.raw`^⚠️ Open work, no blocker; ⛔ Its handoff was refused at ${STAMP} \(usageHigh\): no new session started; this session is still the live one\.$`,
      ),
    );
  });

  test('D3: refused, then a real handoff (successor-started): Handed off, and no refused line', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    addLabels(w, ['successor-started']);
    expect((await load(w, false)).status).toEqual({
      kind: 'handedOff',
      successor: null,
    });
    const text = await partOne(w);
    expect(text).toContain('* **Status:** 🤝 Handed off');
    expect(text).not.toContain('**Handoff:**');
  });

  test('D3: refused, then a successor linked (continued-by): Handed off to it', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    addLabels(w, ['continued-by:t-next']);
    expect((await load(w, false)).status).toEqual({
      kind: 'handedOff',
      successor: 't-next',
    });
    expect(await partOne(w)).not.toContain('**Handoff:**');
  });

  test('a plain handoff with no refusal: still Handed off, as before', async () => {
    const w = await world();
    await handOffHere(w);
    expect((await load(w, false)).status).toEqual({
      kind: 'handedOff',
      successor: null,
    });
    expect(await card(w)).toBe('🤝 Handed off');
  });
});
