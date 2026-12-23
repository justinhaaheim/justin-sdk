/**
 * A whole backlog, removed the way it really will be (home-base-qxz04.31.8): one
 * plan with --idle over several repos, the page made from it, and the same
 * `finish --plan --verdicts --limit` call again and again until it removes
 * nothing more. What is gone must be exactly what the page said would go, less
 * what was left alone, each named with its reason.
 */

import type {Verdict} from '../src/worktree-retire/accept';
import type {World} from './worktree-retire-fixtures';

import {afterEach, expect, test} from 'bun:test';
import {existsSync, readdirSync, readFileSync} from 'fs';
import {basename, dirname, join} from 'path';

import {planWorktrees, runPlanCommand} from '../src/worktree-retire/plan';
import {readPlanFile} from '../src/worktree-retire/run';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {cleanWorlds, commit, world} from './worktree-retire-fixtures';
import {
  finish,
  identify,
  io,
  SEAMS,
  switchOn,
} from './worktree-retire-review-fixtures';

/** Ten days on, so everything here is idle. */
const LATER = new Date(Date.now() + 10 * 86_400_000);
const REPOS = {
  app: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'],
  core: ['c1-full-disk', 'c2-gone', 'c3-remote', 'c4'],
  lib: ['l1-junk', 'l2-keep', 'l3-merge', 'l4-changed', 'l5-junk-changed'],
};

afterEach(cleanWorlds);

function make(w: World): Map<string, string> {
  const paths = new Map<string, string>();
  for (const [repo, names] of Object.entries(REPOS)) {
    const root = initRepo(w.sb, `home/Dev/${repo}`, {
      '.gitignore': '.claude/worktrees/\ntmp/\n',
      a: '1\n',
    });
    identify(root);
    for (const name of names) {
      const path = join(root, '.claude/worktrees', name);
      addLinkedWorktree(root, path, name);
      write(path, 'tmp/log.txt', `${name}\n`);
      paths.set(`${repo}/${name}`, path);
    }
  }
  return paths;
}

test('the page and the same call again and again: what is gone is what the page said, less what was left alone', async () => {
  const w = world();
  switchOn(w, undefined, {remove: true});
  const paths = make(w);
  const at = (name: string) => paths.get(name) ?? 'no such worktree';
  const core = join(w.home, 'Dev/core');
  const remote = join(w.sb.path, 'core.git');
  git(w.sb.path, ['clone', '-q', '--bare', core, remote]);
  git(core, ['remote', 'add', 'origin', remote]);
  commit(at('core/c3-remote'), 'work.txt', 'not merged\n');
  git(at('core/c3-remote'), ['push', '-q', 'origin', 'c3-remote']);
  for (const name of ['l1-junk', 'l3-merge', 'l5-junk-changed']) {
    write(at(`lib/${name}`), 'note.md', `a note of ${name}\n`);
  }

  await runPlanCommand(
    {
      candidates: false,
      everyRepo: true,
      idle: true,
      paths: [],
      repo: null,
      seams: {...SEAMS, now: LATER},
    },
    io(w).io,
  );
  const plans = join(w.sb.path, 'state/worktree-retire/plans');
  const planFile = join(plans, readdirSync(plans)[0] ?? '');
  const plan = readPlanFile(planFile);
  if (!plan.ok) throw new Error(plan.error);
  const key = (name: string) =>
    planWorktrees(plan.value).find((one) => one.name === name)?.acceptKey ??
    null;
  const verdicts: Verdict[] = [
    {
      key: key('l1-junk'),
      verdict: 'junk',
      why: 'a stray note',
      worktree: 'lib/l1-junk',
    },
    {key: null, verdict: 'keep', why: 'he wants it', worktree: 'lib/l2-keep'},
    {
      key: key('l3-merge'),
      verdict: 'merge',
      why: 'it is good',
      worktree: 'lib/l3-merge',
    },
    {
      key: key('l5-junk-changed'),
      verdict: 'junk',
      why: 'a stray note',
      worktree: 'lib/l5-junk-changed',
    },
  ];
  const verdictsFile = join(w.sb.path, 'verdicts.json');
  write(w.sb.path, 'verdicts.json', JSON.stringify(verdicts));

  // The page: every worktree in a part before "stays" goes.
  const page = async () => {
    const reportFile = join(w.sb.path, 'page.html');
    const code = await runPlanCommand(
      {
        candidates: false,
        from: planFile,
        paths: [],
        repo: null,
        reportFile,
        verdictsFile,
      },
      io(w).io,
    );
    expect(code).toBe(0);
    return readFileSync(reportFile, 'utf-8');
  };
  const html = await page();
  const names = (text: string) =>
    [...text.matchAll(/data-worktree="([^"]+)"/gu)].map(([, one]) => one ?? '');
  const promised = names(html.split('<h2 id="stays">')[0] ?? '').sort();
  expect(promised).toEqual(
    [...paths.keys()]
      .filter((name) => !['lib/l2-keep', 'lib/l3-merge'].includes(name))
      .sort(),
  );

  // Life goes on between the page and the removal.
  write(at('lib/l4-changed'), 'late.txt', 'late work\n');
  write(at('lib/l5-junk-changed'), 'note.md', 'now it is a plan\n');
  git(core, ['worktree', 'remove', '--force', at('core/c2-gone')]);

  const there = () =>
    [...paths].filter(([, path]) => existsSync(path)).map(([name]) => name);
  const calls: string[] = [];
  let before: number;
  do {
    before = there().length;
    const {text} = await finish(w, {
      limit: 3,
      paths: [],
      planFile,
      seams: {
        freeBytes: (dir) => (dir.includes('-c1-full-disk') ? 0 : 1e12),
        now: LATER,
      },
      verdictsFile,
    });
    calls.push(text);
    expect(before - there().length).toBeLessThanOrEqual(3);
  } while (there().length < before);

  // 9 go, 3 at a time, and the call after them finds nothing more.
  expect(calls).toHaveLength(4);
  const leftAlone = [
    'core/c1-full-disk',
    'core/c2-gone',
    'lib/l4-changed',
    'lib/l5-junk-changed',
  ];
  const last = calls.at(-1) ?? '';
  const gone = [...paths.keys()].filter((name) => !there().includes(name));
  expect(gone.filter((name) => name !== 'core/c2-gone').sort()).toEqual(
    promised.filter((name) => !leftAlone.includes(name)),
  );
  expect(last).toContain('Already removed: 9.');
  for (const [name, reason] of [
    ['c1-full-disk', /only 0 \w+ free/u],
    ['c2-gone', /its folder is gone/u],
    ['l4-changed', /late\.txt/u],
    ['l5-junk-changed', /changed since the plan/u],
  ] as const) {
    expect(last).toContain(`${name}: left alone`);
    const detail = last.split(`\n      ${name}\n`)[1]?.split('\n\n      ')[0];
    expect(`${name}: ${detail ?? 'not named'}`).toMatch(reason);
  }
  // Nothing of the ones that stay was touched.
  expect(readFileSync(join(at('lib/l3-merge'), 'note.md'), 'utf-8')).toBe(
    'a note of l3-merge\n',
  );
  expect(existsSync(at('lib/l2-keep'))).toBe(true);
  // And the page made again tells the same story.
  const after = await page();
  expect(after).toContain('9 worktrees of this list are already removed');
  expect(names(after)).not.toContain('app/a1');
  expect(basename(dirname(planFile))).toBe('plans');
}, 120_000);
