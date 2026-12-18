/**
 * `justin-sdk tool install`, `tool upgrade` and `tool rollback`
 * (home-base-5igc3.100.5; parent decisions D1, D3, D4).
 *
 * Real git against a throwaway setup under $TMPDIR: a bare repo is the
 * remote, a clone of it is the tool's dev repo (its justin-sdk.config.json
 * holds the local-install block), and XDG_DATA_HOME / XDG_STATE_HOME point
 * into the sandbox, so nothing here reads or writes the real ~/.local/share or
 * ~/.local/state. Setup and check are small `sh -c` commands that append to a
 * log file outside the clone. `bun run test:tool-install-swap:controls`
 * breaks the rules these tests guard and checks that the right test fails.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync, spawnSync} from 'child_process';
import {createHash} from 'crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {runGit} from '../src/tool-install/git';
import {
  makeTempDirReal,
  pidAlive,
  runStepInherit,
} from '../src/tool-install/install';
import {
  type InstallCli,
  installWith,
  rollbackWith,
  upgradeWith,
} from '../src/tool-install/install-run';
import {
  nameFromRemoteUrl,
  parseLocalInstallConfig,
} from '../src/tool-install/local-install-config';
import {
  listInstallsWithStatus,
  readToolInstallRecord,
  toolInstallPaths,
} from '../src/tool-install/tool-installs';
import {createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

const T0 = new Date('2026-12-18T12:00:00.000Z');

interface Rig {
  clock: {now: Date};
  data: string;
  env: Record<string, string>;
  log: string;
  out: string[];
  recordDir: string;
  root: string;
}

interface Repo {
  dev: string;
  remote: string;
}

function git(r: Rig, cwd: string, args: string[]): string {
  return execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf-8',
    env: r.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

let counter = 0;

function commit(r: Rig, target: Repo, n: number, push = true): void {
  for (let i = 0; i < n; i += 1) {
    counter += 1;
    writeFileSync(join(target.dev, `file-${counter}.txt`), `${counter}\n`);
    git(r, target.dev, ['add', '.']);
    git(r, target.dev, ['commit', '--quiet', '-m', `commit ${counter}`]);
  }
  if (push) git(r, target.dev, ['push', '--quiet', 'origin', 'main']);
}

const OK_SETUP = [['sh', '-c', 'echo "setup $(pwd)" >> "$TOOL_TEST_LOG"']];
const OK_CHECK = [['sh', '-c', 'echo "check $(pwd)" >> "$TOOL_TEST_LOG"']];

/** Write the block into the dev repo's config, commit and push it. */
function setBlock(
  r: Rig,
  target: Repo,
  block: Record<string, unknown> | null,
  push = true,
): void {
  const path = join(target.dev, 'justin-sdk.config.json');
  writeFileSync(
    path,
    `${JSON.stringify(block == null ? {} : {componentConfig: {'local-install': block}}, null, 2)}\n`,
  );
  git(r, target.dev, ['add', '.']);
  git(r, target.dev, ['commit', '--quiet', '-m', 'block']);
  if (push) git(r, target.dev, ['push', '--quiet', 'origin', 'main']);
}

function rig(): Rig {
  const sandbox = createSandbox();
  sandboxes.push(sandbox);
  const root = sandbox.path;
  const gitConfig = join(root, 'empty-gitconfig');
  writeFileSync(gitConfig, '');
  const log = join(root, 'steps.log');
  return {
    clock: {now: T0},
    data: join(root, 'data'),
    env: {
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_AUTHOR_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: root,
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      TOOL_TEST_LOG: log,
      XDG_DATA_HOME: join(root, 'data'),
      XDG_STATE_HOME: join(root, 'state'),
    },
    log,
    out: [],
    recordDir: join(root, 'state', 'justin-sdk', 'tool-installs'),
    root,
  };
}

