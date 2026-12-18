/**
 * home-base-5igc3.97 D10(a) (dispatch home-base-5igc3.97.2): a session of a
 * private repo never writes into ANOTHER repo's beads store, and says why; a
 * public session still writes. Also resolveSession's diagnosis of a bd
 * workspace the SDK does not open.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';

import {brShow, runBr} from '../src/beads/br';
import {crossStoreWrite, isOwnStore} from '../src/thread/cross-store';
import {fileRequest} from '../src/thread/request';
import {
  ensureSessionBead,
  resolveSession,
  SPAWNED_BY_SESSION_ENV,
} from '../src/thread/session-bead';
import {appendSessionSighting} from '../src/thread/session-index';
import {markStage} from '../src/thread/session-stage';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';
const PARENT = '0babe000-1111-4222-8333-444455556666';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  env: Record<string, string | undefined>;
  sb: Sandbox;
}

/** An isolated state dir and a user config carrying the thread knobs. */
function world(thread: Record<string, unknown> | string): World {
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    typeof thread === 'string'
      ? thread
      : JSON.stringify({componentConfig: {thread}}),
  );
  return {
    env: {
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_SESSION_ID: SESSION,
      CMUX_SURFACE_ID: undefined,
      CMUX_WORKSPACE_ID: undefined,
      JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
      JUSTIN_SDK_CONTINUES: '',
      JUSTIN_SDK_HEALTH_NOTICES: 'off',
      JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
      [SPAWNED_BY_SESSION_ENV]: '',
      XDG_CONFIG_HOME: xdg,
    },
    sb,
  };
}

