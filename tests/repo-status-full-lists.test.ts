/**
 * The three additive `buildReport` options the sections of `status` read
 * (home-base-5igc3.113.1, design D7 of home-base-5igc3.113), and the
 * GIT_OPTIONAL_LOCKS=0 every repo-status `git status` now runs with.
 *
 *   - `keepChangedFiles`: every row carries its changed-file list.
 *   - `allUncommittedPaths`: a worktree state carries every uncommitted path,
 *     both sides of a rename, not only five samples.
 *   - `allPrs`: a row carries every PR of its head branch, and the report every
 *     open or draft PR, including PRs whose head has no row.
 *
 * Each option is ABSENT from the object when off, which is what keeps the
 * default `repo-status status --json` byte-identical.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {buildReport, type RepoStatusReport} from '../src/repo-status/report';
import {
  parsePorcelainZ,
  readWorktreeState,
} from '../src/repo-status/worktree-state';
import {createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function track(sb: Sandbox): Sandbox {
  sandboxes.push(sb);
  return sb;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {...process.env, GIT_OPTIONAL_LOCKS: '0'},
    stdio: 'pipe',
  }).trim();
}

function init(path: string): string {
  mkdirSync(path, {recursive: true});
  git(path, ['init', '-q', '-b', 'main']);
  git(path, ['config', 'user.email', 'test@example.com']);
  git(path, ['config', 'user.name', 'Test']);
  return path;
}

function commit(repo: string, file: string, body: string, msg: string): void {
  mkdirSync(join(repo, file, '..'), {recursive: true});
  writeFileSync(join(repo, file), body);
  git(repo, ['add', '--', file]);
  git(repo, ['commit', '-q', '-m', msg]);
}

function report(
  repo: string,
  over: Partial<Parameters<typeof buildReport>[0]> = {},
): RepoStatusReport {
  const built = buildReport({
    content: false,
    cwd: repo,
    mergePreview: false,
    overlaps: false,
    prs: false,
    sinceDays: null,
    submodules: false,
    ...over,
  });
  if (built == null) throw new Error('expected a report');
  return built;
}

/** A repo with one unmerged branch touching two files and one merged branch. */
function branchRepo(): string {
  const sb = track(createSandbox());
  const repo = init(join(sb.path, 'work'));
  commit(repo, 'README.md', 'x\n', 'initial');
  git(repo, ['branch', 'done']);
  git(repo, ['checkout', '-q', '-b', 'feature']);
  commit(repo, 'src/rules/prime-directive.md', 'pd\n', 'rule');
  commit(repo, 'a.txt', 'a\n', 'a');
  git(repo, ['checkout', '-q', 'main']);
  return repo;
}

/** A `gh` on PATH that prints `json`, or fails like gh does when `json` is null. */
function fakeGh(json: string | null): void {
  const sb = track(createSandbox());
  const bin = join(sb.path, 'bin');
  mkdirSync(bin, {recursive: true});
  const out = join(sb.path, 'prs.json');
  writeFileSync(out, json ?? '');
  const script =
    json == null
      ? '#!/bin/sh\necho "x509: certificate signed by unknown authority" >&2\nexit 1\n'
      : `#!/bin/sh\ncat '${out}'\n`;
  writeFileSync(join(bin, 'gh'), script);
  chmodSync(join(bin, 'gh'), 0o755);
  process.env.PATH = `${bin}:${savedPath ?? ''}`;
}

const PRS = JSON.stringify([
  {
    baseRefName: 'main',
    headRefName: 'feature',
    isDraft: false,
    mergedAt: '2026-12-01T00:00:00Z',
    number: 3,
    state: 'MERGED',
    title: 'Old merged attempt',
    url: 'https://github.com/o/r/pull/3',
  },
  {
    baseRefName: 'main',
    headRefName: 'feature',
    isDraft: true,
    mergedAt: null,
    number: 5,
    state: 'OPEN',
    title: 'Second attempt',
    url: 'https://github.com/o/r/pull/5',
  },
  {
    baseRefName: 'feature',
    headRefName: 'gone-from-this-clone',
    isDraft: false,
    mergedAt: null,
    number: 9,
    state: 'OPEN',
    title: 'Stacked on feature',
    url: 'https://github.com/o/r/pull/9',
  },
]);

describe('keepChangedFiles', () => {
  test('every row carries its changed-file list; a merged row an empty one', () => {
    const repo = branchRepo();
    const rows = report(repo, {keepChangedFiles: true}).branches ?? [];
    const feature = rows.find((r) => r.name === 'feature');
    expect([...(feature?.changedFiles ?? [])].sort()).toEqual([
      'a.txt',
      'src/rules/prime-directive.md',
    ]);
    expect(feature?.changedFileCount).toBe(2);
    expect(rows.find((r) => r.name === 'done')?.changedFiles).toEqual([]);
  });

  test('off, no row has the key (the default object is unchanged)', () => {
    const repo = branchRepo();
    for (const row of report(repo).branches ?? []) {
      expect('changedFiles' in row).toBe(false);
    }
  });
});