/** A bare remote `<id>.git` and its dev clone, with one commit and the block. */
function repo(
  r: Rig,
  id: string,
  block: Record<string, unknown> | null = {
    check: OK_CHECK,
    name: id,
    setup: OK_SETUP,
  },
): Repo {
  const made = {
    dev: join(r.root, `${id}-dev`),
    remote: join(r.root, `${id}.git`),
  };
  git(r, r.root, ['init', '--quiet', '--bare', '-b', 'main', made.remote]);
  git(r, r.root, ['init', '--quiet', '-b', 'main', made.dev]);
  git(r, made.dev, ['remote', 'add', 'origin', made.remote]);
  commit(r, made, 1, false);
  setBlock(r, made, block, false);
  git(r, made.dev, ['push', '--quiet', '-u', 'origin', 'main']);
  return made;
}

function cli(r: Rig, cwd: string): InstallCli {
  return {
    deps: {
      cwd,
      env: r.env,
      git: runGit,
      isAlive: pidAlive,
      makeTempDir: makeTempDirReal,
      now: () => r.clock.now,
      pid: process.pid,
      runStep: runStepInherit,
      say: (line) => {
        r.out.push(`> ${line}\n`);
      },
    },
    style: PLAIN_STYLE,
    write: (text) => {
      r.out.push(text);
    },
  };
}

function output(r: Rig): string {
  return r.out.join('').replace(/\s+/gu, ' ');
}

const install = (r: Rig, repoUsed: Repo, dryRun = false): number =>
  installWith(cli(r, repoUsed.dev), {dryRun, from: null});
const upgrade = (r: Rig, name: string, dryRun = false): number =>
  upgradeWith(cli(r, r.root), {all: false, dryRun, name});
const rollback = (r: Rig, name: string, dryRun = false): number =>
  rollbackWith(cli(r, r.root), {dryRun, name});

function head(r: Rig, dir: string): string {
  return git(r, dir, ['rev-parse', 'HEAD']);
}

