/**
 * `thread done` / `thread archive` on the newest session of a handoff chain
 * (home-base-qx61b.5). The pickup ADDS the successor's `sid:` to every carried
 * request and question and keeps the predecessor's, so the mark used to leave
 * each of them open, "held by" its own predecessor. Measured on 2026-11-28
 * before the fix with the first test's world: the request the old session
 * filed, the bead it adopted, its question and the request an outside session
 * also holds all stayed open with only the old session's `sid:`.
 *
 * Real br in $TMPDIR workspaces, a real `handOff` and a real pickup (`thread
 * request --continues`); the only hand-written label is the dangling
 * `continues:` that makes a chain unreadable. `needBr()` throws when br is
 * missing. Negative control: recorded in home-base-qx61b.5's notes.
 */

import type {CloseMode} from '../src/thread/session-marks';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {brShow, brUpdate, runBr} from '../src/beads/br';
import {messageLogPath} from '../src/thread/archive';
import {fileAsk} from '../src/thread/ask';
import {serializeMessageLine} from '../src/thread/message-log';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead, sidLabel} from '../src/thread/session-bead';
import {handOff} from '../src/thread/session-handoff';
import {
  closeSession,
  describeCloseOutcome,
  unmarkSession,
} from '../src/thread/session-marks';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const OLD = '01d00000-1111-4222-8333-0000000000a1';
const NEW = '0e400000-1111-4222-8333-0000000000b2';
const OTHER = '07400000-1111-4222-8333-0000000000c3';
const THIRD = '03d00000-1111-4222-8333-0000000000d4';
const NOW = new Date('2030-01-01T12:00:00.000Z');

// Each test makes many real br calls; each handoff and pickup about twenty.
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

/** Files `session`'s bead and its first message log line. */
function addSession(w: World, session: string): void {
  const filed = ensureSessionBead({
    cwd: w.repo,
    env: {...w.env, CLAUDE_CODE_SESSION_ID: session},
    firstPrompt: {at: '2030-01-01T09:00:00.000Z', text: 'migrate the db'},
    now: new Date('2030-01-01T09:00:00.000Z'),
    sessionId: session,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  w.beads[session] = filed.beadId;
  const path = messageLogPath(session, w.env);
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(
    path,
    serializeMessageLine({
      at: '2030-01-01T09:00:00.000Z',
      cwd: w.repo,
      event: 'UserPromptSubmit',
      role: 'user',
      text: 'migrate the db',
    }),
  );
}

/**
 * `knob`: where `componentConfig.thread.doneClosesCarried: true` is written,
 * the user config or the temp repo's justin-sdk.config.json; null leaves it
 * at its default (off).
 */
function world(knob: 'repo' | 'user' | null): World {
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
          nameWorkspaces: false,
          sessionBeads: true,
          ...(knob === 'user' ? {doneClosesCarried: true} : {}),
        },
      },
    }),
  );
  const env: Record<string, string | undefined> = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'done-chain-repo', {
    'README.md': '# d\n',
    ...(knob === 'repo'
      ? {
          'justin-sdk.config.json': JSON.stringify({
            componentConfig: {thread: {doneClosesCarried: true}},
          }),
        }
      : {}),
  });
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const w: World = {beads: {}, env, repo};
  for (const session of [OLD, NEW, OTHER, THIRD]) addSession(w, session);
  return w;
}

function beadOf(w: World, session: string): string {
  const id = w.beads[session];
  if (id == null) throw new Error(`no bead for ${session}`);
  return id;
}

function shown(w: World, id: string) {
  const read = brShow({cwd: w.repo}, id);
  if (read.kind !== 'ok') throw new Error(`br show ${id}: ${read.kind}`);
  return read.issue;
}

function sortedLabels(w: World, id: string): string[] {
  return [...shown(w, id).labels].sort();
}

async function request(
  w: World,
  session: string,
  title: string,
): Promise<string> {
  const filed = await fileRequest({
    bead: null,
    cwd: w.repo,
    doneWhen: null,
    env: w.env,
    here: false,
    now: NOW,
    sessionId: session,
    title,
  });
  if (filed.kind !== 'filed') throw new Error(JSON.stringify(filed));
  return filed.id;
}

async function adopt(w: World, session: string, id: string): Promise<void> {
  const filed = await fileRequest({
    bead: id,
    cwd: w.repo,
    doneWhen: null,
    env: w.env,
    here: false,
    now: NOW,
    sessionId: session,
    title: null,
  });
  if (filed.kind !== 'filed') throw new Error(JSON.stringify(filed));
}

