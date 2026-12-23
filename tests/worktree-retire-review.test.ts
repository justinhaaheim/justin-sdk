/**
 * Every way the independent reviewer of 2026-12-22 made `worktree-retire`
 * delete work that existed nowhere else, each time with exit 0, and what it
 * said that was not true (home-base-qxz04.31.4, findings A1 to E1). Each test
 * repeats the reviewer's steps on a throwaway repo and was seen to fail on
 * 2d8abf13 before the fix.
 *
 * [NC-…] names the negative control in scripts/worktree-retire-controls.ts.
 */

import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {join, resolve} from 'path';

import {proveBranchSafe, readBaselines} from '../src/repo-status/branch-safety';
import {readLsof} from '../src/worktree-retire/processes';
import {git, initRepo, write} from './git-fixtures';
import {
  cleanWorlds,
  commit,
  declareArtifacts,
  evidenceOf,
  NO_PROCESS,
  world,
} from './worktree-retire-fixtures';
import {
  declare,
  finish,
  heldBy,
  identify,
  initSubmodule,
  openBead,
  received,
  recordSubmodule,
  switchOn,
  withSubmodule,
} from './worktree-retire-review-fixtures';

const LONG = 120_000;
const DAY = 24 * 60 * 60 * 1000;
const EXPO = {'app.json': '{"expo": {"name": "x"}}\n'};
const CARGO = {'Cargo.toml': '[package]\n'};

afterEach(cleanWorlds);

describe('A1: an open bead that names the folder in any words', () => {
  const TEXTS: Record<string, (w: World) => string> = {
    'an absolute path': (w) => `They are in ${w.wt}/tmp and exist nowhere else`,
    'another folder of that name': () =>
      'The staging of the done worktree is the only copy',
    'the folder at the end of a path': () =>
      'See `.claude/worktrees/done/tmp`.',
    'the folder of the worktree': () =>
      'Everything in tmp/ of the done worktree',
    'with a glob': () => 'tmp/bench-* in the done worktree',
  };
  for (const [name, text] of Object.entries(TEXTS)) {
    test(`[NC-need-word] ${name}`, async () => {
      const w = world();
      write(w.primary, '.git/info/exclude', '/staging/\n');
      declare(w, ['staging/']);
      write(w.wt, 'tmp/bench-1/run.json', 'paid\n');
      if (text(w).includes('staging')) {
        write(w.wt, 'staging/x', 'x\n');
      }
      openBead(w, text(w));
      expect(await heldBy(w)).toContain('C17: the open bead hb-1');
    });
  }

  test('[NC-need-deep] a tmp/ further down, and the worktree named by its branch', async () => {
    const w = world();
    git(w.wt, ['checkout', '-q', '-b', 'paid-runs']);
    write(w.wt, 'pkg/tmp/run.json', 'paid\n');
    openBead(w, 'The runs are in tmp on branch paid-runs');
    expect(await heldBy(w)).toContain('names pkg/tmp in it');
  });

  test('a bead that names an empty or missing folder holds nothing', async () => {
    const w = world();
    mkdirSync(join(w.wt, 'tmp'));
    openBead(w, 'Everything in tmp/ and artifacts/ of the done worktree');
    expect(await heldBy(w)).toBe('');
  });
});

