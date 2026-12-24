/**
 * What a fresh reviewer found on 2026-12-22 in the way a BACKLOG is removed: a
 * plan, its page, and `finish --plan --verdicts --limit` again and again
 * (home-base-qxz04.31.8, K1 to K10). Each case fails on the code before it. The
 * whole backlog, end to end, is in worktree-retire-backlog.test.ts.
 */

import type {Verdict} from '../src/worktree-retire/accept';
import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {basename, join} from 'path';

import {forgetRemotes, proveBranchSafe} from '../src/repo-status/branch-safety';
import {decide} from '../src/worktree-retire/accept';
import {runLogCommand} from '../src/worktree-retire/finish';
import {writeRecord} from '../src/worktree-retire/record';
import {readPlanFile, runRunCommand} from '../src/worktree-retire/run';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {
  checksOf,
  cleanWorlds,
  commit,
  evidenceOf,
  world,
} from './worktree-retire-fixtures';
import {
  app,
  archiveOff,
  finish,
  heldBy,
  io,
  pageOf,
  planApp,
  planFile,
  recordOf,
  removeIt,
  runCommand as run,
  SEAMS,
  switchOn,
  verdictsFile,
} from './worktree-retire-review-fixtures';

afterEach(cleanWorlds);

function keep(worktree: string): Verdict {
  return {key: null, verdict: 'keep', why: 'a week of work', worktree};
}

describe('K1: a worktree inside another one', () => {
  /** `inner` of this repo in the ignored .claude/worktrees/ of the world's own. */
  function inner(w: World): string {
    const path = join(w.wt, '.claude/worktrees/inner');
    addLinkedWorktree(w.primary, path, 'inner');
    write(path, 'week.txt', 'a week of work\n');
    write(w.wt, '.claude/worktrees/run.log', 'log\n');
    return path;
  }

  test('[NC-inner-key] no key takes the outer one with it', async () => {
    const w = world();
    switchOn(w);
    const path = inner(w);
    const evidence = await evidenceOf(w);
    const holds = evidence.holds.filter((entry) => entry.check === 'C7');
    expect(holds.map((entry) => entry.acceptKey)).toEqual([null]);
    expect(evidence.inside).toEqual(['primary/inner']);
    for (const {acceptKey} of evidence.holds) {
      const {code} = await finish(w, {
        accept: acceptKey == null ? [] : [`primary/done=${acceptKey}`],
      });
      expect(code).toBe(1);
    }
    expect(existsSync(join(path, 'week.txt'))).toBe(true);
  });

  test('[NC-inner-other] nor one of another repo, also when its .git file is gone', async () => {
    const w = world();
    const lib = initRepo(w.sb, 'home/Dev/lib', {a: '1\n'});
    const path = join(w.wt, 'artifacts/libfix');
    addLinkedWorktree(lib, path, 'libfix');
    for (const gone of [false, true]) {
      if (gone) rmSync(join(path, '.git'));
      const evidence = await evidenceOf(w);
      const holds = evidence.holds.filter((entry) => entry.check === 'C7');
      expect(holds.map((entry) => entry.acceptKey)).toEqual([null]);
      expect(evidence.inside).toEqual(['lib/libfix']);
    }
  });

  test('[NC-inner-verdict] a keep or merge verdict on it holds the outer one, whatever the checks say', async () => {
    const w = world();
    const evidence = {...(await evidenceOf(w)), inside: ['lib/libfix']};
    expect(decide(evidence, 'primary/done', []).go).toBe(true);
    for (const verdict of ['keep', 'merge'] as const) {
      const given = {...keep('lib/libfix'), verdict};
      const decision = decide(evidence, 'primary/done', [given]);
      expect(decision.go ? 'it goes' : decision.reasons.join()).toContain(
        'lib/libfix lies inside it',
      );
    }
  });

  test('[NC-inner-keep] so does the keep list of the user config', async () => {
    const w = world();
    inner(w);
    switchOn(w, undefined, {keep: {'primary/inner': 'mine'}});
    expect(await heldBy(w)).toContain(
      '(primary/inner, which lies inside it): mine',
    );
  });
});

