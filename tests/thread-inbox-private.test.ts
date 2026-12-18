/**
 * home-base-5igc3.97 D10(b) (dispatch home-base-5igc3.97.2): the inbox (and
 * so Triage, which reads `thread inbox --json`, the dashboard and the mayor's
 * views) leaves out a private repo's sessions by default, leaves out every
 * session whose privacy cannot be read, counts them in one line, and shows
 * them only when the USER file's privateInInbox is true.
 */

import type {Sandbox} from './sandbox';

import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, utimesSync, writeFileSync} from 'fs';
import {join} from 'path';

import {
  hiddenPrivateLine,
  hidePrivateInInbox,
  markSessionPrivate,
} from '../src/thread/privacy';
import {readInbox} from '../src/thread/session-inbox';
import {appendSessionSighting} from '../src/thread/session-index';
import {createSandbox} from './sandbox';

const PRIV = '11111111-aaaa-4bbb-8ccc-0123456789ab';
const PUB = '22222222-aaaa-4bbb-8ccc-0123456789ab';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

/** Two indexed sessions, one in `life` and one in `web`; the user file given. */
function world(userConfig: string) {
  const sb = createSandbox();
  sandboxes.push(sb);
  const life = join(sb.path, 'life');
  const web = join(sb.path, 'web');
  mkdirSync(life, {recursive: true});
  mkdirSync(web, {recursive: true});
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    userConfig.replace('LIFE', life),
  );
  const env = {
    CLAUDE_CODE_SESSION_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    XDG_CONFIG_HOME: xdg,
  };
  for (const [sessionId, root] of [
    [PRIV, life],
    [PUB, web],
  ] as const) {
    appendSessionSighting(
      {
        at: '2026-12-18T09:00:00.000Z',
        beadId: `x-${sessionId.slice(0, 4)}`,
        beadsDir: join(root, '.beads'),
        branch: 'main',
        checkoutPath: root,
        event: 'created',
        repo: root === life ? 'life' : 'web',
        sessionId,
      },
      env,
    );
  }
  return {env, life, web};
}

async function inbox(env: Record<string, string | undefined>, cwd: string) {
  const result = await readInbox({
    cwd,
    days: 30,
    env,
    hidePrivate: hidePrivateInInbox(env),
    now: new Date('2026-12-18T10:00:00.000Z'),
    repo: null,
    sessionIds: new Set([PRIV, PUB]),
  });
  if (result.kind !== 'read') throw new Error(result.reason);
  return {
    hidden: result.read.hiddenPrivate ?? null,
    listed: JSON.stringify(result.read.rows),
  };
}

const PRIVATE_LIFE = JSON.stringify({
  componentConfig: {thread: {privateRepos: ['LIFE']}},
});

test('a private repo’s session is hidden by default, and counted', async () => {
  const {env, web} = world(PRIVATE_LIFE);
  const {hidden, listed} = await inbox(env, web);
  expect(listed).toContain(PUB);
  expect(listed).not.toContain(PRIV);
  expect(hidden?.count).toBe(1);
  expect(hiddenPrivateLine(hidden ?? {count: 0, reasons: []})).toContain(
    '🔒 1 private session hidden (',
  );
});

test('a session marked with `thread private` in a PUBLIC repo stays listed (home-base-5igc3.97.4 F4)', async () => {
  const {env, web} = world(PRIVATE_LIFE);
  expect(markSessionPrivate(PUB, env).kind).toBe('marked');
  const {hidden, listed} = await inbox(env, web);
  expect(listed).toContain(PUB);
  expect(listed).not.toContain(PRIV);
  expect(hidden?.count).toBe(1);
});

test('privacy that cannot be read hides every session, with the count line', async () => {
  const {env, web} = world('{not json');
  const {hidden, listed} = await inbox(env, web);
  expect(listed).not.toContain(PRIV);
  expect(listed).not.toContain(PUB);
  expect(hidden?.count).toBe(2);
  const line = hiddenPrivateLine(hidden ?? {count: 0, reasons: []});
  expect(line).toContain('🔒 2 private sessions hidden (');
  expect(line).toContain('the user config cannot be used');
});

test('privateInInbox true in the USER file shows them', async () => {
  const {env, web} = world(
    JSON.stringify({
      componentConfig: {
        thread: {privateInInbox: true, privateRepos: ['LIFE']},
      },
    }),
  );
  const {hidden, listed} = await inbox(env, web);
  expect(listed).toContain(PRIV);
  expect(listed).toContain(PUB);
  expect(hidden).toBeNull();
});

/** A transcript of session `id` run in `cwd`, as the untracked scan finds them. */
function transcript(root: string, id: string, cwd: string, at: Date): void {
  const dir = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, {recursive: true});
  const path = join(dir, `${id}.jsonl`);
  const when = (minutes: number) =>
    new Date(at.getTime() - minutes * 60_000).toISOString();
  writeFileSync(
    path,
    `${[
      {
        cwd,
        entrypoint: 'cli',
        message: {content: `work in ${cwd}`, role: 'user'},
        sessionId: id,
        timestamp: when(30),
        type: 'user',
        uuid: `${id}-u`,
      },
      {
        cwd,
        message: {content: [{text: 'done', type: 'text'}], role: 'assistant'},
        sessionId: id,
        timestamp: when(20),
        type: 'assistant',
        uuid: `${id}-a`,
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n')}\n`,
  );
  utimesSync(path, at, at);
}

test('an untracked session (no session bead) in a private repo is left out and counted (home-base-5igc3.97.4 F6)', async () => {
  const sb = createSandbox();
  sandboxes.push(sb);
  const dev = join(sb.path, 'dev');
  const life = join(dev, 'life');
  const web = join(dev, 'web');
  mkdirSync(life, {recursive: true});
  mkdirSync(web, {recursive: true});
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    PRIVATE_LIFE.replace('LIFE', life),
  );
  const env = {
    CLAUDE_CODE_SESSION_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const now = new Date();
  transcript(sb.path, PRIV, life, now);
  transcript(sb.path, PUB, web, now);
  const read = async (hidePrivate: boolean) => {
    const result = await readInbox({
      cwd: web,
      days: 30,
      devRoot: dev,
      env,
      hidePrivate,
      now,
      repo: null,
    });
    if (result.kind !== 'read') throw new Error(result.reason);
    return result.read;
  };
  // Both are found as untracked rows when nothing is hidden.
  const all = await read(false);
  expect(
    all.rows
      .filter((row) => row.untracked != null)
      .map((row) => row.sessionId)
      .sort(),
  ).toEqual([PRIV, PUB].sort());
  const hidden = await read(hidePrivateInInbox(env));
  expect(hidden.rows.map((row) => row.sessionId)).toEqual([PUB]);
  expect(JSON.stringify(hidden.rows)).not.toContain(life);
  expect(hidden.hiddenPrivate?.count).toBe(1);
  expect(hidden.hiddenPrivate?.reasons.join(' ')).toContain(life);
});

test('privateInInbox true in a REPO file changes nothing', async () => {
  const {env, life} = world(PRIVATE_LIFE);
  writeFileSync(
    join(life, 'justin-sdk.config.json'),
    JSON.stringify({componentConfig: {thread: {privateInInbox: true}}}),
  );
  const {hidden, listed} = await inbox(env, life);
  expect(listed).not.toContain(PRIV);
  expect(hidden?.count).toBe(1);
});