function logLines(r: Rig, name: string): Record<string, unknown>[] {
  const path = join(r.data, name, 'installs.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function steps(r: Rig): string[] {
  return existsSync(r.log)
    ? readFileSync(r.log, 'utf8').trim().split('\n')
    : [];
}

function statusOf(r: Rig, name: string): unknown {
  const listing = listInstallsWithStatus({
    now: r.clock.now,
    paths: toolInstallPaths(r.env),
  });
  if (listing.kind !== 'listed') throw new Error(listing.error);
  return listing.installs.find((i) => i.name === name)?.status;
}

const MANAGED = new Set([
  'current',
  'next',
  'prev',
  'swap',
  'installs.jsonl',
  '.tool-install.lock',
]);

/** Every path under `dir` with its type, size, mtime and content hash. */
function snapshot(
  dir: string,
  skipTop: ReadonlySet<string> = new Set(),
  skipGit = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (abs: string, rel: string): void => {
    for (const entry of readdirSync(abs, {withFileTypes: true})) {
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (rel === '' && skipTop.has(entry.name)) continue;
      // A fetch writes inside .git (FETCH_HEAD, the tracking ref): expected.
      if (skipGit && entry.name === '.git') continue;
      const full = join(abs, entry.name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        out[relPath] = `link:${readlinkSync(full)}`;
      } else if (stat.isDirectory()) {
        out[relPath] = 'dir';
        walk(full, relPath);
      } else {
        const hash = createHash('sha1')
          .update(readFileSync(full))
          .digest('hex');
        out[relPath] = `file:${stat.size}:${stat.mtimeMs}:${hash}`;
      }
    }
  };
  walk(dir, '');
  return out;
}

// ─── install ─────────────────────────────────────────────────────────────────

describe('tool install (D4)', () => {
  test('first install: clone, marker, exclude, setup then check in next/, swap, log, record', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const current = join(r.data, 'demo', 'current');
    const sha = head(r, demo.dev);
    expect(head(r, current)).toBe(sha);
    const marker = JSON.parse(
      readFileSync(join(current, '.installed.json'), 'utf8'),
    ) as {sha: string};
    expect(marker.sha).toBe(sha);
    expect(
      readFileSync(join(current, '.git', 'info', 'exclude'), 'utf8'),
    ).toContain('/.installed.json');
    expect(git(r, current, ['status', '--porcelain'])).toBe('');
    expect(steps(r)).toEqual([
      `setup ${join(r.data, 'demo', 'next')}`,
      `check ${join(r.data, 'demo', 'next')}`,
    ]);
    expect(existsSync(join(r.data, 'demo', 'next'))).toBe(false);
    expect(existsSync(join(r.data, 'demo', 'prev'))).toBe(false);
    expect(existsSync(join(r.data, 'demo', '.tool-install.lock'))).toBe(false);
    const lines = logLines(r, 'demo');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      action: 'install',
      branch: 'main',
      previousSha: null,
      remote: demo.remote,
      sha,
    });
    expect(typeof lines[0]?.at).toBe('string');
    const rec = readToolInstallRecord(join(r.recordDir, 'demo.json'));
    expect(rec.kind === 'read' && rec.record).toMatchObject({
      behind: 0,
      dirty: false,
      headSha: sha,
      remoteSha: sha,
      result: 'checked',
    });
    expect(statusOf(r, 'demo')).toEqual({kind: 'current'});
    expect(output(r)).toContain(`demo: installed ${sha.slice(0, 7)}`);
  });

  test('install into a folder that already holds other data: every other file survives, byte for byte', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    const toolDir = join(r.data, 'demo');
    mkdirSync(join(toolDir, 'sub'), {recursive: true});
    writeFileSync(join(toolDir, 'samples.jsonl'), '{"a":1}\n{"a":2}\n');
    writeFileSync(join(toolDir, 'sub', 'keep.txt'), 'keep me\n');
    writeFileSync(join(toolDir, '.hidden'), 'x');
    const before = snapshot(toolDir, MANAGED);
    expect(install(r, demo)).toBe(0);
    expect(snapshot(toolDir, MANAGED)).toEqual(before);
    commit(r, demo, 2);
    expect(upgrade(r, 'demo')).toBe(0);
    expect(snapshot(toolDir, MANAGED)).toEqual(before);
    expect(rollback(r, 'demo')).toBe(0);
    expect(snapshot(toolDir, MANAGED)).toEqual(before);
    setBlock(r, demo, {check: [['sh', '-c', 'exit 3']], name: 'demo'});
    expect(rollback(r, 'demo')).toBe(0);
    expect(upgrade(r, 'demo')).toBe(1);
    expect(snapshot(toolDir, MANAGED)).toEqual(before);
    expect(readdirSync(toolDir).sort()).toEqual([
      '.hidden',
      'current',
      'installs.jsonl',
      'next',
      'prev',
      'samples.jsonl',
      'sub',
    ]);
  });

  test('refused when the dev repo has commits origin lacks: push first', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    commit(r, demo, 1, false);
    expect(install(r, demo)).toBe(2);
    expect(output(r)).toContain('push first');
    expect(existsSync(join(r.data, 'demo'))).toBe(false);
  });

  test('a repo without the block is refused with the block to add; a bad block is refused', () => {
    const r = rig();
    const bare = repo(r, 'bare', null);
    expect(install(r, bare)).toBe(2);
    expect(output(r)).toContain('"local-install": {');
    expect(existsSync(r.data)).toBe(false);
    const bad = repo(r, 'bad', {name: '../escape'});
    expect(install(r, bad)).toBe(2);
    expect(existsSync(r.data)).toBe(false);
  });

  test('install again on the same remote behaves as an upgrade; a different remote is refused', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const first = head(r, join(r.data, 'demo', 'current'));
    commit(r, demo, 1);
    expect(install(r, demo)).toBe(0);
    expect(output(r)).toContain('behaves as an upgrade');
    expect(head(r, join(r.data, 'demo', 'current'))).toBe(head(r, demo.dev));
    expect(logLines(r, 'demo')[1]).toMatchObject({
      action: 'install',
      previousSha: first,
    });
    const other = repo(r, 'other', {name: 'demo', setup: OK_SETUP});
    const before = snapshot(join(r.data, 'demo'));
    expect(install(r, other)).toBe(2);
    expect(output(r)).toContain('a different remote is refused');
    expect(snapshot(join(r.data, 'demo'))).toEqual(before);
  });

  test('--from a git path installs without a dev repo; the name comes from the block', () => {
    const r = rig();
    const demo = repo(r, 'demo', {name: 'fromdemo', setup: OK_SETUP});
    expect(
      installWith(cli(r, r.root), {dryRun: false, from: demo.remote}),
    ).toBe(0);
    expect(head(r, join(r.data, 'fromdemo', 'current'))).toBe(
      head(r, demo.dev),
    );
    expect(logLines(r, 'fromdemo')[0]).toMatchObject({
      action: 'install',
      remote: demo.remote,
    });
  });
});

