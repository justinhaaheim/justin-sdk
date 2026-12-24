/**
 * What a fourth fresh reviewer found on 2026-12-22 (home-base-qxz04.31.10, L1 to
 * L14). Each case fails on the code before it. L13, the hook's shell line, is in
 * worktree-salvage-hook.test.ts.
 */

import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
} from 'fs';
import {join} from 'path';

import {getSdkVersion} from '../src/sdk-identity';
import {runLogCommand} from '../src/worktree-retire/finish';
import {runRunCommand} from '../src/worktree-retire/run';
import {whatGoes} from '../src/worktree-retire/what-goes';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {
  cleanWorlds,
  commit,
  evidenceOf,
  world,
} from './worktree-retire-fixtures';
import {
  app,
  declare,
  finish,
  heldBy,
  identify,
  io,
  openBead,
  pageOf,
  planApp,
  recordOf,
  removeIt,
  runCommand,
  SEAMS,
  switchOn,
  verdictsFile,
} from './worktree-retire-review-fixtures';

afterEach(cleanWorlds);

const EXPO = {'app.json': '{"expo": {"name": "x"}}\n'};
const DAY = 86_400_000;

describe('L1: a bead that names a folder below tmp/', () => {
  test('[NC-need-below] every folder at any depth counts, by its name alone', async () => {
    const w = world();
    write(w.wt, 'tmp/out/bench-before/one/run.json', '{"paid": 1}\n');
    openBead(
      w,
      'The paid model runs are in the bench-before folder of the done worktree.',
    );
    expect(await heldBy(w)).toContain('names tmp/out/bench-before in it');
  });

  test('[NC-need-declared] also below what the config calls generated', async () => {
    const w = world();
    declare(w, ['artifacts/']);
    write(w.wt, 'artifacts/xctrace-7/out.json', '1\n');
    openBead(w, 'done has the only copy of xctrace-7');
    expect(await heldBy(w)).toContain('names artifacts/xctrace-7 in it');
  });

  test('[NC-need-form] names and texts are compared in one Unicode form', async () => {
    const w = world();
    write(w.wt, 'tmp/cafe\u0301-runs/run.json', '1\n');
    openBead(w, 'The runs of done are in Caf\u00e9-Runs');
    expect(await heldBy(w)).toContain('-runs in it');
  });

  test('[NC-need-label] a label names a worktree as the text does', async () => {
    const w = world();
    write(w.wt, 'tmp/run.json', '1\n');
    const bead = {
      id: 'hb-1',
      labels: ['wt:done'],
      notes: 'the runs are in tmp/',
      status: 'open',
      title: 'Runs',
    };
    write(
      w.home,
      'Dev/home-base/.beads/issues.jsonl',
      `${JSON.stringify(bead)}\n`,
    );
    expect(await heldBy(w)).toContain('names tmp in it');
  });
});

test('L2 [NC-keep-owner] a key whose repo is "." or "..", or a folder that is no repo, holds', async () => {
  const w = world();
  mkdirSync(join(w.home, 'Dev/notes'), {recursive: true});
  mkdirSync(join(w.home, '.git'), {recursive: true});
  mkdirSync(join(w.home, 'Dev/.git'), {recursive: true});
  for (const key of ['./primary/done', '../Dev/primary/done', 'notes/done']) {
    switchOn(w, undefined, {keep: {[key]: 'the only copy'}, remove: true});
    expect(await heldBy(w)).toContain(
      `"${key}" on the keep list of the user config names no repo`,
    );
  }
});

describe('L3: a worktree that was brought back after its removal', () => {
  /** a1 and a2 removed by one plan, and a1 brought back since. */
  async function broughtBack(w: World) {
    const [a1 = '', a2 = ''] = app(w, ['a1', 'a2']);
    const plan = await planApp(w);
    await finish(w, {limit: 1, paths: [], planFile: plan});
    expect(existsSync(a1)).toBe(false);
    git(join(w.home, 'Dev/app'), ['worktree', 'add', '-q', a1, 'a1']);
    return {a1, a2, plan};
  }

  test('[NC-back] finish leaves it alone, names it, and takes the others', async () => {
    const w = world();
    const {a1, a2, plan} = await broughtBack(w);
    const {code, text} = await finish(w, {paths: [], planFile: plan});
    expect(existsSync(a1) ? 'there' : text).toBe('there');
    expect(text).toContain(
      'Left alone: app/a1. It was brought back after it was removed',
    );
    expect(text).toContain('Already removed: 0.');
    expect(existsSync(a2)).toBe(false);
    expect(code).toBe(0);
    // A new plan judges it as any other.
    const later = await finish(w, {paths: [], planFile: await planApp(w)});
    expect(later.text).toContain('a1: removed');
  });

  test('[NC-back-run] so does run', async () => {
    const w = world();
    const {plan} = await broughtBack(w);
    const captured = io(w);
    await runRunCommand(
      {planFile: plan, seams: SEAMS},
      {
        ...captured.io,
        isTty: true,
        prompt: (question) => {
          void captured.io.stdout(question);
          return Promise.resolve('no');
        },
      },
    );
    expect(captured.text()).toContain('Type 1 to remove these 1 worktrees');
  });

  test('[NC-back-page] the page says so, and does not count it as going', async () => {
    const w = world();
    const {plan} = await broughtBack(w);
    const {html} = await pageOf(w, plan);
    expect(html).toContain('It was brought back after it was removed: 1');
    expect(html).toContain('<b>1</b>would go');
  });
});