async function ask(
  w: World,
  session: string,
  question: string,
): Promise<string> {
  const filed = await fileAsk({
    approve: false,
    context: [],
    cwd: w.repo,
    default: 'I keep them.',
    do: false,
    env: w.env,
    header: null,
    options: [],
    priority: '2',
    question,
    recommend: null,
    sessionId: session,
    to: null,
  });
  if (filed.kind !== 'filed') throw new Error(JSON.stringify(filed));
  return filed.id;
}

/** A plain backlog bead, not a child of any session. */
function backlogBead(w: World, title: string): string {
  const made = runBr(w.repo, [
    'create',
    `--title=${title}`,
    '--type=task',
    '--silent',
  ]);
  if (!made.ok) throw new Error(`br create: ${made.reason ?? '?'}`);
  const id = made.stdout.trim().split('\n').pop()?.trim() ?? '';
  if (id === '') throw new Error('br create printed no id');
  return id;
}

/** `from` hands off for real, and `to` picks it up with `thread request --continues`. */
async function handOffTo(
  w: World,
  from: string,
  to: string,
  minutesAgo: number,
): Promise<void> {
  const handed = await handOff({
    cwd: w.repo,
    env: w.env,
    note: null,
    now: new Date(Date.now() - minutesAgo * 60_000),
    sessionId: from,
    timeZone: 'UTC',
    to: null,
  });
  if (handed.kind !== 'handedOff') throw new Error(JSON.stringify(handed));
  const picked = await fileRequest({
    bead: null,
    continues: beadOf(w, from),
    cwd: w.repo,
    doneWhen: null,
    env: w.env,
    here: false,
    now: NOW,
    sessionId: to,
    title: null,
  });
  if (picked.kind !== 'handoffPickup' || picked.pickup.kind !== 'picked-up') {
    throw new Error(JSON.stringify(picked));
  }
}

interface Carried {
  /** A backlog bead the old session adopted. */
  adoptedByOld: string;
  askedByNew: string;
  askedByOld: string;
  filedByNew: string;
  /** A request the old session filed: a child of its session bead. */
  filedByOld: string;
  /** A request the old session filed that OTHER, outside the chain, adopted too. */
  sharedOutside: string;
}

/** OLD files and adopts work, hands off to NEW, NEW picks it up and files its own. */
async function chainAfterPickup(w: World): Promise<Carried> {
  const filedByOld = await request(w, OLD, 'Filed by the old session');
  const adoptedByOld = backlogBead(w, 'Backlog work the old session adopted');
  await adopt(w, OLD, adoptedByOld);
  const sharedOutside = await request(w, OLD, 'Also adopted outside');
  await adopt(w, OTHER, sharedOutside);
  const askedByOld = await ask(w, OLD, 'Keep the old index?');
  await handOffTo(w, OLD, NEW, 5);
  const carried: Carried = {
    adoptedByOld,
    askedByNew: await ask(w, NEW, 'Ship it tonight?'),
    askedByOld,
    filedByNew: await request(w, NEW, 'Filed by the new session'),
    filedByOld,
    sharedOutside,
  };
  // The pickup really did add NEW's `sid:` and keep OLD's: the bug's premise.
  for (const id of [filedByOld, adoptedByOld, sharedOutside, askedByOld]) {
    expect(shown(w, id).labels).toContain(sidLabel(OLD));
    expect(shown(w, id).labels).toContain(sidLabel(NEW));
  }
  return carried;
}

/** Every bead of `carried`, the session beads aside. */
function idsOf(carried: Carried): string[] {
  return [
    carried.adoptedByOld,
    carried.askedByNew,
    carried.askedByOld,
    carried.filedByNew,
    carried.filedByOld,
    carried.sharedOutside,
  ];
}

function mark(w: World, mode: CloseMode, session: string) {
  return closeSession(mode, {
    cwd: w.repo,
    env: w.env,
    reason: mode === 'archive' ? 'parked' : 'wrapped up',
    selector: null,
    sessionId: session,
  });
}

