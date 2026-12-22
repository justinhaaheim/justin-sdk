/**
 * repo-status's fast paths answer exactly what the slow paths answer
 * (home-base-5igc3.113.2).
 *
 *   1. `cherryOutput`: `git cherry -v` remembered between runs and carried
 *      forward when main moves, against running `git cherry -v` fresh.
 *   2. Path lookups kept for one report (`withPathLookupMemo`), against the
 *      same proofs with nothing kept.
 *   3. Branch beads read once per commit in `readCheckouts`, against each
 *      checkout read on its own.
 *
 * (A batched `%(ahead-behind)` was tried too and rejected: see
 * `countDivergence` in core.ts.)
 *
 * Every assertion compares the fast path with the slow one on the same
 * commits, so a fast path that returned different numbers fails here.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync, spawnSync} from 'child_process';
import {mkdirSync, rmSync, writeFileSync} from 'fs';
import {join} from 'path';

import {
  newBranchBeadsMemo,
  parseWorktreePorcelain,
  readCheckoutFacts,
  readCheckouts,
} from '../src/repo-status/checkouts';
import {
  cherryOutput,
  resetCherryCacheMemo,
} from '../src/repo-status/cherry-cache';
import {
  proveContentOnBaseline,
  withPathLookupMemo,
} from '../src/repo-status/content';
import {createSandbox, keepObjectsLoose, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
function track(sb: Sandbox): Sandbox {
  sandboxes.push(sb);
  return sb;
}
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
  resetCherryCacheMemo();
});

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: 'pipe',
  }).trim();
}

function initRepo(repo: string): void {
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test']);
  keepObjectsLoose(repo);
  git(repo, ['config', 'commit.gpgsign', 'false']);
}

function commit(repo: string, file: string, content: string, msg: string) {
  writeFileSync(join(repo, file), content);
  git(repo, ['add', file]);
  git(repo, ['commit', '-q', '-m', msg]);
  return git(repo, ['rev-parse', 'HEAD']);
}

describe('the remembered git cherry', () => {
  /** What running git cherry right now prints. */
  function realCherry(repo: string, baseline: string, tip: string): string {
    return execFileSync('git', ['cherry', '-v', baseline, tip], {
      cwd: repo,
      encoding: 'utf-8',
      stdio: 'pipe',
    });
  }

  function setup(sb: Sandbox): {cacheDir: string; repo: string} {
    const repo = join(sb.path, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    commit(repo, 'shared.txt', 'one\ntwo\nthree\n', 'base');
    git(repo, ['checkout', '-q', '-b', 'feature']);
    commit(repo, 'f1.txt', 'f1\n', 'feature one');
    commit(repo, 'shared.txt', 'one\ntwo\nthree\nfour\n', 'feature two');
    commit(repo, 'f3.txt', 'f3\n', 'feature three');
    git(repo, ['checkout', '-q', 'main']);
    commit(repo, 'm.txt', 'm1\n', 'main one');
    return {cacheDir: join(sb.path, 'cache'), repo};
  }

  test('fresh, kept, carried forward and refused all print what git cherry prints', () => {
    const {cacheDir, repo} = setup(track(createSandbox()));
    const opts = {dir: cacheDir, env: {}, minCostMs: 0};
    const tip = git(repo, ['rev-parse', 'feature']);
    const main1 = git(repo, ['rev-parse', 'main']);

    const first = cherryOutput(main1, tip, repo, opts);
    expect(first.source).toBe('git');
    expect(first.output).toBe(realCherry(repo, main1, tip));
    expect(
      (first.output ?? '').split('\n').filter((l) => l.startsWith('+')),
    ).toHaveLength(3);

    // The same two commits again: answered from the kept copy.
    resetCherryCacheMemo();
    const again = cherryOutput(main1, tip, repo, opts);
    expect(again).toEqual({
      output: realCherry(repo, main1, tip),
      source: 'cache',
    });

    // Main gains the patch of "feature two" (cherry-picked) and an unrelated
    // commit: carried forward, and the cherry-picked commit turns to `-`.
    const featureTwo = git(repo, ['rev-parse', 'feature~1']);
    git(repo, ['cherry-pick', featureTwo]);
    commit(repo, 'm.txt', 'm2\n', 'main two');
    const main2 = git(repo, ['rev-parse', 'main']);
    const moved = cherryOutput(main2, tip, repo, opts);
    expect(moved.source).toBe('derived');
    expect(moved.output).toBe(realCherry(repo, main2, tip));
    expect(moved.output).toContain(`- ${featureTwo} feature two`);

    // Main merges the branch's first commit: it leaves the list.
    git(repo, ['merge', '-q', '--no-edit', 'feature~2']);
    const main3 = git(repo, ['rev-parse', 'main']);
    const merged = cherryOutput(main3, tip, repo, opts);
    expect(merged.source).toBe('derived');
    expect(merged.output).toBe(realCherry(repo, main3, tip));
    expect(
      (merged.output ?? '').split('\n').filter((l) => l.length > 0),
    ).toHaveLength(2);

    // Main rewritten sideways: nothing kept can be carried; git runs.
    git(repo, ['checkout', '-q', '-b', 'sideways', main1]);
    commit(repo, 'other.txt', 'o\n', 'sideways');
    const sideways = git(repo, ['rev-parse', 'HEAD']);
    const rewritten = cherryOutput(sideways, tip, repo, opts);
    expect(rewritten).toEqual({
      output: realCherry(repo, sideways, tip),
      source: 'git',
    });
  });

  test('names, the off switch and a damaged file all run git cherry', () => {
    const {cacheDir, repo} = setup(track(createSandbox()));
    const opts = {dir: cacheDir, env: {}, minCostMs: 0};
    const tip = git(repo, ['rev-parse', 'feature']);
    const main1 = git(repo, ['rev-parse', 'main']);
    cherryOutput(main1, tip, repo, opts);

    expect(cherryOutput('main', 'feature', repo, opts)).toEqual({
      output: realCherry(repo, 'main', 'feature'),
      source: 'git',
    });
    expect(
      cherryOutput(main1, tip, repo, {
        ...opts,
        env: {JUSTIN_SDK_CHERRY_CACHE: 'off'},
      }).source,
    ).toBe('git');

    const files = execFileSync('ls', [cacheDir], {encoding: 'utf-8'})
      .split('\n')
      .filter((f) => f.endsWith('.json'));
    expect(files).toHaveLength(1);
    writeFileSync(join(cacheDir, files[0] ?? ''), '{"version": 1, "entr');
    resetCherryCacheMemo();
    expect(cherryOutput(main1, tip, repo, opts)).toEqual({
      output: realCherry(repo, main1, tip),
      source: 'git',
    });
  });

  test('a quick answer is not kept unless asked', () => {
    const {cacheDir, repo} = setup(track(createSandbox()));
    const tip = git(repo, ['rev-parse', 'feature']);
    const main1 = git(repo, ['rev-parse', 'main']);
    const opts = {dir: cacheDir, env: {}, minCostMs: 60_000};
    cherryOutput(main1, tip, repo, opts);
    resetCherryCacheMemo();
    expect(cherryOutput(main1, tip, repo, opts).source).toBe('git');
  });
});