describe('K2: the record brings back what it says', () => {
  test('[NC-restore-mode] a change of nothing but the mode comes back', async () => {
    const w = world();
    chmodSync(join(w.wt, 'a.txt'), 0o755);
    const {restore} = await removeIt(w);
    for (const command of restore) run(w, command);
    expect((lstatSync(join(w.wt, 'a.txt')).mode & 0o777).toString(8)).toBe(
      '755',
    );
  });

  test('[NC-restore-head] [NC-restore-staged] what was staged is said not to come back, and the commit has a command of its own', async () => {
    const w = world();
    commit(w.primary, 'c.txt', 'later\n');
    write(w.wt, 'staged.txt', 'staged\n');
    git(w.wt, ['add', 'staged.txt']);
    const record = await removeIt(w);
    expect(record.notBack.join('\n')).toContain('A. staged.txt');
    const other = record.restore.find((line) => line.startsWith('# '));
    expect(other).toContain(`The branch named ${record.head}`);
    // The branch moves on, and the commit it was at is still one command away.
    git(w.primary, ['branch', '-f', 'done', 'main']);
    run(w, other?.split('instead of the line above: ')[1] ?? 'exit 9');
    expect(git(w.wt, ['rev-parse', 'HEAD']).trim()).toBe(record.head);
  });

  test('[NC-restore-cached] [NC-two-lines] a file taken out of the index and still on disk is saved, removed and brought back', async () => {
    const w = world();
    git(w.wt, ['rm', '-q', '--cached', 'a.txt']);
    write(w.wt, 'a.txt', 'mine now\n');
    const {restore} = await removeIt(w);
    for (const command of restore) run(w, command);
    // It is no deletion, so a second restore finds nothing to do.
    run(w, restore.at(-1) ?? 'exit 9');
    expect(
      existsSync(join(w.wt, 'a.txt'))
        ? readFileSync(join(w.wt, 'a.txt'), 'utf-8')
        : 'a.txt is not back',
    ).toBe('mine now\n');
  });
});

describe('K3: the limit counts removals', () => {
  test('[NC-limit] the oldest that never go do not block the ones after them', async () => {
    const w = world();
    const paths = app(w, ['w1', 'w2', 'w3', 'w4', 'w5']);
    const plan = await planApp(w);
    for (const path of paths.slice(0, 2)) write(path, 'late.txt', 'new\n');
    const left = () =>
      paths.filter((path) => existsSync(path)).map((p) => basename(p));
    const call = () => finish(w, {limit: 2, paths: [], planFile: plan});
    const first = await call();
    expect(left()).toEqual(['w1', 'w2', 'w5']);
    expect(first.text).toContain('Not looked at yet: 1 worktree');
    expect(first.code).toBe(1);
    const second = await call();
    expect(left()).toEqual(['w1', 'w2']);
    expect(second.text).toContain('Already removed: 2.');
    expect(second.text).not.toContain('w3: ');
    // Named each time, and no use of the limit.
    expect(second.text).toContain('w1: left alone');
  });

  test('[NC-run-again] run asks for the count of what is left', async () => {
    const w = world();
    app(w, ['w1', 'w2', 'w3']);
    const plan = await planApp(w);
    await finish(w, {limit: 1, paths: [], planFile: plan});
    const captured = io(w);
    let asked = '';
    await runRunCommand(
      {planFile: plan, seams: SEAMS},
      {
        ...captured.io,
        isTty: true,
        prompt: (question) => {
          asked = question;
          return Promise.resolve('no');
        },
      },
    );
    expect(asked).toContain('Type 2 to remove these 2 worktrees');
    expect(captured.text()).toContain('Already removed: 1 of these.');
  });

  test('[NC-gone-unrecorded] one that somebody else removed is named, not counted as removed', async () => {
    const w = world();
    const [path = ''] = app(w, ['w1', 'w2']);
    const plan = await planApp(w);
    git(join(w.home, 'Dev/app'), ['worktree', 'remove', path]);
    const {code, text} = await finish(w, {paths: [], planFile: plan});
    expect(text).toContain('Already removed: 0.');
    expect(text).toContain('w1: left alone');
    expect(code).toBe(1);
  });

  test('[NC-name-removed] a verdict for one that was removed is no unknown name, in finish and on the page', async () => {
    const w = world();
    app(w, ['w1', 'w2']);
    const plan = await planApp(w);
    // Made and removed after the plan, so the plan has not got it.
    const root = join(w.home, 'Dev/app');
    const later = addLinkedWorktree(
      root,
      join(root, '.claude/worktrees/w3'),
      'w3',
    );
    await finish(w, {paths: [later]});
    expect(existsSync(later)).toBe(false);
    const own: Verdict = {...keep('app/w3'), key: '0'.repeat(16)};
    const given = [{...own, verdict: 'junk' as const}];
    const {code, text} = await finish(w, {
      dryRun: true,
      paths: [],
      planFile: plan,
      verdictsFile: verdictsFile(w, given),
    });
    expect(text).not.toContain('refused');
    expect(code).toBe(0);
    expect((await pageOf(w, plan, given)).text).not.toContain('no page');
    const wrong = [keep('app/w9')];
    const refused = await finish(w, {
      paths: [],
      planFile: plan,
      verdictsFile: verdictsFile(w, wrong),
    });
    expect(refused.code).toBe(2);
    expect((await pageOf(w, plan, wrong)).code).toBe(2);
  });
});