// ─── upgrade ─────────────────────────────────────────────────────────────────

describe('tool upgrade (D4)', () => {
  test('after two new commits: the new commit is current, the old one prev, logged with previousSha', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const old = head(r, join(r.data, 'demo', 'current'));
    commit(r, demo, 2);
    expect(upgrade(r, 'demo')).toBe(0);
    const now = head(r, demo.dev);
    expect(head(r, join(r.data, 'demo', 'current'))).toBe(now);
    expect(head(r, join(r.data, 'demo', 'prev'))).toBe(old);
    expect(logLines(r, 'demo')[1]).toMatchObject({
      action: 'upgrade',
      previousSha: old,
      sha: now,
    });
    expect(statusOf(r, 'demo')).toEqual({kind: 'current'});
  });

  test('a no-op when already at origin/<branch>: nothing moves, nothing is logged', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const before = snapshot(join(r.data, 'demo'), new Set(), true);
    expect(upgrade(r, 'demo')).toBe(0);
    expect(output(r)).toContain(`already at ${head(r, demo.dev)}`);
    expect(snapshot(join(r.data, 'demo'), new Set(), true)).toEqual(before);
  });

  test('refused when current/ has uncommitted changes, or commits its remote lacks', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const current = join(r.data, 'demo', 'current');
    commit(r, demo, 1);
    // A tracked file, so the edit can be committed below.
    const tracked = join(current, 'justin-sdk.config.json');
    writeFileSync(tracked, `${readFileSync(tracked, 'utf8')}\n`);
    const edited = readFileSync(tracked, 'utf8');
    expect(upgrade(r, 'demo')).toBe(2);
    expect(output(r)).toContain('uncommitted changes');
    expect(readFileSync(tracked, 'utf8')).toBe(edited);
    expect(existsSync(join(r.data, 'demo', 'next'))).toBe(false);
    git(r, current, ['commit', '--quiet', '-am', 'local edit']);
    r.out.length = 0;
    expect(upgrade(r, 'demo')).toBe(2);
    expect(output(r)).toContain('1 commit(s) its remote lacks');
    expect(git(r, current, ['log', '-1', '--format=%s'])).toBe('local edit');
    expect(logLines(r, 'demo')).toHaveLength(1);
  });

  test('a failed setup or a failed check leaves current/ untouched, next/ in place, and nothing logged', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const current = join(r.data, 'demo', 'current');
    const installed = head(r, current);
    setBlock(r, demo, {
      check: OK_CHECK,
      name: 'demo',
      setup: [['sh', '-c', 'exit 7']],
    });
    expect(upgrade(r, 'demo')).toBe(1);
    expect(output(r)).toContain('exited 7');
    expect(output(r)).toContain('current: unchanged');
    expect(head(r, current)).toBe(installed);
    expect(existsSync(join(r.data, 'demo', 'next', '.git'))).toBe(true);
    expect(logLines(r, 'demo')).toHaveLength(1);

    setBlock(r, demo, {
      check: [['sh', '-c', 'exit 3']],
      name: 'demo',
      setup: OK_SETUP,
    });
    r.out.length = 0;
    expect(upgrade(r, 'demo')).toBe(1);
    expect(output(r)).toContain('check `sh -c "exit 3"` exited 3');
    expect(output(r)).toContain(
      `next: left for inspection at ${join(r.data, 'demo', 'next')}`,
    );
    expect(head(r, current)).toBe(installed);
    expect(head(r, join(r.data, 'demo', 'next'))).toBe(head(r, demo.dev));
    expect(existsSync(join(r.data, 'demo', 'prev'))).toBe(false);
    expect(logLines(r, 'demo')).toHaveLength(1);
  });

  test('a prev/ without .git is refused and left alone', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const prev = join(r.data, 'demo', 'prev');
    mkdirSync(prev);
    writeFileSync(join(prev, 'precious.txt'), 'mine\n');
    commit(r, demo, 1);
    const installed = head(r, join(r.data, 'demo', 'current'));
    expect(upgrade(r, 'demo')).toBe(2);
    expect(output(r)).toContain(`${prev} is not a git clone`);
    expect(readFileSync(join(prev, 'precious.txt'), 'utf8')).toBe('mine\n');
    expect(head(r, join(r.data, 'demo', 'current'))).toBe(installed);
    expect(existsSync(join(r.data, 'demo', 'next'))).toBe(false);
  });

  test('a current/ that is not an install is refused, and left alone', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    const current = join(r.data, 'demo', 'current');
    mkdirSync(current, {recursive: true});
    writeFileSync(join(current, 'data.txt'), 'not an install\n');
    expect(install(r, demo)).toBe(2);
    expect(output(r)).toContain(`${current} is not an install`);
    expect(readdirSync(join(r.data, 'demo'))).toEqual(['current']);
    expect(readFileSync(join(current, 'data.txt'), 'utf8')).toBe(
      'not an install\n',
    );
    expect(upgrade(r, 'demo')).toBe(2);
  });

  test('the lock: a live holder refuses, a dead one is replaced, and a run leaves none', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const lock = join(r.data, 'demo', '.tool-install.lock');
    expect(existsSync(lock)).toBe(false);
    commit(r, demo, 1);
    writeFileSync(
      lock,
      JSON.stringify({pid: process.pid, startedAt: T0.toISOString()}),
    );
    const installed = head(r, join(r.data, 'demo', 'current'));
    expect(upgrade(r, 'demo')).toBe(2);
    expect(output(r)).toContain('is running');
    expect(head(r, join(r.data, 'demo', 'current'))).toBe(installed);
    const dead = spawnSync('/usr/bin/true').pid;
    writeFileSync(
      lock,
      JSON.stringify({pid: dead, startedAt: T0.toISOString()}),
    );
    expect(upgrade(r, 'demo')).toBe(0);
    expect(head(r, join(r.data, 'demo', 'current'))).toBe(head(r, demo.dev));
    expect(existsSync(lock)).toBe(false);
  });

  test('--all upgrades each install, goes on after a failure, and exits 1', () => {
    const r = rig();
    const good = repo(r, 'good');
    const bad = repo(r, 'bad');
    expect(install(r, good)).toBe(0);
    expect(install(r, bad)).toBe(0);
    const badInstalled = head(r, join(r.data, 'bad', 'current'));
    setBlock(r, bad, {check: [['sh', '-c', 'exit 4']], name: 'bad'});
    commit(r, good, 1);
    expect(
      upgradeWith(cli(r, r.root), {all: true, dryRun: false, name: null}),
    ).toBe(1);
    expect(head(r, join(r.data, 'good', 'current'))).toBe(head(r, good.dev));
    expect(head(r, join(r.data, 'bad', 'current'))).toBe(badInstalled);
    expect(existsSync(join(r.data, 'bad', 'prev'))).toBe(false);
    expect(output(r)).toContain('bad: failed');
    expect(output(r)).toContain('good: upgraded to');
    expect(
      upgradeWith(cli(r, r.root), {all: true, dryRun: false, name: 'good'}),
    ).toBe(2);
  });
});

