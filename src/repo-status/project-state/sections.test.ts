/**
 * What `repo-status status` reads and prints before the ledger, end to end on
 * the D2 fixture (fixtures.ts), run as a child process exactly as an agent runs
 * it. status.test.ts holds the rules of the command itself. Every [NC-…] tag
 * has a negative control in negative-controls.ts
 * (`bun run test:repo-status:controls`).
 */

import type {RepoState} from './types';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {readFileSync, statSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {
  buildFixture,
  type CliRun,
  type Fixture,
  git,
  runRepoStatus,
  setGh,
  snapshot,
  snapshotAll,
} from './fixtures';

type Facts = RepoState & {fixtureData: string[]};

/** `.facts` of the one object --json prints, or of each in its array. */
function factsOf(run: CliRun): Facts[] {
  const json = JSON.parse(run.stdout) as {facts: Facts} | {facts: Facts}[];
  return [json].flat().map((repo) => repo.facts);
}

function only(run: CliRun): Facts {
  if (run.status !== 0) {
    throw new Error(`exit ${run.status}: ${run.stderr}`);
  }
  const [repo] = factsOf(run);
  if (repo == null) throw new Error('no repo in the output');
  return repo;
}

describe('one run with --about on the fixture', () => {
  let fx: Fixture;
  let before: Record<string, string>;
  let after: Record<string, string>;
  let facts: Facts;
  let text: CliRun;
  let originMainBefore: string;

  beforeAll(() => {
    fx = buildFixture();
    originMainBefore = git(fx.clone, ['rev-parse', 'refs/remotes/origin/main']);
    before = snapshot(fx);
    facts = only(
      runRepoStatus(fx, ['status', '--about', 'HOUSE-style', '--json']),
    );
    text = runRepoStatus(fx, ['status', '--about', 'house-style']);
    after = snapshot(fx);
  });
  afterAll(() => fx.cleanup());

  test('[NC-readonly] writes nothing but refs/remotes/origin/* and FETCH_HEAD', () => {
    expect(after).toEqual(before);
    // The fetch did run: origin's main moved, which is the one write allowed.
    expect(git(fx.clone, ['rev-parse', 'refs/remotes/origin/main'])).not.toBe(
      originMainBefore,
    );
  });

  test('main against origin, after a fresh fetch', () => {
    const repo = facts;
    expect(repo.fetch?.kind).toBe('checked');
    const main = repo.sections.main;
    if (main.kind !== 'checked') throw new Error(JSON.stringify(main));
    expect(main.value.upstream).toMatchObject({
      ahead: 1,
      behind: 1,
      ref: 'origin/main',
    });
    expect(main.value.originAsOf).toBeNull();
  });

  test('every branch with work not on main: local, origin-only, archive/', () => {
    const branches = facts.sections.branches;
    if (branches.kind !== 'checked') throw new Error(JSON.stringify(branches));
    const names = branches.value.listed.map((b) => b.name).sort();
    expect(names).toEqual([
      'archive/local-backup',
      'local-only',
      'origin/archive/old-try',
      'origin/remote-feature',
      'origin/stacked-in-clone',
      'pr-branch',
    ]);
    const pr = branches.value.listed.find((b) => b.name === 'pr-branch');
    expect(pr?.origin).toMatchObject({
      kind: 'differs',
      localOnly: 0,
      originOnly: 1,
    });
    expect(pr?.prs?.map((p) => p.number)).toEqual([7]);
    expect(branches.value.merged).toBe(1);
  });

  test('every open and draft PR, including one whose head is not in this clone', () => {
    const prs = facts.sections.pullRequests;
    if (prs.kind !== 'checked') throw new Error(JSON.stringify(prs));
    expect(
      prs.value.prs.map((p) => [p.number, p.isDraft, p.headInClone]),
    ).toEqual([
      [11, true, true],
      [10, true, false],
      [7, false, true],
    ]);
  });

  test('[NC-stacked-pr] a PR stacked on a branch of this clone shows only its own files, against its base', () => {
    const prs = facts.sections.pullRequests;
    if (prs.kind !== 'checked') throw new Error(JSON.stringify(prs));
    const pr11 = prs.value.prs.find((p) => p.number === 11);
    expect(pr11?.files).toEqual(['docs/stacked-only.md']);
    expect(pr11?.filesAgainst).toEqual({base: 'pr-branch', kind: 'base'});
    // The branch row keeps its footprint against main.
    const branches = facts.sections.branches;
    if (branches.kind !== 'checked') throw new Error('branches');
    const row = branches.value.listed.find(
      (b) => b.name === 'origin/stacked-in-clone',
    );
    expect(row?.changedFiles).toEqual([
      'docs/stacked-only.md',
      'src/rules/house-style.md',
    ]);
    expect(text.stdout).toContain('1 against its base pr-branch');
    // Its own files hold no "house-style": no READ FIRST match by file.
    const match = facts.readFirst.find((i) =>
      i.text.startsWith('Draft PR #11 '),
    );
    expect(match).toBeUndefined();
  });

  test('[NC-about] READ FIRST lists each match by substring, with files and a command', () => {
    const items = facts.readFirst.filter((i) => i.kind === 'match');
    const find = (prefix: string): (typeof items)[number] | undefined =>
      items.find((i) => i.text.startsWith(prefix));
    expect(find('Branch pr-branch ')?.files).toEqual([
      'src/rules/house-style.md',
    ]);
    expect(find('Branch pr-branch ')?.more).toContain(
      'repo-status branch pr-branch --repo',
    );
    expect(find('Branch origin/remote-feature ')?.files).toEqual([
      'docs/house-style-faq.md',
    ]);
    expect(find('Branch origin/archive/old-try ')?.text).toContain('archive');
    expect(find('Branch archive/local-backup ')?.files).toEqual([
      'src/rules/house-style.md',
    ]);
    expect(find('origin/pr-branch holds 1 commit')?.files).toContain(
      'src/rules/house-style-extra.md',
    );
    expect(find('Open PR #7 ')?.files).toContain('src/rules/house-style.md');
    expect(find('Open PR #7 ')?.more).toBe('gh pr view 7 -R owner/fixture');
    expect(find('Draft PR #10 ')?.text).toContain('title contains');
    const wt = find(`Uncommitted changes in ${fx.wtDirty}`);
    expect(wt?.files).toEqual(['src/rules/house-style.md']);
    expect(wt?.more).toBe(`git -C ${fx.wtDirty} status`);
    expect(find('Branch local-only ')).toBeUndefined();
  });

  test('[NC-fixture-header] a fixture variable set: the first line says FIXTURE DATA, and .facts leads with fixtureData', () => {
    const first = text.stdout.split('\n')[0] ?? '';
    expect(first).toStartWith('FIXTURE DATA: this output is not real.');
    expect(first).toContain('PROJECT_STATE_SOURCES_FIXTURE=');
    expect(first).toContain('PROJECT_STATE_DEVICE_FIXTURE=');
    expect(Object.keys(facts)[0]).toBe('fixtureData');
    expect(facts.fixtureData).toHaveLength(2);
  });

  test('[NC-cover-archive] the closing lines count local, remote-only and archive/ branches, and name what was not compared', () => {
    // 6 branches hold work: 2 under archive/ (one only on origin), and 3 only
    // on origin. PR 10's head is not in the clone; origin's main moved.
    const from = text.stdout.slice(
      text.stdout.indexOf('What this command read'),
    );
    expect(
      from
        .slice(0, from.indexOf('\n\n'))
        .split('\n')
        .map((l) => l.trim()),
    ).toEqual([
      'What this command read',
      expect.stringMatching(
        /^origin: +fetched by this command at \d{4}-\d\d-\d\d \d\d:\d\d$/u,
      ) as unknown as string,
      'compared:  with --about: the changed files of 6 unmerged branches (2 archived, 0 older than 90 days, 3 only on a remote; left out: 1 merged) and 2 open PRs; the uncommitted paths of 3 checkouts',
      'matches:   5 branches, 2 open PRs, uncommitted paths in 1 checkout; not compared, so unknown: 1 commit on origin/main that main lacks; the changed files of 1 open PR (#10)',
    ]);
    expect(facts.readFirstCoverage.unknown).toHaveLength(2);
  });

  test('the text prints READ FIRST first, with the files and the commands', () => {
    expect(text.status).toBe(0);
    const out = text.stdout;
    expect(out.indexOf('READ FIRST')).toBeGreaterThan(0);
    expect(out.indexOf('READ FIRST')).toBeLessThan(out.indexOf('MAIN'));
    expect(out).toContain('docs/house-style-faq.md');
    expect(out).toContain('gh pr view 7 -R owner/fixture');
    expect(out).not.toContain('\u001b[');
  });
});

describe('what this command read, end to end', () => {
  test('every source read: nothing else there matches; then gh fails, and the claim is gone', () => {
    const fx = buildFixture();
    try {
      git(fx.clone, ['fetch', '-q', 'origin']);
      git(fx.clone, ['merge', '-q', 'origin/main']);
      setGh(fx, '[]');
      const last = (): string => {
        const run = runRepoStatus(fx, [
          'status',
          '--read-first-only',
          '--about',
          'local.md',
        ]);
        return /^ +matches: +(.*)$/mu.exec(run.stdout)?.[1] ?? run.stdout;
      };
      expect(last()).toBe(
        '1 branch, 0 open PRs, uncommitted paths in 0 checkouts; nothing else there matches',
      );
      setGh(fx, null);
      expect(last()).toBe(
        '1 branch, uncommitted paths in 0 checkouts; not compared, so unknown: the open PRs',
      );
    } finally {
      fx.cleanup();
    }
  });
});

describe('failures are never empty', () => {
  test('[NC-gh] gh unavailable: PULL REQUESTS could not check, every branch "PR not checked"', () => {
    const fx = buildFixture();
    try {
      setGh(fx, null);
      const repo = only(runRepoStatus(fx, ['status', '--json']));
      expect(repo.sections.pullRequests).toMatchObject({kind: 'couldNotCheck'});
      if (repo.sections.pullRequests.kind === 'couldNotCheck') {
        expect(repo.sections.pullRequests.reason).toContain('TLS');
      }
      const branches = repo.sections.branches;
      if (branches.kind !== 'checked')
        throw new Error(JSON.stringify(branches));
      expect(branches.value.listed.length).toBeGreaterThan(0);
      for (const b of branches.value.listed) expect(b.prs).toBeNull();
      const text = runRepoStatus(fx, ['status']).stdout;
      expect(text).toContain('pull requests:  PR not checked');
      expect(text).not.toContain('pull requests:  none');
      expect(text).toContain('PULL REQUESTS');
      expect(text).toContain('Could not check: gh TLS');
    } finally {
      fx.cleanup();
    }
  });

  test('[NC-fetch-fail] a failed fetch: could not check, the last fetch age, "as of"', () => {
    const fx = buildFixture();
    try {
      git(fx.clone, [
        'remote',
        'set-url',
        'origin',
        join(fx.root, 'missing.git'),
      ]);
      const fetchHead = join(fx.clone, '.git', 'FETCH_HEAD');
      const past = new Date('2026-01-02T03:04:05.000Z');
      utimesSync(fetchHead, past, past);
      const bytes = readFileSync(fetchHead);
      const repo = only(runRepoStatus(fx, ['status', '--json']));
      expect(repo.fetch).toMatchObject({
        kind: 'couldNotCheck',
        lastFetch: {at: past.toISOString(), kind: 'fetched'},
        refused: false,
      });
      expect(
        repo.readFirst.some(
          (i) => i.kind === 'fetch' && i.text.includes('as of the last fetch'),
        ),
      ).toBe(true);
      const main = repo.sections.main;
      expect(main.kind === 'checked' ? main.value.originAsOf : null).toContain(
        'as of the last fetch',
      );
      // The failed fetch rewrote FETCH_HEAD (measured); the command put it back,
      // so a later reader does not take the failure for a fresh fetch.
      expect(statSync(fetchHead).mtime.toISOString()).toBe(past.toISOString());
      expect(readFileSync(fetchHead).equals(bytes)).toBe(true);
    } finally {
      fx.cleanup();
    }
  });

  test('[NC-refspec] a non-default origin refspec refuses the fetch', () => {
    const fx = buildFixture();
    try {
      git(fx.clone, [
        'config',
        '--add',
        'remote.origin.fetch',
        '+refs/pull/*:refs/remotes/origin/pr/*',
      ]);
      const originMain = git(fx.clone, [
        'rev-parse',
        'refs/remotes/origin/main',
      ]);
      const repo = only(runRepoStatus(fx, ['status', '--json']));
      expect(repo.fetch).toMatchObject({
        kind: 'couldNotCheck',
        ranAt: null,
        refused: true,
      });
      expect(git(fx.clone, ['rev-parse', 'refs/remotes/origin/main'])).toBe(
        originMain,
      );
    } finally {
      fx.cleanup();
    }
  });

  test('[NC-not-a-repo] a path that is not a repo is could-not-check, exit 1; the others still print', () => {
    const fx = buildFixture();
    try {
      const run = runRepoStatus(fx, ['status', fx.root, fx.clone, '--json']);
      expect(run.status).toBe(1);
      const repos = factsOf(run);
      expect(repos).toHaveLength(2);
      const [bad, good] = repos;
      expect(bad?.fetch).toBeNull();
      if (bad == null) throw new Error('no first repo');
      for (const section of [
        bad.sections.main,
        bad.sections.branches,
        bad.sections.pullRequests,
        bad.sections.worktrees,
      ]) {
        expect(section.kind).toBe('couldNotCheck');
      }
      expect(bad?.readFirst.some((i) => i.kind === 'couldNotCheck')).toBe(true);
      expect(good?.sections.branches.kind).toBe('checked');
    } finally {
      fx.cleanup();
    }
  });

  test('--no-fetch skips the fetch and says so', () => {
    const fx = buildFixture();
    try {
      const repo = only(runRepoStatus(fx, ['status', '--no-fetch', '--json']));
      expect(repo.fetch?.kind).toBe('skipped');
      expect(
        repo.readFirst.some(
          (i) => i.kind === 'fetch' && i.text.includes('--no-fetch'),
        ),
      ).toBe(true);
      expect(repo.readFirst.some((i) => i.kind === 'noAbout')).toBe(true);
    } finally {
      fx.cleanup();
    }
  });
});

describe('the command itself', () => {
  test('--help exits 0 and does nothing else', () => {
    const fx = buildFixture();
    try {
      const before = snapshotAll(fx);
      const run = runRepoStatus(fx, ['status', fx.clone, '--help']);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('READ FIRST');
      expect(run.stdout).not.toContain('FIXTURE DATA');
      expect(snapshotAll(fx)).toEqual(before);
    } finally {
      fx.cleanup();
    }
  });

  test('[NC-load-effect] GIT_OPTIONAL_LOCKS is set by running the command, never by importing it', () => {
    const fx = buildFixture();
    try {
      const script = join(fx.root, 'import-then-run.ts');
      const module = (name: string): string =>
        JSON.stringify(join(import.meta.dir, name));
      writeFileSync(
        script,
        `const locks = () => process.env.GIT_OPTIONAL_LOCKS ?? 'unset';
await import(${module('full-status.ts')});
const {gather} = await import(${module('gather.ts')});
console.log('imported: ' + locks());
await gather({about: [], beadsAt: [], env: {...process.env}, fetch: 'noFetchFlag', ledger: null, repos: [{input: 'x', path: ${JSON.stringify(fx.root)}}]});
console.log('running: ' + locks());
`,
      );
      const run = runRepoStatus(fx, [], {cli: script});
      expect(run.stdout).toBe('imported: unset\nrunning: 0\n');
      expect(run.status).toBe(0);
    } finally {
      fx.cleanup();
    }
  });
});
