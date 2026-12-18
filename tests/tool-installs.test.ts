/**
 * `justin-sdk tool list` / `tool fetch` and the tool-installs reader
 * (home-base-5igc3.100.2; parent decisions D1, D2, D5).
 *
 * Real git against a throwaway setup under $TMPDIR: a bare repo is the
 * remote, a clone of it is `<data>/<name>/current` with `.installed.json`,
 * and XDG_DATA_HOME / XDG_STATE_HOME point into the sandbox, so nothing here
 * reads or writes the real ~/.local/share or ~/.local/state. git's global and
 * system config are switched off, so the host's settings cannot change a
 * result. `bun run test:tool-installs:controls` breaks each rule these tests
 * guard and checks that the right test fails.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync, spawnSync} from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import {dirname, join, resolve} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {
  FETCH_RETRY_ATTEMPTS,
  FETCH_RETRY_DELAYS_MS,
  isDirty,
} from '../src/tool-install/fetch';
import {type GitRunner, runGit} from '../src/tool-install/git';
import {fetchWith, listWith, type ToolDeps} from '../src/tool-install/run';
import {
  type CheckedRecord,
  type FailedRecord,
  installStatus,
  listInstallsWithStatus,
  readHeadSha,
  readToolInstallRecord,
  STALE_AFTER_MS,
  toolInstallPaths,
  type ToolInstallRecord,
} from '../src/tool-install/tool-installs';
import {createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

const T0 = new Date('2026-12-18T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

interface Rig {
  clock: {now: Date};
  data: string;
  deps: ToolDeps;
  env: Record<string, string>;
  err: string[];
  /** Runs inside every injected sleep, between retry passes. */
  onSleep: {run: (() => void) | null};
  out: string[];
  recordDir: string;
  remote: string;
  root: string;
  seed: string;
  /** Every wait `tool fetch` asked for, in ms. Nothing really sleeps. */
  sleeps: number[];
}