describe.each(['done', 'archive'] as const)(
  'thread %s on the newest session of a handoff chain (home-base-qx61b.5)',
  (mode) => {
    test('closes the requests and questions the chain carried, releases what it adopted, leaves what a session outside holds; thread unmark puts every one back', async () => {
      const w = world('user');
      const carried = await chainAfterPickup(w);
      const ids = idsOf(carried);
      const before = ids.map((id) => ({
        id,
        labels: sortedLabels(w, id),
        status: shown(w, id).status,
      }));

      const outcome = await mark(w, mode, NEW);

      if (outcome.kind !== 'closed') throw new Error(JSON.stringify(outcome));
      expect(outcome.failures).toEqual([]);
      expect(outcome.chainProblems).toEqual([]);
      const closedNow = [
        carried.filedByOld,
        carried.askedByOld,
        carried.filedByNew,
        carried.askedByNew,
      ];
      expect(outcome.closed.map((bead) => bead.id).sort()).toEqual(
        [...closedNow].sort(),
      );
      const reason =
        mode === 'archive' ? 'archived: parked' : 'done: Justin — wrapped up';
      for (const id of closedNow) {
        expect(shown(w, id).status).toBe('closed');
        expect(shown(w, id).closeReason).toBe(reason);
      }

      // Adopted from the backlog: released, as R4 says, with no `sid:` left.
      expect(outcome.released.map((bead) => bead.id)).toEqual([
        carried.adoptedByOld,
      ]);
      const released = shown(w, carried.adoptedByOld);
      expect(released.status).toBe('in_progress');
      expect(released.labels).not.toContain('request');
      expect(released.labels.filter((l) => l.startsWith('sid:'))).toEqual([]);

      // OTHER is outside the chain: only NEW's `sid:` goes, as before.
      expect(outcome.leftWithOthers.map((bead) => bead.id)).toEqual([
        carried.sharedOutside,
      ]);
      expect(shown(w, carried.sharedOutside).status).toBe('in_progress');
      expect(sortedLabels(w, carried.sharedOutside)).toEqual(
        ['request', sidLabel(OLD), sidLabel(OTHER)].sort(),
      );

      // The earlier session's own bead is not this mark's to close.
      expect(shown(w, beadOf(w, OLD)).status).toBe('in_progress');
      expect(shown(w, beadOf(w, NEW)).status).toBe('closed');
      const printed = describeCloseOutcome(`thread ${mode}`, outcome);
      expect(printed.exitCode).toBe(0);
      expect(printed.lines.join('\n')).not.toContain('could not be read whole');

      const undone = await unmarkSession({
        cwd: w.repo,
        env: w.env,
        mark: outcome.undoId,
        session: null,
      });
      if (undone.kind !== 'unmarked') throw new Error(JSON.stringify(undone));
      expect(undone.failures).toEqual([]);
      expect(
        ids.map((id) => ({
          id,
          labels: sortedLabels(w, id),
          status: shown(w, id).status,
        })),
      ).toEqual(before);
      expect(shown(w, beadOf(w, NEW)).status).not.toBe('closed');
    });
  },
);

describe('a chain that cannot be read whole (home-base-qx61b.5)', () => {
  test('requests and questions are judged as before: each the old session also holds is left with it, nothing more is closed, and the problem is named (exit 1)', async () => {
    const w = world('user');
    const carried = await chainAfterPickup(w);
    // OLD names a predecessor that does not exist, so the walk back from NEW
    // cannot reach the root.
    const broken = brUpdate({cwd: w.repo}, beadOf(w, OLD), {
      addLabels: ['continues:t-gone'],
    });
    if (broken.kind === 'failed') throw new Error('br update failed');

    const outcome = await mark(w, 'done', NEW);

    if (outcome.kind !== 'closed') throw new Error(JSON.stringify(outcome));
    expect(outcome.failures).toEqual([]);
    expect(outcome.closed.map((bead) => bead.id).sort()).toEqual(
      [carried.filedByNew, carried.askedByNew].sort(),
    );
    expect(outcome.released).toEqual([]);
    const leftWithOld = [
      carried.filedByOld,
      carried.adoptedByOld,
      carried.askedByOld,
      carried.sharedOutside,
    ];
    expect(outcome.leftWithOthers.map((bead) => bead.id).sort()).toEqual(
      [...leftWithOld].sort(),
    );
    for (const id of leftWithOld) {
      expect(shown(w, id).status).not.toBe('closed');
      expect(shown(w, id).labels).toContain(sidLabel(OLD));
      expect(shown(w, id).labels).not.toContain(sidLabel(NEW));
    }
    expect(outcome.chainProblems.join('; ')).toContain('t-gone');
    const printed = describeCloseOutcome('thread done', outcome);
    expect(printed.exitCode).toBe(1);
    expect(printed.lines).toContain(
      '⚠️ Because the chain could not be read whole, each request and question above that another session also holds was left with it, even if that session is an earlier one in this chain.',
    );
  });
});