function beadsRepo(sb: Sandbox, name: string, prefix: string): string {
  const root = initRepo(sb, name, {'README.md': `# ${name}\n`});
  const init = runBr(root, ['init', '--prefix', prefix, '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  return root;
}

function brCreateIn(root: string, args: string[]): string {
  const made = runBr(root, ['create', ...args, '--silent']);
  if (!made.ok) throw new Error(`br create failed: ${made.reason ?? '?'}`);
  return made.stdout.trim();
}

/** Two repos: `life` (the session's own, maybe private) and `other`. */
function twoRepos(private_: boolean): {
  life: string;
  other: string;
  w: World;
} {
  const sb = createSandbox();
  sandboxes.push(sb);
  const life = beadsRepo(sb, 'life', 'jl');
  const other = beadsRepo(sb, 'other', 'hb');
  const w = world({
    enabled: true,
    sessionBeads: true,
    ...(private_ ? {privateRepos: [life]} : {}),
  });
  return {life, other, w};
}

function fileSessionBead(w: World, cwd: string, sessionId = SESSION) {
  return ensureSessionBead({
    cwd,
    env: {...w.env, CLAUDE_CODE_SESSION_ID: sessionId},
    firstPrompt: {at: '2026-12-18T09:00:00.000Z', text: 'Build the thing'},
    now: new Date('2026-12-18T09:00:01.000Z'),
    sessionId,
  });
}

function labelsOf(root: string, id: string): string[] {
  const shown = brShow({db: join(root, '.beads', 'beads.db')}, id);
  if (shown.kind !== 'ok') throw new Error(`br show ${id}: ${shown.kind}`);
  return shown.issue.labels;
}

describe('the gate', () => {
  test('the own store is always allowed; another store only for a public session', () => {
    const w = world({privateRepos: ['/r/life']});
    const base = {env: w.env, sessionId: SESSION, what: 'x'};
    expect(
      crossStoreWrite({
        ...base,
        cwds: ['/r/life'],
        ownDbs: ['/r/life/.beads/embeddeddolt'],
        targetDb: '/r/life/.beads/embeddeddolt',
      }),
    ).toEqual({kind: 'allowed'});
    const skipped = crossStoreWrite({
      ...base,
      cwds: ['/r/life'],
      ownDbs: ['/r/life/.beads/embeddeddolt'],
      targetDb: '/r/hb/.beads/beads.db',
    });
    expect(skipped.kind).toBe('skipped');
    expect(skipped.kind === 'skipped' ? skipped.reason : '').toContain(
      'x was NOT written: this session is private (/r/life is inside /r/life, which componentConfig.thread.privateRepos lists), and /r/hb is another repo',
    );
    expect(
      crossStoreWrite({
        ...base,
        cwds: ['/r/web'],
        ownDbs: ['/r/web/.beads/beads.db'],
        targetDb: '/r/hb/.beads/beads.db',
      }),
    ).toEqual({kind: 'allowed'});
  });

  test('privacy that cannot be read fails closed', () => {
    const w = world('{not json');
    const verdict = crossStoreWrite({
      cwds: ['/r/web'],
      env: w.env,
      ownDbs: ['/r/web/.beads/beads.db'],
      sessionId: SESSION,
      targetDb: '/r/hb/.beads/beads.db',
      what: 'x',
    });
    expect(verdict.kind).toBe('skipped');
  });

  test('a working directory is not ownership; an older-br worktree of the repo is', () => {
    expect(
      isOwnStore({
        ownDbs: ['/r/life/.beads/embeddeddolt'],
        targetDb: '/r/hb/.beads/beads.db',
      }),
    ).toBe(false);
    expect(
      isOwnStore({
        ownDbs: ['/r/hb/.claude/worktrees/x/.beads/beads.db'],
        targetDb: '/r/hb/.beads/beads.db',
      }),
    ).toBe(true);
  });
});

describe('each cross-store write path', () => {
  for (const private_ of [true, false]) {
    const who = private_ ? 'a private session skips it' : 'a public one writes';
    test(`the spawned: label on a parent in another repo: ${who}`, () => {
      needBr();
      const {life, other, w} = twoRepos(private_);
      const parent = fileSessionBead(w, other, PARENT);
      expect(parent.kind).toBe('created');
      const child = ensureSessionBead({
        cwd: life,
        env: {...w.env, [SPAWNED_BY_SESSION_ENV]: PARENT},
        firstPrompt: {at: '2026-12-18T09:00:00.000Z', text: 'child'},
        now: new Date('2026-12-18T09:00:01.000Z'),
        sessionId: SESSION,
      });
      expect(child.kind).toBe('created');
      if (child.kind !== 'created' || parent.kind !== 'created') return;
      const label = `spawned:${child.beadId}`;
      if (private_) {
        expect(child.detail).toContain(
          `the label ${label} on ${parent.beadId} was NOT written: this session is private`,
        );
        expect(labelsOf(other, parent.beadId)).not.toContain(label);
      } else {
        expect(labelsOf(other, parent.beadId)).toContain(label);
      }
    });

    test(`a stage on a request in another repo: ${who}`, async () => {
      needBr();
      const {life, other, w} = twoRepos(private_);
      expect(fileSessionBead(w, life).kind).toBe('created');
      const request = brCreateIn(other, ['Other work', '-l', 'request']);
      const staged = await markStage({
        cwd: other,
        env: w.env,
        request,
        sessionId: SESSION,
        stages: ['tested'],
        unset: false,
      });
      if (private_) {
        expect(staged.kind).toBe('failed');
        expect(staged.kind === 'failed' ? staged.reason : '').toContain(
          `the stage on ${request} was NOT written: this session is private`,
        );
        expect(labelsOf(other, request)).not.toContain('stage:tested');
      } else {
        expect(staged.kind).toBe('marked');
        expect(labelsOf(other, request)).toContain('stage:tested');
      }
    });

    test(`thread request --bead on another repo's bead: ${who}`, async () => {
      needBr();
      const {life, other, w} = twoRepos(private_);
      expect(fileSessionBead(w, life).kind).toBe('created');
      const bead = brCreateIn(other, ['Other bead']);
      const adopted = await fileRequest({
        bead,
        cwd: other,
        doneWhen: null,
        env: w.env,
        here: false,
        sessionId: null,
        title: null,
      });
      if (private_) {
        expect(adopted.kind).toBe('failed');
        expect(adopted.kind === 'failed' ? adopted.reason : '').toContain(
          `the adoption of ${bead} was NOT written: this session is private`,
        );
        expect(labelsOf(other, bead)).not.toContain('request');
      } else {
        expect(labelsOf(other, bead)).toContain('request');
      }
    });
  }
});

describe('resolveSession', () => {
  test('a recorded bd workspace with no tracker knob is diagnosed as that, never checkoutMissing', () => {
    const w = world({});
    const root = join(w.sb.path, 'bdrepo');
    mkdirSync(join(root, '.beads', 'embeddeddolt'), {recursive: true});
    writeFileSync(
      join(root, '.beads', 'metadata.json'),
      JSON.stringify({backend: 'dolt'}),
    );
    appendSessionSighting(
      {
        at: '2026-12-18T09:00:00.000Z',
        beadId: 'jl-abc',
        beadsDir: join(root, '.beads'),
        branch: 'main',
        checkoutPath: root,
        event: 'created',
        repo: 'bdrepo',
        sessionId: SESSION,
      },
      w.env,
    );
    const resolved = resolveSession({env: w.env, sessionId: SESSION});
    expect(resolved.kind).toBe('failed');
    expect(resolved.kind === 'failed' ? resolved.reason : '').toContain(
      'a bd (Dolt) workspace this SDK does not open',
    );
  });
});