function git(r: Rig, cwd: string, args: string[]): string {
  return execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf-8',
    env: r.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

let fileCounter = 0;

/** `n` new commits on the remote's main, pushed from the seed clone. */
function commitToRemote(r: Rig, n: number): void {
  for (let i = 0; i < n; i += 1) {
    fileCounter += 1;
    writeFileSync(join(r.seed, `file-${fileCounter}.txt`), `${fileCounter}\n`);
    git(r, r.seed, ['add', '.']);
    git(r, r.seed, ['commit', '--quiet', '-m', `commit ${fileCounter}`]);
  }
  git(r, r.seed, ['push', '--quiet', 'origin', 'main']);
}

function rig(): Rig {
  const sandbox = createSandbox();
  sandboxes.push(sandbox);
  const root = sandbox.path;
  const gitConfig = join(root, 'empty-gitconfig');
  writeFileSync(gitConfig, '');
  const env: Record<string, string> = {
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_AUTHOR_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    HOME: root,
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
  };
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const onSleep: Rig['onSleep'] = {run: null};
  const clock = {now: T0};
  const built: Rig = {
    clock,
    data: join(root, 'data'),
    deps: {
      env,
      git: runGit,
      now: () => clock.now,
      sleep: (ms) => {
        sleeps.push(ms);
        onSleep.run?.();
        return Promise.resolve();
      },
      style: PLAIN_STYLE,
      write: (text) => {
        out.push(text);
      },
      writeError: (text) => {
        err.push(text);
      },
    },
    env,
    err,
    onSleep,
    out,
    recordDir: join(root, 'state', 'justin-sdk', 'tool-installs'),
    remote: join(root, 'remote.git'),
    root,
    seed: join(root, 'seed'),
    sleeps,
  };
  git(built, root, ['init', '--quiet', '--bare', '-b', 'main', built.remote]);
  git(built, root, ['init', '--quiet', '-b', 'main', built.seed]);
  git(built, built.seed, ['remote', 'add', 'origin', built.remote]);
  commitToRemote(built, 1);
  return built;
}

/** Clone the remote into `<data>/<name>/current` and mark it installed (D1). */
function install(r: Rig, name: string): string {
  const currentDir = join(r.data, name, 'current');
  mkdirSync(dirname(currentDir), {recursive: true});
  git(r, r.root, [
    'clone',
    '--quiet',
    '--branch',
    'main',
    r.remote,
    currentDir,
  ]);
  const sha = git(r, currentDir, ['rev-parse', 'HEAD']);
  writeFileSync(
    join(currentDir, '.installed.json'),
    `${JSON.stringify({installedAt: T0.toISOString(), sha}, null, 2)}\n`,
  );
  return currentDir;
}

async function fetchOne(r: Rig, name: string): Promise<number> {
  return await fetchWith(r.deps, {all: false, name});
}

function record(r: Rig, name: string): ToolInstallRecord {
  const read = readToolInstallRecord(join(r.recordDir, `${name}.json`));
  if (read.kind !== 'read') {
    throw new Error(`expected a record, got ${JSON.stringify(read)}`);
  }
  return read.record;
}

function checked(r: Rig, name: string): CheckedRecord {
  const rec = record(r, name);
  if (rec.result !== 'checked') {
    throw new Error(`expected a checked record, got ${JSON.stringify(rec)}`);
  }
  return rec;
}

function statusOf(r: Rig, name: string) {
  const listing = listInstallsWithStatus({
    now: r.clock.now,
    paths: toolInstallPaths(r.env),
  });
  if (listing.kind !== 'listed') throw new Error(listing.error);
  const found = listing.installs.find((i) => i.name === name);
  if (found == null) throw new Error(`${name} not listed`);
  return found.status;
}

// ─── fetch and the record ────────────────────────────────────────────────────

describe('tool fetch writes the record (D5)', () => {
  test('up to date: behind 0, not dirty (.installed.json does not count), reads current', async () => {
    const r = rig();
    const currentDir = install(r, 'demo');
    expect(await fetchOne(r, 'demo')).toBe(0);
    const rec = checked(r, 'demo');
    expect(rec.behind).toBe(0);
    expect(rec.ahead).toBe(0);
    expect(rec.dirty).toBe(false);
    expect(rec.behindSince).toBeNull();
    expect(rec.headSha).toBe(git(r, currentDir, ['rev-parse', 'HEAD']));
    expect(rec.remoteSha).toBe(rec.headSha);
    expect(rec.checkedAt).toBe(T0.toISOString());
    expect(statusOf(r, 'demo')).toEqual({kind: 'current'});
    // The marker really is untracked in the clone, so the filter is what kept
    // dirty false.
    expect(git(r, currentDir, ['status', '--porcelain'])).toBe(
      '?? .installed.json',
    );
  });

  test('behind 2: two commits on the remote, then fetch', async () => {
    const r = rig();
    install(r, 'demo');
    commitToRemote(r, 2);
    expect(await fetchOne(r, 'demo')).toBe(0);
    const rec = checked(r, 'demo');
    expect(rec.behind).toBe(2);
    expect(rec.behindSince).toBe(T0.toISOString());
    expect(statusOf(r, 'demo')).toEqual({
      behind: 2,
      kind: 'behind',
      since: T0.toISOString(),
    });
    expect(r.out.join('')).toContain('behind 2 commits');
  });

  test('behindSince is carried across fetches, across a failed fetch, and reset once the clone catches up', async () => {
    const r = rig();
    const currentDir = install(r, 'demo');
    commitToRemote(r, 1);
    await fetchOne(r, 'demo');
    expect(checked(r, 'demo').behindSince).toBe(T0.toISOString());

    // Same HEAD, still behind: carried.
    r.clock.now = new Date(T0.getTime() + HOUR);
    await fetchOne(r, 'demo');
    expect(checked(r, 'demo').checkedAt).toBe(r.clock.now.toISOString());
    expect(checked(r, 'demo').behindSince).toBe(T0.toISOString());

    // A failed fetch in between keeps the start time.
    git(r, currentDir, ['remote', 'set-url', 'origin', join(r.root, 'gone')]);
    r.clock.now = new Date(T0.getTime() + 2 * HOUR);
    expect(await fetchOne(r, 'demo')).toBe(1);
    const failed = record(r, 'demo') as FailedRecord;
    expect(failed.result).toBe('failed');
    expect(failed.behindSince).toBe(T0.toISOString());
    git(r, currentDir, ['remote', 'set-url', 'origin', r.remote]);
    r.clock.now = new Date(T0.getTime() + 3 * HOUR);
    await fetchOne(r, 'demo');
    expect(checked(r, 'demo').behindSince).toBe(T0.toISOString());

    // The clone catches up: null.
    git(r, currentDir, ['merge', '--quiet', '--ff-only', 'origin/main']);
    r.clock.now = new Date(T0.getTime() + 4 * HOUR);
    await fetchOne(r, 'demo');
    expect(checked(r, 'demo').behind).toBe(0);
    expect(checked(r, 'demo').behindSince).toBeNull();

    // Behind again: a new start time, not the old one.
    commitToRemote(r, 1);
    r.clock.now = new Date(T0.getTime() + 5 * HOUR);
    await fetchOne(r, 'demo');
    expect(checked(r, 'demo').behindSince).toBe(r.clock.now.toISOString());
  });

  test('a dirty install: a changed tracked file sets dirty', async () => {
    const r = rig();
    const currentDir = install(r, 'demo');
    const tracked = git(r, currentDir, ['ls-files']).split('\n')[0] ?? '';
    expect(tracked).toMatch(/^file-\d+\.txt$/u);
    writeFileSync(join(currentDir, tracked), 'edited\n');
    expect(git(r, currentDir, ['status', '--porcelain'])).toContain(
      `M ${tracked}`,
    );
    await fetchOne(r, 'demo');
    expect(checked(r, 'demo').dirty).toBe(true);
    await listWith(r.deps, {json: false});
    expect(r.out.join('')).toContain('local changes:');
  });

  test('isDirty: only the marker is ignored', () => {
    expect(isDirty('')).toBe(false);
    expect(isDirty('?? .installed.json\0')).toBe(false);
    expect(isDirty('?? .installed.json\0?? other\0')).toBe(true);
    expect(isDirty(' M src/a.ts\0')).toBe(true);
  });

  test('an unreachable remote: exit 1, a failed record with the reason, read as unknown, and an older checked record does not survive', async () => {
    const r = rig();
    const currentDir = install(r, 'demo');
    await fetchOne(r, 'demo');
    expect(statusOf(r, 'demo')).toEqual({kind: 'current'});

    git(r, currentDir, [
      'remote',
      'set-url',
      'origin',
      join(r.root, 'does-not-exist'),
    ]);
    r.clock.now = new Date(T0.getTime() + 60 * 1000);
    expect(await fetchOne(r, 'demo')).toBe(1);
    const rec = record(r, 'demo');
    expect(rec.result).toBe('failed');
    expect((rec as FailedRecord).error).toContain('git fetch');
    expect(rec.checkedAt).toBe(r.clock.now.toISOString());
    const status = statusOf(r, 'demo');
    expect(status.kind).toBe('unknown');
    expect(status.kind === 'unknown' && status.why).toContain('failed');
    expect(r.out.join('')).toContain('could not check');
  });

  test('git is run by absolute path: the real CLI never runs a decoy git on its PATH', () => {
    // An EMPTY PATH cannot tell `/usr/bin/git` from a bare `git`: measured on
    // bun 1.4.5, a bare `git` was still found with PATH blank (the lookup
    // falls back to the system default, which holds /usr/bin). So the child's
    // own PATH holds only a `git` that fails: a bare `git` would run it.
    const r = rig();
    install(r, 'demo');
    const decoyBin = join(r.root, 'decoy-bin');
    mkdirSync(decoyBin);
    writeFileSync(
      join(decoyBin, 'git'),
      '#!/bin/sh\necho decoy git >&2\nexit 97\n',
    );
    chmodSync(join(decoyBin, 'git'), 0o755);
    const cli = resolve(import.meta.dirname, '..', 'src', 'cli.ts');
    const child = spawnSync(process.execPath, [cli, 'tool', 'fetch', 'demo'], {
      cwd: r.root,
      encoding: 'utf-8',
      env: {...r.env, JUSTIN_SDK_HEALTH_NOTICES: 'off', PATH: decoyBin},
    });
    expect(`${child.stdout}${child.stderr}`).toContain('up to date');
    expect(child.status).toBe(0);
    expect(checked(r, 'demo').behind).toBe(0);
  });

  test('a git call past its timeout is a failure that says so', () => {
    const r = rig();
    const fake = join(r.root, 'slow-git');
    writeFileSync(fake, '#!/bin/sh\nsleep 5\n');
    chmodSync(fake, 0o755);
    const result = runGit(['fetch'], {
      cwd: r.root,
      env: r.env,
      gitPath: fake,
      timeoutMs: 200,
    });
    expect(result).toEqual({
      error: 'git fetch timed out after 200 ms',
      kind: 'failed',
    });
  });

  test('arguments: neither or both is exit 2, an unknown name is exit 2', async () => {
    const r = rig();
    install(r, 'demo');
    expect(await fetchWith(r.deps, {all: false, name: null})).toBe(2);
    expect(await fetchWith(r.deps, {all: true, name: 'demo'})).toBe(2);
    expect(await fetchOne(r, 'nope')).toBe(2);
    expect(r.err.join('')).toContain('no install named "nope"');
    expect(existsSync(r.recordDir)).toBe(false);
  });

  test('--all fetches every install and exits 1 when one is broken', async () => {
    const r = rig();
    install(r, 'alpha');
    install(r, 'beta');
    expect(await fetchWith(r.deps, {all: true, name: null})).toBe(0);
    expect(checked(r, 'alpha').behind).toBe(0);
    expect(checked(r, 'beta').behind).toBe(0);
    const brokenDir = install(r, 'gamma');
    writeFileSync(join(brokenDir, '.installed.json'), '{not json');
    expect(await fetchWith(r.deps, {all: true, name: null})).toBe(1);
    expect(r.out.join('')).toContain('not fetched');
    expect(existsSync(join(r.recordDir, 'gamma.json'))).toBe(false);
  });
});

// ─── retries (home-base-5igc3.100.7 F4) ─────────────────────────────────────

/**
 * The real git, except that `git fetch` fails its first `failures(cwd)` calls
 * in each folder, each with its own numbered error. Every fetch call is
 * counted per folder in `calls`.
 */
function flakyFetch(
  failures: (cwd: string) => number,
  calls: Map<string, number>,
): GitRunner {
  return (args, options) => {
    if (args[0] !== 'fetch') return runGit(args, options);
    const n = (calls.get(options.cwd) ?? 0) + 1;
    calls.set(options.cwd, n);
    if (n <= failures(options.cwd)) {
      return {
        error: `git fetch exited 128: fatal: fake failure ${n}`,
        kind: 'failed',
      };
    }
    return runGit(args, options);
  };
}

describe('tool fetch retries a failed fetch (F4)', () => {
  test('the policy is claude-usage sample’s: 3 attempts, 10 s then 30 s apart', () => {
    expect(FETCH_RETRY_ATTEMPTS).toBe(3);
    expect(FETCH_RETRY_DELAYS_MS).toEqual([10_000, 30_000]);
  });

  test('a fetch that fails once: exit 0, a checked record, and the report names the failed attempt', async () => {
    const r = rig();
    install(r, 'demo');
    commitToRemote(r, 1);
    const calls = new Map<string, number>();
    r.deps.git = flakyFetch(() => 1, calls);
    expect(await fetchOne(r, 'demo')).toBe(0);
    expect([...calls.values()]).toEqual([2]);
    expect(r.sleeps).toEqual([10_000]);
    const rec = checked(r, 'demo');
    expect(rec.behind).toBe(1);
    expect(rec.behindSince).toBe(T0.toISOString());
    expect(statusOf(r, 'demo')).toEqual({
      behind: 1,
      kind: 'behind',
      since: T0.toISOString(),
    });
    const out = r.out.join('');
    expect(out).toContain('behind 1 commit');
    expect(out).toContain('attempt 1:');
    expect(out).toContain('fake failure 1');
    expect(r.err.join('')).toContain(
      'could not fetch demo; trying again in 10 s (attempt 2 of 3)',
    );
  });

  test('between attempts the record is untouched: an earlier failed attempt writes nothing', async () => {
    const r = rig();
    install(r, 'demo');
    expect(await fetchOne(r, 'demo')).toBe(0);
    const before = readFileSync(join(r.recordDir, 'demo.json'), 'utf-8');
    expect(checked(r, 'demo').checkedAt).toBe(T0.toISOString());

    r.clock.now = new Date(T0.getTime() + HOUR);
    r.deps.git = flakyFetch(() => 2, new Map());
    const seen: string[] = [];
    r.onSleep.run = () => {
      seen.push(readFileSync(join(r.recordDir, 'demo.json'), 'utf-8'));
    };
    expect(await fetchOne(r, 'demo')).toBe(0);
    // Two waits, and at each the file is byte for byte the record of the
    // fetch an hour earlier: neither failed attempt wrote a failed record.
    expect(seen).toEqual([before, before]);
    expect(checked(r, 'demo').checkedAt).toBe(r.clock.now.toISOString());
  });

  test('a fetch that fails three times: exit 1, a failed record naming the last error, waits of 10 s then 30 s', async () => {
    const r = rig();
    install(r, 'demo');
    const calls = new Map<string, number>();
    r.deps.git = flakyFetch(() => 3, calls);
    expect(await fetchOne(r, 'demo')).toBe(1);
    expect([...calls.values()]).toEqual([3]);
    expect(r.sleeps).toEqual([10_000, 30_000]);
    const rec = record(r, 'demo') as FailedRecord;
    expect(rec.result).toBe('failed');
    expect(rec.error).toBe('git fetch exited 128: fatal: fake failure 3');
    expect(statusOf(r, 'demo').kind).toBe('unknown');
    const out = r.out.join('');
    expect(out).toContain('could not check');
    expect(out).toContain('attempt 1:');
    expect(out).toContain('fake failure 1');
    expect(out).toContain('attempt 2:');
    expect(out).toContain('fake failure 2');
    expect(out).toContain('why (attempt 3):');
    expect(out).toContain('written as failed');
    const err = r.err.join('');
    expect(err).toContain('trying again in 10 s (attempt 2 of 3)');
    expect(err).toContain('trying again in 30 s (attempt 3 of 3)');
  });

  test('only the installs whose fetch failed are retried; a broken install is not fetched, so not retried', async () => {
    const r = rig();
    const alpha = install(r, 'alpha');
    const beta = install(r, 'beta');
    const gamma = install(r, 'gamma');
    writeFileSync(join(gamma, '.installed.json'), '{not json');
    const calls = new Map<string, number>();
    r.deps.git = flakyFetch((cwd) => (cwd === beta ? 1 : 0), calls);
    // Exit 1 for gamma, broken; alpha and beta both end checked.
    expect(await fetchWith(r.deps, {all: true, name: null})).toBe(1);
    expect(calls.get(alpha)).toBe(1);
    expect(calls.get(beta)).toBe(2);
    expect(calls.get(gamma)).toBeUndefined();
    expect(r.sleeps).toEqual([10_000]);
    expect(checked(r, 'alpha').behind).toBe(0);
    expect(checked(r, 'beta').behind).toBe(0);
    expect(existsSync(join(r.recordDir, 'gamma.json'))).toBe(false);
    expect(r.err.join('')).toContain('could not fetch beta; trying again');
    expect(r.out.join('')).toContain('not fetched');
  });

  test('a broken install alone: exit 1, no fetch, no wait', async () => {
    const r = rig();
    const gamma = install(r, 'gamma');
    writeFileSync(join(gamma, '.installed.json'), '{not json');
    const calls = new Map<string, number>();
    r.deps.git = flakyFetch(() => 0, calls);
    expect(await fetchWith(r.deps, {all: true, name: null})).toBe(1);
    expect(calls.size).toBe(0);
    expect(r.sleeps).toEqual([]);
    expect(r.err.join('')).not.toContain('trying again');
  });
});

// ─── the reader never says current without a fresh measurement (rule 7) ─────

describe('the reader (rule 7)', () => {
  test('no record: unknown', () => {
    const r = rig();
    install(r, 'demo');
    const status = statusOf(r, 'demo');
    expect(status.kind).toBe('unknown');
    expect(status.kind === 'unknown' && status.why).toContain('never checked');
  });

  test('an unreadable record: unknown', async () => {
    const r = rig();
    install(r, 'demo');
    await fetchOne(r, 'demo');
    writeFileSync(join(r.recordDir, 'demo.json'), '{"version": 1, "name":');
    const status = statusOf(r, 'demo');
    expect(status.kind).toBe('unknown');
    expect(status.kind === 'unknown' && status.why).toContain('cannot be read');
  });

  test('a stale record: current just inside 3 hours, unknown past them', async () => {
    const r = rig();
    install(r, 'demo');
    await fetchOne(r, 'demo');
    r.clock.now = new Date(T0.getTime() + STALE_AFTER_MS - 60 * 1000);
    expect(statusOf(r, 'demo')).toEqual({kind: 'current'});
    r.clock.now = new Date(T0.getTime() + STALE_AFTER_MS + 60 * 1000);
    const status = statusOf(r, 'demo');
    expect(status.kind).toBe('unknown');
    expect(status.kind === 'unknown' && status.why).toContain('3 hours old');
  });

  test('a record dated in the future: unknown', async () => {
    const r = rig();
    install(r, 'demo');
    await fetchOne(r, 'demo');
    r.clock.now = new Date(T0.getTime() - HOUR);
    expect(statusOf(r, 'demo').kind).toBe('unknown');
  });

  test('a HEAD that moved since the check: unknown', async () => {
    const r = rig();
    const currentDir = install(r, 'demo');
    await fetchOne(r, 'demo');
    expect(statusOf(r, 'demo')).toEqual({kind: 'current'});
    writeFileSync(join(currentDir, 'local.txt'), 'local\n');
    git(r, currentDir, ['add', 'local.txt']);
    git(r, currentDir, ['commit', '--quiet', '-m', 'local commit']);
    const status = statusOf(r, 'demo');
    expect(status.kind).toBe('unknown');
    expect(status.kind === 'unknown' && status.why).toContain('HEAD moved');
  });

  test('a record for another install: unknown', async () => {
    const r = rig();
    install(r, 'demo');
    await fetchOne(r, 'demo');
    const rec = readFileSync(join(r.recordDir, 'demo.json'), 'utf8');
    writeFileSync(
      join(r.recordDir, 'demo.json'),
      rec.replace('"name": "demo"', '"name": "other"'),
    );
    expect(statusOf(r, 'demo').kind).toBe('unknown');
  });

  test('installStatus, pure: each unknown input, and an unreadable HEAD', () => {
    const now = T0;
    const sha = 'a'.repeat(40);
    const good: CheckedRecord = {
      ahead: 0,
      behind: 0,
      behindSince: null,
      checkedAt: T0.toISOString(),
      dirty: false,
      headSha: sha,
      name: 'demo',
      remoteSha: sha,
      result: 'checked',
      version: 1,
    };
    const head = {kind: 'read' as const, sha};
    const read = {kind: 'read' as const, path: '/r', record: good};
    expect(installStatus({head, name: 'demo', now, record: read})).toEqual({
      kind: 'current',
    });
    const unknowns = [
      installStatus({
        head,
        name: 'demo',
        now,
        record: {kind: 'absent', path: '/r'},
      }),
      installStatus({
        head,
        name: 'demo',
        now,
        record: {error: 'bad', kind: 'unreadable', path: '/r'},
      }),
      installStatus({
        head,
        name: 'demo',
        now,
        record: {
          kind: 'read',
          path: '/r',
          record: {
            behindSince: null,
            checkedAt: T0.toISOString(),
            error: 'fetch failed',
            headSha: sha,
            name: 'demo',
            result: 'failed',
            version: 1,
          },
        },
      }),
      installStatus({
        head: {error: 'no HEAD', kind: 'unreadable'},
        name: 'demo',
        now,
        record: read,
      }),
    ];
    for (const status of unknowns) expect(status.kind).toBe('unknown');
  });
});

// ─── discovery (D2) ──────────────────────────────────────────────────────────

describe('which folders are installs (D2)', () => {
  test('only a real current/ clone with a marker is an install; a tool data folder, a non-clone and a symlinked current are not listed', () => {
    const r = rig();
    install(r, 'demo');
    // A tool's own data folder (claude-usage keeps samples.jsonl in its own).
    mkdirSync(join(r.data, 'claude-usage'), {recursive: true});
    writeFileSync(join(r.data, 'claude-usage', 'samples.jsonl'), '{}\n');
    // A current/ that is not a clone, holding an .installed.json-like file.
    mkdirSync(join(r.data, 'not-a-clone', 'current'), {recursive: true});
    writeFileSync(
      join(r.data, 'not-a-clone', 'current', 'x.txt'),
      'not an install\n',
    );
    // browser-automation-central's pattern: current -> releases/<tag>, a clone
    // without .installed.json.
    const release = join(r.data, 'bac', 'releases', 'stable-1');
    mkdirSync(dirname(release), {recursive: true});
    git(r, r.root, ['clone', '--quiet', r.remote, release]);
    symlinkSync('releases/stable-1', join(r.data, 'bac', 'current'));
    // A plain file at the top.
    writeFileSync(join(r.data, 'stray.txt'), 'x\n');

    const listing = listInstallsWithStatus({
      now: T0,
      paths: toolInstallPaths(r.env),
    });
    expect(listing.kind).toBe('listed');
    expect(
      listing.kind === 'listed' && listing.installs.map((i) => i.name),
    ).toEqual(['demo']);
  });

  test('a clone with a missing or unparseable marker is listed as broken, read as unknown', () => {
    const r = rig();
    const missing = install(r, 'missing-marker');
    execFileSync('/bin/rm', [join(missing, '.installed.json')]);
    const bad = install(r, 'bad-marker');
    writeFileSync(join(bad, '.installed.json'), '{"installedAt": "x"}');
    const listing = listInstallsWithStatus({
      now: T0,
      paths: toolInstallPaths(r.env),
    });
    if (listing.kind !== 'listed') throw new Error(listing.error);
    expect(listing.installs.map((i) => [i.name, i.kind])).toEqual([
      ['bad-marker', 'broken'],
      ['missing-marker', 'broken'],
    ]);
    for (const entry of listing.installs) {
      expect(entry.status.kind).toBe('unknown');
    }
  });

  test('no data folder: no installs, checked', () => {
    const r = rig();
    const listing = listInstallsWithStatus({
      now: T0,
      paths: toolInstallPaths(r.env),
    });
    expect(listing).toEqual({
      dataDir: r.data,
      installs: [],
      kind: 'listed',
      recordDir: r.recordDir,
    });
  });
});

// ─── HEAD by hand agrees with git ────────────────────────────────────────────

describe('readHeadSha reads HEAD without git', () => {
  test('a fresh clone, after commits, with the branch only in packed-refs, and detached', () => {
    const r = rig();
    const currentDir = install(r, 'demo');
    const viaGit = (): string => git(r, currentDir, ['rev-parse', 'HEAD']);
    expect(readHeadSha(currentDir)).toEqual({kind: 'read', sha: viaGit()});

    commitToRemote(r, 1);
    git(r, currentDir, ['pull', '--quiet', '--ff-only']);
    expect(readHeadSha(currentDir)).toEqual({kind: 'read', sha: viaGit()});

    git(r, currentDir, ['pack-refs', '--all']);
    expect(existsSync(join(currentDir, '.git', 'refs', 'heads', 'main'))).toBe(
      false,
    );
    expect(readHeadSha(currentDir)).toEqual({kind: 'read', sha: viaGit()});

    git(r, currentDir, ['checkout', '--quiet', '--detach', 'HEAD~1']);
    expect(readHeadSha(currentDir)).toEqual({kind: 'read', sha: viaGit()});
  });

  test('no .git: unreadable, never a sha', () => {
    const r = rig();
    expect(readHeadSha(join(r.root, 'nowhere')).kind).toBe('unreadable');
  });
});

// ─── list ────────────────────────────────────────────────────────────────────

describe('tool list', () => {
  test('shows name, remote, branch, commit, status and when it was checked; --json carries the same', async () => {
    const r = rig();
    const currentDir = install(r, 'demo');
    commitToRemote(r, 1);
    await fetchOne(r, 'demo');
    r.out.length = 0;
    expect(await listWith(r.deps, {json: false})).toBe(0);
    const text = r.out.join('');
    const head = git(r, currentDir, ['rev-parse', '--short=7', 'HEAD']);
    for (const piece of [
      'demo',
      `remote:`,
      r.remote,
      'branch:     main',
      `commit:     ${head}`,
      'status:     behind 1 commit',
      'checked:',
    ]) {
      expect(text).toContain(piece);
    }
    r.out.length = 0;
    await listWith(r.deps, {json: true});
    const json = JSON.parse(r.out.join('')) as {
      installs: {
        branch: string;
        name: string;
        remote: string;
        status: unknown;
      }[];
    };
    expect(json.installs.map((i) => [i.name, i.branch, i.remote])).toEqual([
      ['demo', 'main', r.remote],
    ]);
    expect(json.installs[0]?.status).toEqual({
      behind: 1,
      kind: 'behind',
      since: T0.toISOString(),
    });
  });
});

// ─── the reader stays light (the first-prompt hook loads it) ────────────────

/** Bare specifiers statically reachable from `entry` (`import type` skipped). */
function staticImports(entry: string): Set<string> {
  const seen = new Set<string>();
  const bare = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file == null || seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf-8');
    const pattern =
      /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^;'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    for (const match of source.matchAll(pattern)) {
      if (match[1] != null) continue;
      const specifier = match[2];
      if (specifier == null) continue;
      if (!specifier.startsWith('.')) {
        bare.add(specifier);
        continue;
      }
      const base = resolve(dirname(file), specifier);
      queue.push(base.endsWith('.ts') ? base : `${base}.ts`);
    }
  }
  return bare;
}

test('the exported reader imports node fs, path and os only: no zod, no child_process', () => {
  const reader = resolve(
    import.meta.dirname,
    '..',
    'src',
    'tool-install',
    'tool-installs.ts',
  );
  expect([...staticImports(reader)].sort()).toEqual(['fs', 'os', 'path']);
  // Not vacuous: the walker sees child_process where it is imported.
  expect(
    staticImports(
      resolve(import.meta.dirname, '..', 'src', 'tool-install', 'git.ts'),
    ).has('child_process'),
  ).toBe(true);
});