describe('K4: one worktree does not stop the others', () => {
  const full = (...names: string[]) => ({
    seams: {
      freeBytes: (dir: string) =>
        names.some((name) => dir.endsWith(`-${name}`)) ? 0 : 1e12,
    },
  });

  test('[NC-broke-on] a save that fails, and a throw, leave theirs alone and the run goes on', async () => {
    const w = world();
    const paths = app(w, ['w1', 'w2', 'w3', 'w4']);
    let saved = 0;
    const {code, text} = await finish(w, {
      paths,
      seams: {
        ...full('w1').seams,
        after: (step) => {
          if (step === 'saved' && (saved += 1) === 2) throw new Error('boom');
        },
      },
    });
    expect(paths.map((path) => existsSync(path))).toEqual([
      ...[true, false, true, false],
    ]);
    expect(text).toMatch(/only 0 \w+ free/u);
    expect(text).toContain('boom');
    expect(code).toBe(1);
  });

  test('[NC-broke-three] three with no removal between them stop the run', async () => {
    const w = world();
    const paths = app(w, ['w1', 'w2', 'w3', 'w4', 'w5']);
    const {code, text} = await finish(w, {
      paths,
      ...full('w1', 'w2', 'w3'),
    });
    expect(paths.every((path) => existsSync(path))).toBe(true);
    expect(text).toContain('it may be the disk');
    expect(text).toContain('2 worktrees not tried');
    expect(code).toBe(1);
  });

  test('[NC-repo-moved] a repo that is not there any more leaves its own alone, however many, and the other repos go on', async () => {
    const w = world();
    const moved = initRepo(w.sb, 'home/Dev/aaa', {a: '1\n'});
    const paths = app(w, ['x1', 'x2']);
    for (const name of ['a1', 'a2', 'a3', 'a4']) {
      addLinkedWorktree(moved, join(moved, '.claude/worktrees', name), name);
    }
    const now = new Date(Date.now() + 10 * 86_400_000);
    const plan = await planApp(w, now);
    // Its four are the oldest of the plan, so they come first.
    const read = readPlanFile(plan);
    if (!read.ok) throw new Error(read.error);
    for (const repo of read.value.repos.filter((r) => r.repoName === 'aaa')) {
      for (const one of repo.worktrees) {
        one.idle = {ok: true, value: {at: '2020-01-01T00:00:00Z', what: 'a'}};
      }
    }
    writeFileSync(plan, JSON.stringify(read.value));
    renameSync(moved, `${moved}-moved`);
    const {code, text} = await finish(w, {
      paths: [],
      planFile: plan,
      seams: {now},
    });
    expect(text).toContain('1 of 6  a1: left alone');
    expect(paths.some((path) => existsSync(path))).toBe(false);
    expect(text).toContain('a4: left alone');
    expect(text).toContain('its repo is not at');
    expect(code).toBe(1);
  });
});

test('K6 [NC-same-name] two worktrees of one name stay when a verdict names them, and the rest goes on', async () => {
  const w = world();
  switchOn(w);
  const other = join(w.sb.path, 'elsewhere/done');
  addLinkedWorktree(w.primary, other, 'done2');
  const free = addLinkedWorktree(
    w.primary,
    join(w.primary, '.claude/worktrees/free'),
    'free',
  );
  write(w.wt, 'note.md', 'a stray note\n');
  const {acceptKey} = await evidenceOf(w);
  const given: Verdict[] = [
    {key: acceptKey, verdict: 'junk', why: 'stray', worktree: 'primary/done'},
  ];
  const plan = await planFile(w);
  const page = await pageOf(w, plan, given);
  expect(page.html).toContain('Two worktrees have the same name: 2');
  const {text} = await finish(w, {
    paths: [],
    planFile: plan,
    verdictsFile: verdictsFile(w, given),
  });
  expect(existsSync(free) ? text : 'removed').toBe('removed');
  expect([existsSync(w.wt), existsSync(other)]).toEqual([true, true]);
});