describe('allUncommittedPaths', () => {
  function dirtyRepo(): string {
    const sb = track(createSandbox());
    const repo = init(join(sb.path, 'work'));
    commit(repo, 'old-name.md', 'keep\n', 'initial');
    git(repo, ['mv', 'old-name.md', 'new-name.md']);
    for (let i = 0; i < 7; i += 1) {
      writeFileSync(join(repo, `untracked ${i}.txt`), `${i}\n`);
    }
    return repo;
  }

  test('every path, unquoted, and both sides of a rename', () => {
    const repo = dirtyRepo();
    const state = readWorktreeState(repo, {allPaths: true});
    expect(state.changedPaths).toBe(8);
    expect(state.paths).toContain('old-name.md');
    expect(state.paths).toContain('new-name.md');
    expect(state.paths).toContain('untracked 6.txt');
    expect(state.paths).toHaveLength(9);
    expect(state.samplePaths).toHaveLength(5);
    expect(state.samplePaths).toContain('old-name.md -> new-name.md');
  });

  test('flows through buildReport to the worktree states', () => {
    const repo = dirtyRepo();
    const built = report(repo, {allUncommittedPaths: true});
    expect(built.repo.here?.state?.paths).toHaveLength(9);
  });

  test('off, the state has no paths key and the samples are as before', () => {
    const repo = dirtyRepo();
    const state = readWorktreeState(repo);
    expect('paths' in state).toBe(false);
    expect(state.samplePaths).toContain('old-name.md -> new-name.md');
    expect(state.samplePaths).toContain('"untracked 0.txt"');
  });

  test('a failed read is null, never an empty list', () => {
    const sb = track(createSandbox());
    const state = readWorktreeState(join(sb.path, 'missing'), {allPaths: true});
    expect(state.paths).toBeNull();
    expect(state.dirty).toBeNull();
  });

  test('parsePorcelainZ reads a copy and a plain entry', () => {
    expect(parsePorcelainZ('C  b.md\0a.md\0?? c.md\0')).toEqual([
      {paths: ['a.md', 'b.md'], sample: 'a.md -> b.md'},
      {paths: ['c.md'], sample: 'c.md'},
    ]);
  });
});

describe('allPrs', () => {
  test('a row carries every PR of its head; the report every open one', () => {
    const repo = branchRepo();
    fakeGh(PRS);
    const built = report(repo, {allPrs: true, prs: true});
    const feature = built.branches?.find((r) => r.name === 'feature');
    // The ranked pick is unchanged: MERGED first, which dispositions rely on.
    expect(feature?.pr?.number).toBe(3);
    expect(feature?.prs?.map((p) => [p.number, p.isDraft, p.title])).toEqual([
      [5, true, 'Second attempt'],
      [3, false, 'Old merged attempt'],
    ]);
    expect(built.branches?.find((r) => r.name === 'done')?.prs).toEqual([]);
    expect(built.openPrs?.prs.map((p) => [p.number, p.headRefName])).toEqual([
      [9, 'gone-from-this-clone'],
      [5, 'feature'],
    ]);
    expect(built.openPrs?.indexCount).toBe(3);
    expect(built.openPrs?.indexLimit).toBe(300);
  });

  test('gh failing gives null lists ("not checked"), never empty ones', () => {
    const repo = branchRepo();
    fakeGh(null);
    const built = report(repo, {allPrs: true, prs: true});
    expect(built.enrichments.prs).toBe(false);
    expect(built.enrichments.prsUnavailableReason).toContain('TLS');
    expect(built.branches?.find((r) => r.name === 'feature')?.prs).toBeNull();
    expect(built.openPrs).toBeNull();
  });

  test('off, neither key exists', () => {
    const repo = branchRepo();
    fakeGh(PRS);
    const built = report(repo, {prs: true});
    expect('openPrs' in built).toBe(false);
    for (const row of built.branches ?? []) expect('prs' in row).toBe(false);
  });
});

describe('GIT_OPTIONAL_LOCKS=0 on every git status', () => {
  test('reading a checkout whose file stat changed leaves its index bytes alone', () => {
    const sb = track(createSandbox());
    const repo = init(join(sb.path, 'work'));
    commit(repo, 'tracked.txt', 'same\n', 'initial');
    // Same content, new mtime: a plain `git status` refreshes the stat cache
    // and rewrites .git/index. That write is what must not happen.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(repo, 'tracked.txt'), later, later);
    const index = join(repo, '.git', 'index');
    const before = readFileSync(index);
    const state = readWorktreeState(repo, {allPaths: true});
    expect(state.dirty).toBe(false);
    expect(readFileSync(index).equals(before)).toBe(true);
  });
});