// ─── rollback and --dry-run ──────────────────────────────────────────────────

describe('tool rollback and --dry-run', () => {
  test('rollback swaps prev/ and current/, logs it, rewrites the record; again goes back', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    const old = head(r, join(r.data, 'demo', 'current'));
    commit(r, demo, 2);
    expect(upgrade(r, 'demo')).toBe(0);
    const now = head(r, demo.dev);
    expect(rollback(r, 'demo')).toBe(0);
    expect(head(r, join(r.data, 'demo', 'current'))).toBe(old);
    expect(head(r, join(r.data, 'demo', 'prev'))).toBe(now);
    expect(existsSync(join(r.data, 'demo', 'swap'))).toBe(false);
    expect(logLines(r, 'demo')[2]).toMatchObject({
      action: 'rollback',
      previousSha: now,
      sha: old,
    });
    expect(statusOf(r, 'demo')).toMatchObject({behind: 2, kind: 'behind'});
    expect(rollback(r, 'demo')).toBe(0);
    expect(head(r, join(r.data, 'demo', 'current'))).toBe(now);
    expect(head(r, join(r.data, 'demo', 'prev'))).toBe(old);
    expect(statusOf(r, 'demo')).toEqual({kind: 'current'});
  });

  test('rollback with no prev/ is refused', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    expect(install(r, demo)).toBe(0);
    expect(rollback(r, 'demo')).toBe(2);
    expect(output(r)).toContain('nothing to roll back to');
  });

  test('--dry-run changes nothing anywhere: install, upgrade and rollback', () => {
    const r = rig();
    const demo = repo(r, 'demo');
    let before = snapshot(r.root);
    expect(install(r, demo, true)).toBe(0);
    expect(output(r)).toContain('what the install would do');
    expect(snapshot(r.root)).toEqual(before);
    expect(install(r, demo)).toBe(0);
    commit(r, demo, 2);
    expect(upgrade(r, 'demo')).toBe(0);
    commit(r, demo, 1);
    before = snapshot(r.root);
    r.out.length = 0;
    expect(upgrade(r, 'demo', true)).toBe(0);
    expect(output(r)).toContain(
      `target: main of ${demo.remote}, at ${head(r, demo.dev).slice(0, 7)}`,
    );
    expect(rollback(r, 'demo', true)).toBe(0);
    expect(output(r)).toContain('what the rollback would do');
    expect(snapshot(r.root)).toEqual(before);
    writeFileSync(join(r.data, 'demo', 'current', 'file-1.txt'), 'edited\n');
    before = snapshot(r.root);
    expect(upgrade(r, 'demo', true)).toBe(2);
    expect(output(r)).toContain('would be refused');
    expect(snapshot(r.root)).toEqual(before);
  });
});