describe('K7 and K8: the page says what goes', () => {
  /** An accepted worktree with everything a row must name. */
  async function full(w: World): Promise<Verdict> {
    const remote = join(w.sb.path, 'remote.git');
    git(w.sb.path, ['clone', '-q', '--bare', w.primary, remote]);
    git(w.primary, ['remote', 'add', 'origin', remote]);
    commit(w.wt, 'lost.txt', 'lost\n');
    git(w.wt, ['reset', '-q', '--hard', 'HEAD~1']);
    commit(w.wt, 'work.txt', 'not merged\n');
    git(w.wt, ['push', '-q', 'origin', 'done']);
    git(w.primary, [
      ...['worktree', 'lock', '--reason'],
      ...['claude session x (pid 999999 start Tue Dec 22 16:15:30 2026)', w.wt],
    ]);
    switchOn(w, undefined, {
      generated: {primary: ['artifacts/']},
      remove: true,
    });
    write(w.wt, 'artifacts/shot.png', 'png\n');
    const tool = join(w.wt, 'build/tool');
    write(tool, 'main.ts', 'three weeks\n');
    git(tool, ['init', '-q', '-b', 'main']);
    git(tool, ['add', '-A']);
    git(tool, [
      ...['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'],
      ...['commit', '-qm', 'three weeks of work'],
    ]);
    write(w.wt, 'build/run.log', 'log\n');
    const {acceptKey} = await evidenceOf(w);
    return {
      key: acceptKey,
      verdict: 'junk',
      why: 'logs',
      worktree: 'primary/done',
    };
  }

  test('[NC-row-remote] [NC-row-repo] [NC-row-lost] [NC-row-step] every row says what is not merged, what lies inside, what is lost and what is done first', async () => {
    const w = world();
    const verdict = await full(w);
    archiveOff(w);
    const page = await pageOf(w, await planFile(w), [verdict]);
    const row = page.row('primary/done');
    expect(row).toContain('Not merged. Its commits are only on the remote');
    expect(row).toContain('its commits too: build/tool/ is a git repository');
    expect(row).toContain('artifacts/ 1 file');
    expect(row).toContain('build/ ');
    expect(row).toContain('The lock of a Claude session');
    expect(row).toContain('Commits that no branch here has get a name');
    expect(page.html).toContain('<b>Not merged:</b> 1 of the 1');
    expect(page.html).toContain('folders your config calls generated: ');
    expect(page.html).not.toContain(
      '<li>Every branch and every commit. No branch is deleted.</li>',
    );
  });

  test('[NC-dry-run] the dry run of finish names the same', async () => {
    const w = world();
    const verdict = await full(w);
    archiveOff(w);
    const {text} = await finish(w, {
      accept: [`primary/done=${verdict.key ?? ''}`],
      dryRun: true,
    });
    expect(text).toContain('NOT MERGED');
    expect(text).toContain('commits included: build/tool/');
    expect(text).toContain('delete artifacts/ (1 files) unsaved');
  });

  test('[NC-page-removed] [NC-page-gone] a plan partly carried out: what is removed is counted, and what is gone does not go', async () => {
    const w = world();
    const paths = app(w, ['w1', 'w2', 'w3']);
    const plan = await planApp(w);
    expect((await pageOf(w, plan)).html).toContain('Nothing has been deleted');
    await finish(w, {limit: 1, paths: [], planFile: plan});
    git(join(w.home, 'Dev/app'), ['worktree', 'remove', paths[1] ?? '']);
    const {html} = await pageOf(w, plan);
    expect(html).not.toContain('Nothing has been deleted');
    expect(html).toContain('1 worktree of this list is already removed');
    expect(html).toContain('<b>1</b>would go');
    expect(html).toContain('Its folder is not there any more: 1');
    expect(html).not.toContain('data-worktree="app/w1"');
  });
});