describe('A2 to A4: submodules', () => {
  test('A2 [NC-uninitialised] files in the folder of a submodule that was never initialised', async () => {
    const w = world();
    withSubmodule(w);
    write(w.wt, 'sub/only-copy.md', 'mine\n');
    expect(git(w.wt, ['status', '--porcelain'])).toBe('');
    expect(await heldBy(w)).toContain('only-copy.md');
  });

  test('A3 [NC-sub-reflog] a commit only a tag keeps, in a submodule with its .git folder in the tree', async () => {
    const w = world();
    const bare = withSubmodule(w);
    const sub = join(w.wt, 'sub');
    rmSync(sub, {recursive: true});
    git(w.wt, ['clone', '-q', bare, sub]);
    git(w.wt, ['submodule', 'init', '-q']);
    identify(sub);
    commit(sub, 'only-here.txt', 'x\n');
    git(sub, ['tag', 'keep']);
    git(sub, ['reset', '-q', '--hard', 'HEAD~1']);
    expect(statSync(join(sub, '.git')).isDirectory()).toBe(true);
    expect(await heldBy(w)).toContain('1 commit that no remote has now');
  });

  test('A3 [NC-sub-paused] edits lint-staged set aside in the submodule’s own git folder', async () => {
    const w = world();
    withSubmodule(w);
    const sub = initSubmodule(w);
    const gitDir = git(sub, ['rev-parse', '--absolute-git-dir']).trim();
    write(gitDir, 'lint-staged_unstaged.patch', 'mine\n');
    expect(await heldBy(w)).toContain('lint-staged_unstaged.patch');
  });

  test('A4 [NC-sub-remote-now] a commit the remote had when it was last asked, and has no more', async () => {
    const w = world();
    const bare = withSubmodule(w);
    const sub = initSubmodule(w);
    commit(sub, 'pushed.txt', 'x\n');
    git(sub, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    recordSubmodule(w);
    expect(await heldBy(w)).toBe('');
    git(bare, ['update-ref', 'refs/heads/main', 'refs/heads/main~1']);
    expect(await heldBy(w)).toContain('1 commit that no remote has now');
  });

  test('A4 [NC-sub-remote-dead] a remote that cannot be asked', async () => {
    const w = world();
    const bare = withSubmodule(w);
    initSubmodule(w);
    renameSync(bare, `${bare}.gone`);
    expect(await heldBy(w)).toContain('could not be asked');
  });
});

describe('A5: what a person can leave in a folder that can be made again', () => {
  for (const name of [
    'release.keystore',
    'upload.JKS',
    'dist.p12',
    'AuthKey_1.p8',
    'App_Store.mobileprovision',
    'keystore.properties',
  ]) {
    test(`[NC-signing] ${name}`, async () => {
      const w = world({files: EXPO});
      write(w.wt, `ios/App/${name}`, 'secret\n');
      expect(await heldBy(w)).toContain(`holds signing files: App/${name}`);
    });
  }

  test('[NC-signing-debug] the debug.keystore every project has does not hold', async () => {
    const w = world({files: EXPO});
    write(w.wt, 'ios/app/debug.keystore', 'public\n');
    expect(await heldBy(w)).toBe('');
  });

  for (const [name, make] of Object.entries({
    'a commit on no remote': (repo: string) => {
      commit(repo, 'only-here.txt', 'x\n');
    },
    'a commit only its reflog names': (repo: string) => {
      commit(repo, 'only-here.txt', 'x\n');
      git(repo, ['reset', '-q', '--hard', 'HEAD~1']);
    },
    'an uncommitted file': (repo: string) => {
      write(repo, 'notes.md', 'mine\n');
    },
  })) {
    test(`[NC-rebuildable-repo] a repository in it with ${name}`, async () => {
      const w = world({files: EXPO});
      const source = initRepo(w.sb, 'dep', {'d.txt': 'd\n'});
      const repo = join(w.wt, 'ios/build/checkouts/dep');
      git(w.sb.path, ['clone', '-q', source, repo]);
      identify(repo);
      expect(await heldBy(w)).toBe('');
      make(repo);
      expect(await heldBy(w)).toContain('ios/build/checkouts/dep/');
    });
  }

  test('[NC-package-clone] what SwiftPM clones and writes does not hold', async () => {
    const w = world({files: {'Package.swift': '// swift\n'}});
    const source = initRepo(w.sb, 'dep', {'d.txt': 'd\n'});
    // A release that is on a tag and on no branch.
    commit(source, 'released.txt', 'x\n');
    git(source, ['tag', '1.0']);
    git(source, ['reset', '-q', '--hard', 'HEAD~1']);
    const mirror = join(w.wt, '.build/repositories/dep');
    const clone = join(w.wt, '.build/checkouts/dep');
    git(w.sb.path, ['clone', '-q', '--mirror', source, mirror]);
    git(w.sb.path, ['clone', '-q', mirror, clone]);
    git(clone, ['checkout', '-q', '1.0']);
    // Offline: the mirror cannot be compared, and need not be.
    renameSync(source, `${source}.gone`);
    write(w.wt, '.build/CACHEDIR.TAG', 'tag\n');
    write(w.wt, '.build/manifest.pif', 'pif\n');
    expect(await heldBy(w)).toBe('');
    write(w.wt, '.build/results.txt', 'mine\n');
    expect(await heldBy(w)).toContain('results.txt');
  });

  test('[NC-received] a file macOS marked as downloaded, not in Pods or node_modules', async () => {
    const w = world({files: EXPO});
    write(w.wt, 'ios/Pods/a.zip', 'zip\n');
    write(w.wt, 'node_modules/pkg/b.zip', 'zip\n');
    received(join(w.wt, 'ios/Pods/a.zip'));
    received(join(w.wt, 'node_modules/pkg/b.zip'));
    expect(await heldBy(w)).toBe('');
    write(w.wt, 'ios/App/design.sketch', 'mine\n');
    received(join(w.wt, 'ios/App/design.sketch'));
    expect(await heldBy(w)).toContain(
      'holds downloaded or received files: App/design.sketch',
    );
  });

  for (const [path, tag] of Object.entries({
    'Frameworks/Mine.xcframework/Info.plist': 'xcframework',
    'build/My.APP/x': 'case',
    'build/My.IPA': 'case',
    'build/My.ipa.zip': 'zipped',
    'build/My.xcarchive.zip': 'zipped',
    'build/Release-iphoneos/My.app.zip': 'zipped',
  })) {
    test(`[NC-built-${tag}] ${path}`, async () => {
      const w = world({files: EXPO});
      write(w.wt, `ios/${path}`, 'built\n');
      expect(await heldBy(w)).toContain('holds built things: ');
    });
  }

  test('[NC-listed] test results are only listed, and every file of ios/ outside Pods and build is copied', async () => {
    const w = world({files: EXPO});
    write(w.wt, 'ios/App/Hand.swift', 'mine\n');
    write(w.wt, 'ios/Pods/x.m', 'pod\n');
    write(w.wt, 'ios/build/x.o', 'object\n');
    write(w.wt, 'ios/build/Run.xcresult/Data/x', 'result\n');
    write(w.wt, 'node_modules/pkg/Prebuilt.xcframework/Info.plist', 'x\n');
    const evidence = await evidenceOf(w);
    expect(evidence.holds).toEqual([]);
    const classes =
      evidence.ignored?.ok === true ? evidence.ignored.value : null;
    const ios = classes?.rebuildable.find((entry) => entry.path === 'ios/');
    expect(ios?.list.map((file) => file.path)).toEqual([
      'ios/build/Run.xcresult',
    ]);
    expect(classes?.copied.map((file) => file.path)).toEqual([
      'ios/App/Hand.swift',
    ]);
  });

  test('[NC-listed-record] the record names the results', async () => {
    const w = world({files: EXPO});
    write(w.wt, 'ios/build/Run.xcresult', 'result\n');
    switchOn(w);
    const {code, text} = await finish(w);
    expect({code, text: code === 0 ? '' : text}).toEqual({code: 0, text: ''});
    const dir = join(w.sb.path, 'state/worktree-retire/removed/primary');
    const [name = ''] = readdirSync(dir).filter((one) => one.endsWith('.json'));
    // `notSaved` is the list a person reads; the evidence beside it holds it too.
    const {notSaved} = JSON.parse(readFileSync(join(dir, name), 'utf-8')) as {
      notSaved: {path: string}[];
    };
    expect(notSaved.map((file) => file.path).join('\n')).toContain(
      'ios/build/Run.xcresult',
    );
  });

  test('[NC-husky] a file husky did not write in .husky/_ is copied', async () => {
    const w = world({files: {'.husky/pre-commit': 'true\n'}});
    write(w.wt, '.husky/_/.gitignore', '*\n');
    write(w.wt, '.husky/_/pre-commit', 'shim\n');
    expect(await heldBy(w)).toBe('');
    write(w.primary, '.husky/_/pre-commit', 'shim\n');
    write(w.wt, '.husky/_/my-hook.sh', 'mine\n');
    const {holds, ignored} = await evidenceOf(w);
    expect(holds).toEqual([]);
    const copied = ignored?.ok === true ? ignored.value.copied : [];
    expect(copied.map((file) => file.path)).toEqual([
      '.husky/_/.gitignore',
      '.husky/_/my-hook.sh',
    ]);
  });

  test('[NC-target] a file cargo did not write at the top of target/', async () => {
    const w = world({files: CARGO});
    write(w.wt, 'target/CACHEDIR.TAG', 'tag\n');
    write(w.wt, 'target/.rustc_info.json', '{}\n');
    write(w.wt, 'target/debug/x', 'x\n');
    expect(await heldBy(w)).toBe('');
    write(w.wt, 'target/results.csv', 'mine\n');
    expect(await heldBy(w)).toContain('results.csv');
  });
});

describe('A6: what changes after the second reading', () => {
  for (const [name, change] of Object.entries({
    'a beads file written again': (w: World) => {
      write(w.wt, '.beads/beads.db', 'another bead\n');
    },
    'a file in tmp/ written again': (w: World) => {
      write(w.wt, 'tmp/notes.md', 'finished notes\n');
    },
    'a signing file in a folder that can be made again': (w: World) => {
      write(w.wt, 'ios/release.keystore', 'secret\n');
    },
  })) {
    test(`[NC-last-class] ${name}`, async () => {
      const w = world({files: EXPO});
      write(w.wt, 'tmp/notes.md', 'half\n');
      write(w.wt, 'ios/x', 'x\n');
      switchOn(w);
      const {code} = await finish(w, {
        seams: {
          after: (step) => {
            if (step === 'unlocked') change(w);
          },
        },
      });
      expect(code).toBe(1);
      expect(existsSync(w.wt)).toBe(true);
    });
  }
});

describe('A7 to A10', () => {
  for (const path of ['tmp/run.log', 'ios/App/x.swift']) {
    test(`A7 [NC-idle-ignored] idle counts ${path}`, async () => {
      const w = world({files: EXPO});
      write(w.wt, path, 'x\n');
      const now = new Date(Date.now() + 10 * DAY);
      const written = new Date(now.getTime() - DAY);
      utimesSync(join(w.wt, path), written, written);
      expect(await heldBy(w, {idle: true, seams: {now}})).toContain(path);
    });
  }

  test('A8 [NC-lsof-locale] lsof prints a name that is not plain ASCII, whatever the caller’s locale', () => {
    const w = world();
    const file = join(w.sb.path, 'é—.txt');
    writeFileSync(file, 'x');
    const held = Bun.spawn(['/usr/bin/tail', '-f', file], {stdout: 'ignore'});
    const before = process.env.LC_ALL;
    process.env.LC_ALL = 'C';
    try {
      Bun.sleepSync(300);
      const read = readLsof();
      if (!read.ok) throw new Error(read.error);
      const mine = read.value.filter((handle) => handle.pid === held.pid);
      expect(
        mine.map((handle) => handle.path.normalize('NFC')).join('\n'),
      ).toContain('é—.txt');
    } finally {
      if (before == null) delete process.env.LC_ALL;
      else process.env.LC_ALL = before;
      held.kill();
    }
  });

  test('A8 [NC-lsof-escape] a worktree whose path lsof escapes', async () => {
    const w = world({folder: '.claude/worktrees/é'});
    const seen = w.wt.replace(/é|e\u0301/u, String.raw`\xc3\xa9`);
    expect(seen).not.toBe(w.wt);
    const readProcesses = () => ({
      ok: true as const,
      value: [
        ...NO_PROCESS,
        {command: 'vim', fd: '4u', path: `${seen}/a.txt`, pid: 77},
      ],
    });
    expect(await heldBy(w, {seams: {readProcesses}})).toContain('C11: ');
  });

  test('A8 [NC-lsof-case] a process that opened the worktree by another spelling', async () => {
    const w = world();
    const path = `${w.wt.replace('/.claude/worktrees/', '/.claude/Worktrees/')}/a.txt`;
    const readProcesses = () => ({
      ok: true as const,
      value: [...NO_PROCESS, {command: 'vim', fd: '4u', path, pid: 77}],
    });
    expect(await heldBy(w, {seams: {readProcesses}})).toContain('C11: ');
  });

  test('A9 [NC-history-db] a newer snapshot beside a database is copied too', async () => {
    const w = world();
    const at = '2026-12-22T10:00:00Z';
    write(w.primary, '.beads/issues.jsonl', '');
    write(
      w.wt,
      '.beads/.br_history/issues.20261202_000000_1.jsonl',
      `${JSON.stringify({id: 'lost', updated_at: at})}\n`,
    );
    const evidence = await evidenceOf(w);
    const beads = evidence.beads?.ok === true ? evidence.beads.value : [];
    expect(beads.map((file) => file.path).join('\n')).toContain(
      '.beads/.br_history/issues.20261202_000000_1.jsonl',
    );
  });

  test('A10 [NC-filter] an edit that a clean filter hides from git', async () => {
    const w = world({files: {'.gitattributes': 'a.txt filter=strip\n'}});
    git(w.primary, ['config', 'filter.strip.clean', "sed '/SECRET/d'"]);
    write(w.wt, 'a.txt', 'one\nSECRET mine\n');
    git(w.wt, ['add', 'a.txt']);
    expect(git(w.wt, ['status', '--porcelain'])).toBe('');
    expect(await heldBy(w)).toContain('C5: ');
  });

  test('A10 [NC-git-case] a checkout whose link is spelled .GIT', async () => {
    const w = world();
    declareArtifacts(w);
    const other = initRepo(w.sb, 'other', {'o.txt': 'o\n'});
    const linked = join(w.wt, 'artifacts/other');
    git(other, ['worktree', 'add', '-q', linked]);
    renameSync(join(linked, '.git'), join(linked, 'link'));
    renameSync(join(linked, 'link'), join(linked, '.GIT'));
    expect(await heldBy(w)).toContain('C7: artifacts/other/');
  });
});

describe('B1: the switch', () => {
  test('[NC-config-in-repo] a user config inside a repository is off, by a link into one it is on', async () => {
    const w = world();
    switchOn(w, join(w.primary, 'cfg'));
    const inRepo = {XDG_CONFIG_HOME: join(w.primary, 'cfg')};
    const refused = await finish(w, {}, inRepo);
    expect(existsSync(w.wt)).toBe(true);
    expect(refused.text).toContain('inside a git repository');
    symlinkSync(join(w.primary, 'cfg'), join(w.sb.path, 'linked'));
    const linked = {XDG_CONFIG_HOME: join(w.sb.path, 'linked')};
    expect((await finish(w, {}, linked)).code).toBe(0);
    expect(existsSync(w.wt)).toBe(false);
  });

  for (const key of ['XDG_STATE_HOME', 'XDG_DATA_HOME']) {
    test(`[NC-state-in-repo] ${key} inside the repo being cleaned`, async () => {
      const w = world();
      switchOn(w);
      const inside = join(w.primary, 'tmp/xdg');
      const {text} = await finish(w, {}, {[key]: inside});
      expect(existsSync(w.wt)).toBe(true);
      expect(text).toContain('inside');
      expect(existsSync(inside)).toBe(false);
    });
  }
});

describe('C: what it said that was not true', () => {
  test('C1 [NC-bun-binary] the patch of a bun.lock git calls binary brings it back', async () => {
    const w = world({files: {'.gitattributes': 'bun.lock binary\n'}});
    write(w.wt, 'bun.lock', 'new lock\n');
    const {bunLockDiff} = await evidenceOf(w);
    write(w.sb.path, 'p.patch', bunLockDiff ?? '');
    git(w.wt, ['checkout', '-q', '--', 'bun.lock']);
    expect(bunLockDiff).toContain('GIT binary patch');
    git(w.wt, ['apply', join(w.sb.path, 'p.patch')]);
    expect(readFileSync(join(w.wt, 'bun.lock'), 'utf-8')).toBe('new lock\n');
  });

  test('C2 [NC-leftover-link] what is left of a half removal is named, not called unchanged', async () => {
    const w = world();
    write(w.wt, 'tmp/zz/keep.txt', 'mine\n');
    switchOn(w);
    const folder = join(w.wt, 'tmp/zz');
    const {code, text} = await finish(w, {
      seams: {
        after: (step) => {
          if (step === 'unlocked') chmodSync(folder, 0o555);
        },
      },
    });
    chmodSync(folder, 0o755);
    expect(code).toBe(1);
    expect(existsSync(join(w.wt, '.git'))).toBe(false);
    expect(text).not.toContain('git status shows nothing changed');
    expect(text).toContain('no longer knows as a worktree');
  });

  for (const [name, at] of Object.entries({
    'a file': 'src/kept.txt',
    'a folder': 'src',
    'the folder it lies in': '..',
  })) {
    test(`C2 [NC-acl] ${name} that an access list keeps from being deleted`, async () => {
      const w = world();
      const path = resolve(w.wt, at);
      const rule = 'everyone deny delete,delete_child';
      const named = at === 'src/kept.txt' ? 'everyone deny delete' : rule;
      execFileSync('/bin/chmod', ['+a', named, path]);
      try {
        expect(await heldBy(w)).toContain('access list');
      } finally {
        execFileSync('/bin/chmod', ['-N', path]);
      }
    });
  }

  const addresses: Record<string, (w: World) => string> = {
    'a linked worktree of it': (w: World) => w.wt,
    'a url rule that rewrites the address': (w: World) => {
      git(w.primary, ['config', `url.${w.primary}.insteadOf`, 'gh:me/repo']);
      return 'gh:me/repo';
    },
  };
  for (const [name, address] of Object.entries(addresses)) {
    test(`C3 [NC-same-repo-${name.includes('rule') ? 'rule' : 'link'}] a remote that is this repo, through ${name}`, () => {
      const w = world();
      git(w.primary, ['remote', 'add', 'origin', address(w)]);
      const head = commit(w.wt, 'c.txt', 'c\n');
      const baselines = readBaselines(w.primary, 'main');
      if (!Array.isArray(baselines)) throw new Error(baselines.error);
      const {answer} = proveBranchSafe({
        baselines,
        branch: 'done',
        cwd: w.primary,
        head,
      });
      expect(answer).toBe('no');
    });
  }

  test('C4 [NC-ctime] a file rewritten with the same size and time gives another key', async () => {
    const w = world();
    write(w.wt, 'artifacts/a.bin', 'aaaa');
    const file = join(w.wt, 'artifacts/a.bin');
    const then = new Date(Date.now() - DAY);
    utimesSync(file, then, then);
    const before = await evidenceOf(w);
    writeFileSync(file, 'bbbb');
    utimesSync(file, then, then);
    const after = await evidenceOf(w);
    expect(before.acceptKey).not.toBeNull();
    expect(after.acceptKey).not.toBe(before.acceptKey);
  });

  test(
    'C5 [NC-lock-race] of several that start together one takes the run lock, and never two at once',
    async () => {
      const w = world();
      const script = join(w.sb.path, 'take.ts');
      const module = resolve(
        import.meta.dirname,
        '../src/worktree-retire/run-lock.ts',
      );
      writeFileSync(
        script,
        `import {takeRunLock} from ${JSON.stringify(module)};
const [, , start, dir] = process.argv;
const won: [number, number, number][] = [];
for (let round = 0; round < 60; round++) {
  const at = Number(start) + round * 25;
  while (Date.now() < at);
  const lock = takeRunLock(dir + '/' + round, '/a/repo');
  // Not process.hrtime: under bun it starts at zero in each process.
  const from = Date.now();
  while (Date.now() < at + 12);
  if (lock.kind === 'held') { won.push([round, from, Date.now()]); lock.release(); }
}
console.log(JSON.stringify(won));
`,
      );
      const start = String(Date.now() + 1500);
      const runs = Array.from({length: 4}, () =>
        Bun.spawn([process.execPath, script, start, w.sb.path], {
          stderr: 'inherit',
        }),
      );
      const won = (
        await Promise.all(runs.map((run) => new Response(run.stdout).text()))
      ).flatMap((text) => JSON.parse(text) as [number, number, number][]);
      // On a busy Mac one may start only after another let go: that is no fault.
      const together = won.filter(([round, from, to], index) =>
        won.some(
          (other, at) =>
            at !== index &&
            other[0] === round &&
            other[1] < to &&
            from < other[2],
        ),
      );
      expect(together).toEqual([]);
      const rounds = new Set(won.map(([round]) => round));
      expect(rounds.size).toBe(60);
    },
    LONG,
  );
});

describe('D: what it kept for no reason', () => {
  test('D1 [NC-modules-unborn] a submodule never initialised, with nothing in its folder, goes', async () => {
    const w = world();
    withSubmodule(w);
    switchOn(w);
    const {code, text} = await finish(w);
    expect({code, text: code === 0 ? '' : text}).toEqual({code: 0, text: ''});
  });

  test('D2 [NC-ds-store] a lone .DS_Store', async () => {
    const w = world();
    write(w.primary, '.git/info/exclude', '.DS_Store\n');
    write(w.wt, 'src/.DS_Store', 'finder\n');
    expect(await heldBy(w)).toBe('');
  });
});

describe('E1: the caller’s git variables', () => {
  test('[NC-git-env] GIT_DIR and GIT_WORK_TREE of a sibling do not blind the checks', async () => {
    const w = world();
    write(w.wt, 'new.txt', 'mine\n');
    const sibling = initRepo(w.sb, 'sibling', {'x.txt': 'x\n'});
    const before = {...process.env};
    process.env.GIT_DIR = join(sibling, '.git');
    process.env.GIT_WORK_TREE = sibling;
    let said: string;
    try {
      said = await heldBy(w);
    } finally {
      for (const key of ['GIT_DIR', 'GIT_WORK_TREE']) {
        if (before[key] == null) Reflect.deleteProperty(process.env, key);
        else process.env[key] = before[key];
      }
    }
    expect(said).toContain('C6: 1 uncommitted or untracked path: new.txt');
  });

  test('[NC-git-env-safety] nor the proof that its commits are safe', () => {
    const w = world();
    const head = commit(w.wt, 'c.txt', 'c\n');
    const baselines = readBaselines(w.primary, 'main');
    if (!Array.isArray(baselines)) throw new Error(baselines.error);
    // A sibling clone that has the commit on its main.
    const sibling = join(w.sb.path, 'sibling');
    git(w.sb.path, ['clone', '-q', '-b', 'done', w.primary, sibling]);
    git(sibling, ['branch', '-q', '-M', 'main']);
    const before = process.env.GIT_DIR;
    process.env.GIT_DIR = join(sibling, '.git');
    try {
      const read = readBaselines(w.primary, 'main');
      expect(read).toEqual(baselines);
      expect(
        proveBranchSafe({baselines, branch: 'done', cwd: w.primary, head})
          .answer,
      ).toBe('no');
    } finally {
      if (before == null) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = before;
    }
  });
});