test('L4 [NC-fetch-head] a commit that only FETCH_HEAD names gets a ref', async () => {
  const w = world();
  switchOn(w);
  const friend = initRepo(w.sb, 'friend', {'theirs.txt': '1\n'});
  const sha = git(friend, ['rev-parse', 'HEAD']).trim();
  git(w.wt, ['fetch', '-q', friend, 'main']);
  expect((await evidenceOf(w)).reflogOnly).toEqual({ok: true, value: [sha]});
  await finish(w);
  expect(existsSync(w.wt)).toBe(false);
  expect(git(w.primary, ['for-each-ref', 'refs/retired-worktrees'])).toContain(
    sha,
  );
});

test('L5 [NC-native-build] a folder called build or Pods deeper in ios/ and android/ is copied', async () => {
  const w = world({
    files: {
      ...EXPO,
      'mobile/.gitignore': 'android/\n',
      'mobile/app.json': EXPO['app.json'],
    },
  });
  const java = 'mobile/android/app/src/main/java/com/acme/build/BuildInfo.java';
  for (const path of [
    ...[java, 'ios/App/Pods/Mine.swift', 'ios/App/build/Mine.swift'],
    ...['mobile/android/build/x.o', 'mobile/android/app/build/x.o'],
    ...['ios/build/x.o', 'ios/Pods/x.o'],
  ]) {
    write(w.wt, path, 'x\n');
  }
  const {holds, ignored} = await evidenceOf(w);
  expect(holds).toEqual([]);
  expect(
    ignored?.ok === true
      ? ignored.value.copied.map((file) => file.path).sort()
      : 'not read',
  ).toEqual(['ios/App/Pods/Mine.swift', 'ios/App/build/Mine.swift', java]);
});