// ─── the block ───────────────────────────────────────────────────────────────

describe('componentConfig["local-install"] (D3)', () => {
  const parse = (block: unknown) =>
    parseLocalInstallConfig(
      JSON.stringify({componentConfig: {'local-install': block}}),
      'test',
    );

  test('defaults: branch main, no setup, no check, name from the remote', () => {
    expect(parse({})).toMatchObject({
      block: {branch: 'main', check: [], name: null, setup: []},
      status: 'ok',
    });
    expect(nameFromRemoteUrl('git@github.com:me/tool.git')).toBe('tool');
    expect(
      nameFromRemoteUrl('https://github.com/justinhaaheim/ynab-mcp-deluxe'),
    ).toBe('ynab-mcp-deluxe');
    expect(nameFromRemoteUrl('/tmp/x/remote.git/')).toBe('remote');
    expect(nameFromRemoteUrl('/tmp/x/..')).toBeNull();
  });

  test('unsafe names and branches, empty commands and unknown keys are invalid', () => {
    for (const bad of [
      {name: '..'},
      {name: 'a/b'},
      {name: '.hidden'},
      {branch: '--upload-pack=x'},
      {branch: 'a..b'},
      {setup: [['']]},
      {setup: [[]]},
      {check: 'bun test'},
      {setpu: [['bun', 'install']]},
    ]) {
      expect(parse(bad).status).toBe('invalid');
    }
    expect(parseLocalInstallConfig('{}', 'test').status).toBe('absent');
    expect(parseLocalInstallConfig('{', 'test').status).toBe('unreadable');
  });
});