describe('a session after the marked one still holds (home-base-qx61b.5)', () => {
  test('thread done on the middle session of OLD → NEW → THIRD leaves what THIRD carried with it', async () => {
    const w = world('user');
    const carried = await chainAfterPickup(w);
    await handOffTo(w, NEW, THIRD, 2);
    for (const id of [carried.filedByOld, carried.filedByNew]) {
      expect(shown(w, id).labels).toContain(sidLabel(THIRD));
    }

    const outcome = await mark(w, 'done', NEW);

    if (outcome.kind !== 'closed') throw new Error(JSON.stringify(outcome));
    expect(outcome.failures).toEqual([]);
    expect(outcome.chainProblems).toEqual([]);
    expect(outcome.closed).toEqual([]);
    expect(outcome.released).toEqual([]);
    for (const id of idsOf(carried)) {
      expect(shown(w, id).status).not.toBe('closed');
      expect(shown(w, id).labels).toContain(sidLabel(THIRD));
      expect(shown(w, id).labels).not.toContain(sidLabel(NEW));
    }
    // The line names THIRD, the session that kept it.
    const filedByOld = outcome.leftWithOthers.find(
      (bead) => bead.id === carried.filedByOld,
    );
    expect(filedByOld?.heldBy.join(', ')).toContain(THIRD);
  });
});

/** `thread …` through the real CLI entry, as NEW, in the temp world only. */
function cli(w: World, args: string[]) {
  const cliEntry = join(import.meta.dirname, '..', 'src', 'cli.ts');
  const env = Object.fromEntries(
    Object.entries({
      ...process.env,
      ...w.env,
      CLAUDE_CODE_SESSION_ID: NEW,
    }).filter((entry): entry is [string, string] => entry[1] != null),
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

describe('the knob, componentConfig.thread.doneClosesCarried (home-base-qx61b.5)', () => {
  test('off (the default): every carried request and question is left with the earlier session, exactly as before the fix', async () => {
    const w = world(null);
    const carried = await chainAfterPickup(w);

    const outcome = await mark(w, 'done', NEW);

    if (outcome.kind !== 'closed') throw new Error(JSON.stringify(outcome));
    expect(outcome.closesCarried).toBe(false);
    expect(outcome.failures).toEqual([]);
    expect(outcome.closed.map((bead) => bead.id).sort()).toEqual(
      [carried.filedByNew, carried.askedByNew].sort(),
    );
    expect(outcome.released).toEqual([]);
    const leftWithOld = [
      carried.filedByOld,
      carried.adoptedByOld,
      carried.askedByOld,
      carried.sharedOutside,
    ];
    expect(outcome.leftWithOthers.map((bead) => bead.id).sort()).toEqual(
      [...leftWithOld].sort(),
    );
    for (const id of leftWithOld) {
      expect(shown(w, id).status).not.toBe('closed');
      expect(shown(w, id).labels).toContain(sidLabel(OLD));
      expect(shown(w, id).labels).not.toContain(sidLabel(NEW));
    }
    const printed = describeCloseOutcome('thread done', outcome);
    expect(printed.exitCode).toBe(0);
    expect(printed.lines.join('\n')).not.toContain('could not be read whole');
  });

  test('on: after the predecessor was marked first, the successor closes the request the predecessor filed and releases the bead it adopted (was: released both)', async () => {
    const w = world('user');
    const carried = await chainAfterPickup(w);
    await mark(w, 'done', OLD);

    const outcome = await mark(w, 'done', NEW);

    if (outcome.kind !== 'closed') throw new Error(JSON.stringify(outcome));
    expect(outcome.closesCarried).toBe(true);
    expect(outcome.failures).toEqual([]);
    expect(outcome.closed.map((bead) => bead.id)).toContain(carried.filedByOld);
    expect(shown(w, carried.filedByOld).status).toBe('closed');
    expect(outcome.released.map((bead) => bead.id)).toEqual([
      carried.adoptedByOld,
    ]);
    expect(shown(w, carried.adoptedByOld).labels).not.toContain('request');
  });

  test('on in the temp repo’s justin-sdk.config.json: the real CLI’s thread done closes the carried work, and thread unmark puts it back', async () => {
    const w = world('repo');
    const carried = await chainAfterPickup(w);
    const ids = idsOf(carried);
    const before = ids.map((id) => ({
      id,
      labels: sortedLabels(w, id),
      status: shown(w, id).status,
    }));

    const done = cli(w, ['done', '--session', NEW, '--reason', 'wrapped up']);

    expect(done.code).toBe(0);
    expect(done.out).toContain('Closed with it (4):');
    for (const id of [carried.filedByOld, carried.askedByOld]) {
      expect(shown(w, id).status).toBe('closed');
      expect(shown(w, id).closeReason).toBe('done: Justin — wrapped up');
    }
    expect(shown(w, carried.adoptedByOld).labels).not.toContain('request');

    const undone = cli(w, ['unmark', '--session', NEW]);

    expect(undone.code).toBe(0);
    expect(
      ids.map((id) => ({
        id,
        labels: sortedLabels(w, id),
        status: shown(w, id).status,
      })),
    ).toEqual(before);
  });
});