describe('answers kept for one report', () => {
  /**
   * Two branches whose unpatched commits touch the same paths, so the proof
   * asks the baseline the same path lookups twice, plus a deletion and a path
   * main never had.
   */
  function buildProofFixture(sb: Sandbox): string {
    const repo = sb.path;
    initRepo(repo);
    commit(repo, 'shared.txt', 'one\n', 'base');
    commit(repo, 'gone.txt', 'gone\n', 'add gone');
    git(repo, ['checkout', '-q', '-b', 'left']);
    commit(repo, 'shared.txt', 'left\n', 'left edits shared');
    git(repo, ['rm', '-q', 'gone.txt']);
    git(repo, ['commit', '-q', '-m', 'left deletes gone']);
    git(repo, ['checkout', '-q', '-b', 'right', 'main']);
    commit(repo, 'shared.txt', 'right\n', 'right edits shared');
    commit(repo, 'new.txt', 'new\n', 'right adds new');
    git(repo, ['checkout', '-q', 'main']);
    // Main takes "left"'s file contents by hand, so patch-id misses and the
    // per-file comparison runs and finds them identical.
    writeFileSync(join(repo, 'shared.txt'), 'left\n');
    git(repo, ['rm', '-q', 'gone.txt']);
    git(repo, ['commit', '-q', '-am', 'main lands left by hand']);
    return repo;
  }

  test('the content proof is the same with and without the memory', () => {
    const repo = buildProofFixture(track(createSandbox()));
    const pins = (branch: string) => ({
      baseline: git(repo, ['rev-parse', 'main']),
      branch: git(repo, ['rev-parse', branch]),
    });
    const prove = () =>
      ['left', 'right', 'left', 'right'].map((b) =>
        proveContentOnBaseline(b, 'main', repo, pins(b)),
      );
    const plain = prove();
    const remembered = withPathLookupMemo(prove);
    expect(remembered).toEqual(plain);
    // And the proof says what the fixture was built to say.
    expect(plain[0]?.allContentOnBaseline).toBe(true);
    expect(plain[1]?.allContentOnBaseline).toBe(false);
    expect(
      plain[1]?.uniqueCommits.flatMap((c) => c.files.map((f) => f.status)),
    ).toEqual(['differs', 'absent-on-baseline']);
  });

  test('checkouts on one commit share a read and still read as if alone', () => {
    const sb = track(createSandbox());
    const repo = join(sb.path, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    mkdirSync(join(repo, '.beads'));
    const bead = (id: string, status: string) =>
      JSON.stringify({id, priority: 2, status, title: `bead ${id}`});
    writeFileSync(
      join(repo, '.beads', 'issues.jsonl'),
      `${bead('b-1', 'open')}\n`,
    );
    git(repo, ['add', '.beads/issues.jsonl']);
    git(repo, ['commit', '-q', '-m', 'base beads']);
    git(repo, ['checkout', '-q', '-b', 'one']);
    writeFileSync(
      join(repo, '.beads', 'issues.jsonl'),
      `${bead('b-1', 'open')}\n${bead('b-2', 'open')}\n`,
    );
    git(repo, ['commit', '-q', '-am', 'one adds b-2']);
    git(repo, ['branch', 'one-again']);
    git(repo, ['checkout', '-q', '-b', 'two', 'main']);
    writeFileSync(
      join(repo, '.beads', 'issues.jsonl'),
      `${bead('b-1', 'open')}\n${bead('b-3', 'in_progress')}\nnot json\n`,
    );
    git(repo, ['commit', '-q', '-am', 'two adds b-3']);
    git(repo, ['checkout', '-q', 'main']);
    for (const name of ['one', 'one-again', 'two']) {
      git(repo, ['worktree', 'add', '-q', join(sb.path, name), name]);
    }
    const baselineSha = git(repo, ['rev-parse', 'main']);
    const report = readCheckouts(
      repo,
      {name: 'main', sha: baselineSha},
      new Map(),
    );

    // Each checkout read on its own, with nothing shared.
    const baselineBeads = execFileSync(
      'git',
      ['show', `${baselineSha}:.beads/issues.jsonl`],
      {cwd: repo, encoding: 'utf-8'},
    );
    const entries = parseWorktreePorcelain(
      git(repo, ['worktree', 'list', '--porcelain']),
    );
    const alone = entries.map((entry, i) =>
      readCheckoutFacts(
        repo,
        entry,
        i === 0,
        'main',
        baselineBeads,
        new Map(),
        new Map(),
        newBranchBeadsMemo(),
      ),
    );
    expect(report.checkouts).toEqual(alone);
    const byBranch = new Map(
      (report.checkouts ?? []).map((c) => [c.branch, c.branchOnlyBeads]),
    );
    expect(byBranch.get('one')).toEqual({
      beads: [{id: 'b-2', priority: 2, status: 'open', title: 'bead b-2'}],
      kind: 'measured',
    });
    expect(byBranch.get('one-again')).toEqual(byBranch.get('one'));
    expect(byBranch.get('two')).toEqual({
      beads: [
        {id: 'b-3', priority: 2, status: 'in_progress', title: 'bead b-3'},
      ],
      kind: 'measured',
    });
  });
});

describe('a kept cherry answer on a damaged repo', () => {
  test('a lost commit object makes it fail like git cherry, never answer', () => {
    const sb = track(createSandbox());
    const repo = join(sb.path, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    commit(repo, 'a.txt', 'a\n', 'base');
    git(repo, ['checkout', '-q', '-b', 'feature']);
    const mid = commit(repo, 'b.txt', 'b\n', 'feature one');
    commit(repo, 'c.txt', 'c\n', 'feature two');
    git(repo, ['checkout', '-q', 'main']);
    commit(repo, 'a.txt', 'a2\n', 'main two');
    const tip = git(repo, ['rev-parse', 'feature']);
    const baseline = git(repo, ['rev-parse', 'main']);
    const opts = {dir: join(sb.path, 'cache'), env: {}, minCostMs: 0};
    expect(cherryOutput(baseline, tip, repo, opts).output).not.toBeNull();

    rmSync(join(repo, '.git', 'objects', mid.slice(0, 2), mid.slice(2)));
    const fresh = spawnSync('git', ['cherry', '-v', baseline, tip], {
      cwd: repo,
    });
    expect(fresh.status).not.toBe(0);
    expect(cherryOutput(baseline, tip, repo, opts)).toEqual({
      output: null,
      source: 'git',
    });
  });
});