describe('L6: a removal that git did not refuse itself', () => {
  /** A `git` that does `does` in place of `worktree remove`. */
  async function withGit(w: World, does: string, paths: string[]) {
    const bin = join(w.sb.path, 'fake-bin');
    write(
      bin,
      'git',
      `#!/bin/sh\ncase "$1 $2" in "worktree remove") ${does};; esac\nexec '${Bun.which('git') ?? ''}' "$@"\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before ?? ''}`;
    try {
      return await finish(w, {paths});
    } finally {
      process.env.PATH = before;
    }
  }

  for (const [what, does] of [
    ['killed', 'kill -9 $$'],
    ['ended in another way', "echo 'error: failed to delete' >&2; exit 255"],
    ['silent', 'exit 128'],
  ] as const) {
    test(`[NC-git-killed] git was ${what}: failed, and the run stops`, async () => {
      const w = world();
      const paths = app(w, ['a1', 'a2']);
      const {code, text} = await withGit(w, does, paths);
      expect(text).toContain('a1: FAILED, so the run stops here');
      expect(text).toContain('some of those may be gone');
      expect(text).not.toContain('2 of 2');
      expect(code).toBe(1);
      expect(recordOf(w, 'a1', 'app').record.state).toBe('failed');
    });
  }

  test('[NC-git-refused] git refused: left alone, and the run goes on', async () => {
    const w = world();
    const paths = app(w, ['a1', 'a2']);
    const {text} = await withGit(
      w,
      "echo 'fatal: it will not' >&2; exit 128",
      paths,
    );
    expect(text).toContain('a1: left alone');
    expect(text).toContain('a2: left alone');
  });
});

describe('L7 and L8: the way back', () => {
  test('[NC-restore-latest] [NC-restore-version] the published SDK restores, whatever the repo pins, and the record names the one that saved', async () => {
    const w = world({files: {'justin-sdk.config.json': '{}\n'}});
    write(w.wt, 'a.txt', 'changed\n');
    const {restore, sdkVersion} = await removeIt(w);
    const salvage = restore.filter((line) => line.includes('worktree-salvage'));
    expect(salvage.map((line) => line.split(' ')[0])).toEqual([
      'justin-sdk-latest',
    ]);
    expect(sdkVersion).toBe(getSdkVersion() ?? 'no version');
  });

  test('[NC-restore-case] [NC-restore-twice] a rename that only changes the case comes back, and a second restore changes nothing', async () => {
    const w = world({files: {'lib/case.txt': 'one\n'}});
    git(w.wt, ['mv', 'lib/case.txt', 'lib/Case.txt']);
    write(w.wt, 'lib/Case.txt', 'one\ntwo\n');
    const {restore} = await removeIt(w);
    for (const command of restore) runCommand(w, command);
    const now = () => [
      readdirSync(join(w.wt, 'lib')),
      readFileSync(join(w.wt, 'lib/Case.txt'), 'utf-8'),
    ];
    expect(now()).toEqual([['Case.txt'], 'one\ntwo\n']);
    runCommand(w, restore.at(-1) ?? 'exit 9');
    expect(now()).toEqual([['Case.txt'], 'one\ntwo\n']);
  });

  test('[NC-restore-emptied] a folder that became a link comes back, and a file that became a folder', async () => {
    const w = world({
      files: {
        'dir/in/two.txt': '2\n',
        'dir/one.txt': '1\n',
        plain: 'p\n',
      },
    });
    const outside = join(w.sb.path, 'outside');
    write(outside, 'one.txt', 'precious\n');
    for (const path of ['dir', 'plain'])
      rmSync(join(w.wt, path), {recursive: true});
    symlinkSync(outside, join(w.wt, 'dir'));
    write(w.wt, 'plain/in.txt', 'a folder now\n');
    const {restore} = await removeIt(w);
    for (const command of restore) runCommand(w, command);
    expect(readlinkSync(join(w.wt, 'dir'))).toBe(outside);
    expect(readFileSync(join(w.wt, 'plain/in.txt'), 'utf-8')).toBe(
      'a folder now\n',
    );
    expect(readFileSync(join(outside, 'one.txt'), 'utf-8')).toBe('precious\n');
  });

  test('[NC-restore-kept] a folder with a file of the target’s own is not replaced', async () => {
    const w = world({files: {'dir/one.txt': '1\n'}});
    rmSync(join(w.wt, 'dir'), {recursive: true});
    symlinkSync(w.sb.path, join(w.wt, 'dir'));
    const {restore} = await removeIt(w);
    const last = restore.pop() ?? 'exit 9';
    for (const command of restore) runCommand(w, command);
    write(w.wt, 'dir/mine.txt', 'mine\n');
    expect(() => {
      runCommand(w, last);
    }).toThrow('nothing was restored');
    expect(readdirSync(join(w.wt, 'dir')).sort()).toEqual([
      'mine.txt',
      'one.txt',
    ]);
  });

  test('[NC-restore-index] what only git add had is named, with where it is saved', async () => {
    const w = world();
    write(w.wt, 'new.txt', 'only staged');
    git(w.wt, ['add', 'new.txt']);
    rmSync(join(w.wt, 'new.txt'));
    const {notBack} = await removeIt(w);
    const line = notBack.find((one) =>
      one.startsWith('new.txt as git add had it'),
    );
    const saved = line?.split('it is saved as ')[1] ?? 'no line';
    expect(existsSync(saved) ? readFileSync(saved, 'utf-8') : saved).toBe(
      'only staged',
    );
  });
});

describe('L9: what points into it', () => {
  test('[NC-pointer-form] whatever stands before the path, in any case', async () => {
    const w = world();
    for (const line of [
      `export PATH="$DEV"/primary/.claude/worktrees/done/bin:$PATH`,
      `alias t='${w.wt.toUpperCase()}/t'`,
    ]) {
      write(w.home, '.zshrc', `${line}\n`);
      expect(await heldBy(w)).toContain('.zshrc points into it');
    }
    write(w.home, '.zshrc', 'cd primary/.claude/worktrees/done-too\n');
    expect(await heldBy(w)).toBe('');
  });

  test('[NC-pointer-utf8] a name that is not ASCII, in the other Unicode form', async () => {
    const w = world();
    const path = join(w.primary, '.claude/worktrees/caf\u00e9');
    addLinkedWorktree(w.primary, path, 'cafe');
    write(w.home, '.zshrc', 'cd ~/primary/.claude/worktrees/cafe\u0301/x\n');
    expect(await heldBy(w, {paths: [path]})).toContain('.zshrc points into it');
  });

  test('[NC-pointer-elsewhere] a worktree outside its repo, by its path below the home folder', async () => {
    const w = world();
    const path = join(w.home, 'side/feature');
    addLinkedWorktree(w.primary, path, 'feature');
    write(w.home, '.zshrc', 'source "$HOME"/side/feature/env.sh\n');
    expect(await heldBy(w, {paths: [path]})).toContain('.zshrc points into it');
  });

  test('[NC-pointer-files] the other shell files and the plugin lists are read', async () => {
    for (const file of [
      ...['.profile', '.bash_profile', '.bashrc'],
      '.claude/plugins/known_marketplaces.json',
      '.claude/plugins/installed_plugins.json',
    ]) {
      const w = world();
      write(w.home, file, JSON.stringify({path: join(w.wt, 'pkg')}));
      expect(await heldBy(w)).toContain(`${file} points into it`);
    }
  });
});

test('L10 [NC-idle-beads] a file in .beads/ counts for idle', async () => {
  const w = world();
  const now = new Date(Date.now() + 10 * DAY);
  expect(await heldBy(w, {idle: true, seams: {now}})).toBe('');
  const day9 = new Date(now.getTime() - DAY);
  utimesSync(join(w.wt, '.beads/beads.db'), day9, day9);
  expect(await heldBy(w, {idle: true, seams: {now}})).toContain(
    '.beads/beads.db',
  );
});

describe('L11: a repository in a folder that can be made again', () => {
  function fork(w: World): void {
    const path = join(w.wt, 'node_modules/fork');
    git(w.sb.path, ['init', '-q', '-b', 'main', path]);
    identify(path);
    commit(path, 'k', 'mine\n');
    write(path, 'note', 'not even added\n');
  }

  test('[NC-clone-all] the hold names its files and its commits', async () => {
    const w = world();
    fork(w);
    expect(await heldBy(w)).toMatch(
      /with 1 uncommitted file, and with .*commit/u,
    );
  });

  test('[NC-clone-listed] accepted, its files are in the record', async () => {
    const w = world();
    fork(w);
    const {notSaved} = await removeIt(w, {archiveTmp: false});
    expect(notSaved.map((file) => file.path)).toContain(
      'node_modules/fork/note',
    );
  });
});

test('L12 [NC-records-reach] [NC-records-plan] records that cannot be reached are an error, in log and in finish', async () => {
  const w = world();
  const [a1 = ''] = app(w, ['a1', 'a2']);
  const plan = await planApp(w);
  await finish(w, {limit: 1, paths: [], planFile: plan});
  const removed = join(w.sb.path, 'state/worktree-retire/removed');
  renameSync(removed, join(w.sb.path, 'other-disk'));
  symlinkSync(join(w.sb.path, 'not-mounted'), removed);
  git(join(w.home, 'Dev/app'), ['worktree', 'add', '-q', a1, 'a1']);
  const captured = io(w);
  const code = await runLogCommand({json: false, name: null}, captured.io);
  expect(`${code} ${captured.text()}`).toStartWith(
    '1 worktree-retire log: the records could not be read',
  );
  const again = await finish(w, {paths: [], planFile: plan});
  expect(again.text).toContain('what was removed before could not be read');
  expect(again.code).toBe(2);
  expect(lstatSync(a1).isDirectory()).toBe(true);
});

describe('L14: the page', () => {
  test('[NC-lost-copied] what is copied first is not counted as lost', async () => {
    const w = world({files: EXPO});
    write(w.wt, 'ios/App/A.swift', 'mine\n');
    write(w.wt, 'ios/build/Mine.app/Info.plist', 'x\n');
    const {lost} = whatGoes(await evidenceOf(w), false);
    expect(
      lost.map(({bytes, files, path}) => `${path} ${files} ${bytes}`),
    ).toEqual(['ios/ 1 2']);
  });

  test('[NC-name-before] a name whose record is older than the plan is unknown', async () => {
    const w = world();
    const paths = app(w, ['a1', 'a2']);
    await finish(w, {paths: paths.slice(0, 1)});
    const file = verdictsFile(w, [
      {key: null, verdict: 'keep', why: 'old', worktree: 'app/a1'},
    ]);
    const plan = await planApp(w);
    const {code, text} = await finish(w, {
      paths: [],
      planFile: plan,
      verdictsFile: file,
    });
    expect(text).toContain('a verdict names "app/a1"');
    expect(code).toBe(2);
  });
});
