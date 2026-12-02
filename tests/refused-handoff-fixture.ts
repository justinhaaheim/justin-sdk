/**
 * A session whose `thread handoff` was refused or deferred, built from the
 * real records (home-base-dfilh.9, shared since home-base-dfilh.10): real br
 * in a $TMPDIR workspace, the real handOff() (which labels the bead
 * handed-off and writes its note) and the real recordRefusal / recordDeferral
 * (which label it handoff-refused / handoff-deferred), as `thread handoff`
 * runs them on exit 3 and 4. Nothing touches the real state folder or beads.
 *
 * Every reader of a refused handoff is tested on the bead this leaves behind,
 * never on a hand-typed label list or a stubbed predicate.
 */

import type {Sandbox} from './sandbox';

import {mkdirSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {brShow, brUpdate, runBr} from '../src/beads/br';
import {messageLogPath} from '../src/thread/archive';
import {recordDeferral, recordRefusal} from '../src/thread/handoff-gate';
import {serializeMessageLine} from '../src/thread/message-log';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead} from '../src/thread/session-bead';
import {handOff} from '../src/thread/session-handoff';
import {selectSession} from '../src/thread/session-select';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

export const REFUSED_SID = '0dfi1a90-1111-4222-8333-000000000009';
export const REFUSED_NOW = new Date('2030-01-01T12:00:00.000Z');

/**
 * A session with one open request, stopped: its own status is ⚠️ Open work.
 * Push the returned sandbox's cleanup into an afterEach.
 */
export async function refusedHandoffWorld(sandboxes: Sandbox[]) {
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
    CLAUDE_CODE_SESSION_ID: REFUSED_SID,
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
    sessionId: REFUSED_SID,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  const log = messageLogPath(REFUSED_SID, env);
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
    join(dir, `${REFUSED_SID}.jsonl`),
    `${JSON.stringify({
      cwd: repo,
      message: {content: 'hello', role: 'user'},
      sessionId: REFUSED_SID,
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
    now: REFUSED_NOW,
    sessionId: REFUSED_SID,
    title: 'Migrate the orders table',
  });
  if (request.kind !== 'filed') throw new Error(JSON.stringify(request));
  const selected = selectSession({env, selector: null, sessionIdOption: null});
  if (selected.kind !== 'found') throw new Error(selected.kind);
  return {beadId: filed.beadId, db: selected.session.db, env, repo};
}
export type RefusedHandoffWorld = Awaited<
  ReturnType<typeof refusedHandoffWorld>
>;

/** The real handOff(), as `thread handoff` runs it before the gate's verdict is recorded. */
export async function handOffHere(w: RefusedHandoffWorld): Promise<void> {
  const outcome = await handOff({
    cwd: w.repo,
    env: w.env,
    note: 'the backfill is half written',
    now: REFUSED_NOW,
    sessionId: REFUSED_SID,
    timeZone: 'UTC',
    to: null,
  });
  if (outcome.kind !== 'handedOff') throw new Error(JSON.stringify(outcome));
}

/** The real recordRefusal, as exit 3 writes it. */
export function refuse(w: RefusedHandoffWorld): void {
  const written = recordRefusal({
    beadId: w.beadId,
    db: w.db,
    detail: 'the week window is at 92 %',
    env: w.env,
    now: REFUSED_NOW,
    reason: 'usageHigh',
  });
  if (written.kind !== 'recorded') throw new Error(written.reason);
}

/** The real recordDeferral, as exit 4 writes it. */
export function defer(w: RefusedHandoffWorld): void {
  const written = recordDeferral({
    beadId: w.beadId,
    db: w.db,
    detail: 'cmux did not answer a ping',
    env: w.env,
    now: REFUSED_NOW,
    reason: 'cmuxSlow',
  });
  if (written.kind !== 'recorded') throw new Error(written.reason);
}

export function addLabels(w: RefusedHandoffWorld, labels: string[]): void {
  const written = brUpdate({db: w.db, env: w.env}, w.beadId, {
    addLabels: labels,
  });
  if (written.kind === 'failed') throw new Error('br update failed');
}

/** The session bead as br holds it now: its labels and notes, read fresh. */
export function sessionBeadNow(w: RefusedHandoffWorld): {
  labels: string[];
  notes: string | null;
  status: string;
  title: string;
} {
  const shown = brShow({db: w.db, env: w.env}, w.beadId);
  if (shown.kind !== 'ok') throw new Error(`br show: ${shown.kind}`);
  return {
    labels: [...shown.issue.labels],
    notes: shown.issue.notes ?? null,
    status: shown.issue.status,
    title: shown.issue.title,
  };
}