describe('K9 and K10: the log', () => {
  async function log(w: World): Promise<{code: number; text: string}> {
    const captured = io(w);
    const code = await runLogCommand({json: false, name: null}, captured.io);
    return {code, text: captured.text().replaceAll(/\s+/gu, ' ')};
  }

  test('[NC-log-gone] "removed" is only said of a run that confirmed it', async () => {
    const w = world();
    switchOn(w);
    await finish(w);
    const {file, record} = recordOf(w, 'done');
    expect((await log(w)).text).toContain('state: removed when');
    // The run was killed before the removal, and somebody moved the folder.
    writeRecord(file, {...record, endedAt: null, state: 'removing'});
    expect((await log(w)).text).toContain(
      'the folder is gone, and this run ended before it could confirm why',
    );
    const now = join(w.sb.path, 'moved');
    git(w.primary, ['worktree', 'add', '-q', now, 'done']);
    expect((await log(w)).text).toContain('Its branch is checked out at');
    writeRecord(file.replace('.json', '-2.json'), {
      ...record,
      startedAt: '2099-01-01T00:00:00.000Z',
    });
    expect((await log(w)).text).toContain(
      'The finish of 2099-01-01T00:00:00.000Z removed it',
    );
  });

  test('[NC-log-name] a worktree called like a record file does not break it', async () => {
    const w = world();
    const paths = app(w, ['v1.json', 'v1']);
    expect((await finish(w, {paths})).code).toBe(0);
    const {code, text} = await log(w);
    expect(text).not.toContain('COULD NOT READ');
    expect(text).not.toContain('ended while it was saving');
    expect(text).toContain('app/v1.json');
    expect(code).toBe(0);
  });
});

describe('K10: git that waits for a remote', () => {
  /** A script in place of ssh: it runs the command here, or hangs. */
  function ssh(w: World): string {
    const path = join(w.sb.path, 'ssh.sh');
    write(
      w.sb.path,
      'ssh.sh',
      `#!/bin/sh\n[ -e ${w.sb.path}/hang ] && sleep 20\nfor last; do :; done\nexec sh -c "$last"\n`,
    );
    chmodSync(path, 0o755);
    return path;
  }
  const prove = (cwd: string, branch: string) => {
    forgetRemotes();
    return proveBranchSafe({
      baselines: [{ref: 'main', sha: git(cwd, ['rev-parse', 'main']).trim()}],
      branch,
      cwd,
      head: git(cwd, ['rev-parse', branch]).trim(),
    });
  };

  test('[NC-ssh-own] the repo’s own core.sshCommand is asked', () => {
    const w = world();
    const remote = join(w.sb.path, 'remote.git');
    git(w.sb.path, ['clone', '-q', '--bare', w.primary, remote]);
    git(w.primary, ['config', 'core.sshCommand', ssh(w)]);
    commit(w.wt, 'work.txt', 'not merged\n');
    git(w.primary, ['push', '-q', remote, 'done']);
    git(w.primary, [
      'remote',
      'add',
      'origin',
      `ssh://git@fake.invalid${remote}`,
    ]);
    expect(prove(w.primary, 'done').detail).toContain('origin has it now');
  });

  test('[NC-time-limit] git cherry in a partial clone whose remote hangs ends, and the answer is unknown', () => {
    const w = world();
    // Main and the branch change one file, so git cherry needs both contents.
    commit(w.primary, 'src/kept.txt', 'main\n');
    commit(w.wt, 'src/kept.txt', 'branch\n');
    const remote = join(w.sb.path, 'remote.git');
    git(w.sb.path, ['clone', '-q', '--bare', w.primary, remote]);
    git(remote, ['config', 'uploadpack.allowFilter', 'true']);
    const partial = join(w.sb.path, 'partial');
    git(w.sb.path, [
      ...['-c', `core.sshCommand=${ssh(w)}`, 'clone', '-q', '--no-checkout'],
      ...['--filter=blob:none', `ssh://git@fake.invalid${remote}`, partial],
    ]);
    git(partial, ['config', 'core.sshCommand', ssh(w)]);
    git(partial, ['branch', '-q', '--no-track', 'done', 'origin/done']);
    write(w.sb.path, 'hang', '');
    process.env.JUSTIN_SDK_GIT_TIME_LIMIT_MS = '700';
    try {
      const started = Date.now();
      expect(prove(partial, 'done').answer).toBe('unknown');
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      delete process.env.JUSTIN_SDK_GIT_TIME_LIMIT_MS;
    }
  });
});

test('the checks still say nothing of a worktree with nothing inside it', async () => {
  const w = world();
  expect(checksOf(await evidenceOf(w))).toEqual([]);
});
