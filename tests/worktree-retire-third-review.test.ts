/**
 * Every way a fresh reviewer made worktree-retire delete work, or say something
 * untrue, on 2026-12-22 (home-base-qxz04.31.7, R2 to R13). Each case loses the
 * thing on the code before it. R1, the hook, is in worktree-salvage-hook.test.ts.
 */

import type {FinishSeams} from '../src/worktree-retire/finish-one';
import type {RetireRecord} from '../src/worktree-retire/record';
import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  utimesSync,
} from 'fs';
import {dirname, join, resolve} from 'path';

import {classifyIgnored} from '../src/worktree-retire/contents';
import {copyRegular} from '../src/worktree-salvage/save';
import {git, write} from './git-fixtures';
import {
  checksOf,
  cleanWorlds,
  commit,
  evidenceOf,
  privateDir,
  world,
} from './worktree-retire-fixtures';
import {
  app,
  finish,
  heldBy,
  openBead,
  planFile,
  sweep,
  switchOn,
} from './worktree-retire-review-fixtures';

const DAY = 86_400_000;
const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const EXPO = {'app.json': '{"expo": {"name": "x"}}\n'};
const BUILDS = {
  ...EXPO,
  'Cargo.toml': '[package]\n',
  'Package.swift': '// swift\n',
};

afterEach(cleanWorlds);

/** The world's worktree with more ignored paths, such as `.husky/_/`. */
function ignoring(w: World, ...paths: string[]): void {
  write(w.primary, '.git/info/exclude', `${paths.join('\n')}\n`);
}

function link(target: string, at: string): void {
  mkdirSync(dirname(at), {recursive: true});
  symlinkSync(target, at);
}

function theRecord(w: World): RetireRecord {
  const dir = join(w.sb.path, 'state/worktree-retire/removed/primary');
  const [file, ...others] = readdirSync(dir).filter((name) =>
    name.endsWith('.json'),
  );
  expect(others).toEqual([]);
  return JSON.parse(
    readFileSync(join(dir, file ?? ''), 'utf-8'),
  ) as RetireRecord;
}

describe('R2: what a person may have written in ios/, .husky/_ and .expo/ is copied first', () => {
  const OWN = {
    '.expo/notes.md': 'mine\n',
    '.husky/_/pre-commit': 'my own hook\n',
    'android/app/google-services.json': '{}\n',
    'ios/App/Hand.swift': 'hand written\n',
    'ios/fastlane/.env': 'KEY=1\n',
  };

  test('[NC-native] files as files, links as links, and what Pods and main hold is left out', async () => {
    const w = world({files: EXPO});
    switchOn(w);
    ignoring(w, '.husky/_/', '/android/');
    for (const [path, text] of Object.entries(OWN)) write(w.wt, path, text);
    link('App/Hand.swift', join(w.wt, 'ios/link'));
    write(w.wt, 'ios/Pods/x.h', 'x\n');
    write(w.wt, '.husky/_/h', 'same\n');
    write(w.primary, '.husky/_/h', 'same\n');
    const {code, text} = await finish(w);
    expect(text).toContain('removed');
    expect(code).toBe(0);
    expect(existsSync(w.wt)).toBe(false);
    const dir = theRecord(w).saved.native ?? 'no copy';
    for (const [path, content] of Object.entries(OWN)) {
      expect(existsSync(join(dir, path)) ? path : `no copy of ${path}`).toBe(
        path,
      );
      expect(readFileSync(join(dir, path), 'utf-8')).toBe(content);
    }
    expect(readlinkSync(join(dir, 'ios/link'))).toBe('App/Hand.swift');
    expect(existsSync(join(dir, 'ios/Pods'))).toBe(false);
    expect(existsSync(join(dir, '.husky/_/h'))).toBe(false);
  });

  test('[NC-native-big] more than 20 MB of them is a hold in the plan', async () => {
    const w = world({files: EXPO});
    write(w.wt, 'ios/movie.bin', 'x'.repeat(21 * 1024 * 1024));
    expect(await heldBy(w)).toContain('so no key accepts it: ios/movie.bin');
    expect((await evidenceOf(w)).acceptKey).toBeNull();
  });

  for (const [step, tag] of [
    ['saved', 'native-recheck'],
    ['unlocked', 'native-look'],
  ] as const) {
    test(`[NC-${tag}] one that changes after "${step}" keeps the worktree`, async () => {
      const w = world({files: EXPO});
      switchOn(w);
      write(w.wt, 'ios/App/Hand.swift', 'version 1\n');
      const {code} = await finish(w, {
        seams: {
          after: (done) => {
            if (done === step) {
              write(w.wt, 'ios/App/Hand.swift', 'version 2\n');
            }
          },
        },
      });
      expect(existsSync(w.wt)).toBe(true);
      expect(code).toBe(1);
    });
  }

  test('[NC-native-copy] a copy that does not verify keeps the worktree', async () => {
    const w = world({files: EXPO});
    switchOn(w);
    write(w.wt, 'ios/App/Hand.swift', 'mine\n');
    await finish(w, {
      seams: {
        copyFile: (source, dest, mode) => {
          if (!dest.endsWith('Hand.swift')) {
            return copyRegular(source, dest, mode);
          }
          write(dirname(dest), 'Hand.swift', 'min\n');
          return {bytes: 5, sha256: 'other'};
        },
      },
    });
    expect(existsSync(w.wt)).toBe(true);
  });

  test('[NC-native-submodule] nothing is copied out of a submodule, so there it holds', () => {
    const w = world();
    write(w.wt, '.husky/_/pre-commit', 'mine\n');
    const {holds} = classifyIgnored({
      beadsAreCopied: false,
      claudeMade: true,
      declared: {ok: true, value: []},
      ignored: ['.husky/_/'],
      mainRoot: null,
      root: w.wt,
      tracked: new Set(),
    });
    expect(holds.map((entry) => entry.detail).join()).toContain('submodule');
  });
});

describe('R3: an open bead names the worktree and a folder git ignores', () => {
  for (const said of [
    'In worktree done the only good run is build/Logs/Test/Run-*.xcresult',
    '|worktree|run|\n|---|---|\n|done|build/Logs/Test/Run-1.xcresult|',
    'In done: xcodebuild -resultBundlePath=build/Logs/Test/Run-1.xcresult',
    'In done: [the run](file:///x/done/build/Logs/Test/My%20Run.xcresult)',
    'The run of done: ../done/build/Logs/Test/Run-1.xcresult',
    'In done the run is build/Logs/Test/Run-1.xcresult… keep it',
    'In done the runs are build/Logs/Test/{Run-1,Run-2}.xcresult',
    'In done: build/Logs/Test/Run-1.xcresult:42',
    'The recorder is in the ios/ folder of the done worktree',
    'Paid results are in `target/` of worktree-done',
  ]) {
    test(`[NC-need-folder] ${JSON.stringify(said)}`, async () => {
      const w = world({files: BUILDS});
      write(w.wt, 'build/info.plist', 'x\n');
      write(w.wt, 'build/Logs/Test/Run-1.xcresult/d', 'data\n');
      write(w.wt, 'ios/App/Hand.swift', 'mine\n');
      write(w.wt, 'target/release/r.csv', '1\n');
      openBead(w, said);
      expect(await heldBy(w)).toContain('C17: the open bead hb-1');
    });
  }

  test('[NC-need-not] an install, the beads and an empty folder are not needed', async () => {
    const w = world({files: EXPO});
    mkdirSync(join(w.wt, 'ios/App'), {recursive: true});
    openBead(w, 'done: run bun install for node_modules, .beads and ios');
    expect(await heldBy(w)).toBe('');
  });
});

describe('R4: the keep list', () => {
  for (const [key, says] of Object.entries({
    '/x/primary/.claude/worktrees/done': 'names no repo in ~/Dev',
    done: 'names no repo in ~/Dev',
    'gone/done': 'names no repo in ~/Dev',
    'primary/dome': 'names no worktree of primary',
    'primary/done/': 'is not <repo>/<name>',
  })) {
    test(`[NC-keep-key] ${key} keeps nothing, so everything it could mean stays`, async () => {
      const w = world();
      switchOn(w, undefined, {keep: {[key]: 'mine'}, remove: true});
      const held = await heldBy(w);
      expect(held).toContain(`C17: ${JSON.stringify(key)} on the keep list`);
      expect(held).toContain(says);
    });
  }

  test('[NC-keep-other] a key of another repo in ~/Dev holds nothing here', async () => {
    const w = world();
    const at = join(w.home, 'Dev/other/.claude/worktrees/x');
    write(w.home, 'Dev/other/.git/worktrees/x/gitdir', `${at}/.git\n`);
    switchOn(w, undefined, {keep: {'other/x': 'mine'}, remove: true});
    expect(await heldBy(w)).toBe('');
  });

  test('[NC-keep-sweep] a scheduled sweep that meets such a key removes nothing and exits 1', async () => {
    const w = world();
    const [path = ''] = app(w, ['one']);
    switchOn(w, undefined, {
      keep: {'app/two': 'mine'},
      remove: true,
      sweep: true,
    });
    const {code, text} = await sweep(w, {}, true);
    expect(text).toContain('CORRECT THE CONFIG: "app/two"');
    expect(existsSync(path)).toBe(true);
    expect(code).toBe(1);
  });

  for (const [tag, at, what] of [
    ['config-link', 'config/justin-sdk/config.json', ''],
    ['config-link', 'config/justin-sdk', ''],
    ['keeps-link', 'state/worktree-retire', 'the stored keep verdicts'],
    ['records-link', 'state/worktree-retire/removed', 'the records of'],
  ] as const) {
    test(`[NC-${tag}] ${at} is a link that leads nowhere: unreadable, not absent`, async () => {
      const w = world();
      link(join(w.sb.path, 'gone'), join(w.sb.path, at));
      const held = await heldBy(w);
      expect(held).toContain('C17: could not check');
      expect(held).toContain(what);
    });
  }
});

describe('R5: what points into the worktree', () => {
  const at = (w: World, path: string) => join(w.wt, path);
  const NO_CRON = () => ({ok: true as const, value: ''});
  const CASES: Record<string, (w: World) => FinishSeams> = {
    '[NC-pointer-bin] a link in /opt/homebrew/bin': (w) => {
      link(at(w, 'a.txt'), join(w.sb.path, 'brew/tool'));
      return {outside: {bins: [join(w.sb.path, 'brew')], crontab: NO_CRON}};
    },
    '[NC-pointer-claude] a link in ~/.claude/skills': (w) => {
      link(at(w, 'src'), join(w.home, '.claude/skills/mine'));
      return {};
    },
    '[NC-pointer-cron] the crontab': (w) => ({
      outside: {
        bins: [],
        crontab: () => ({ok: true, value: `0 * * * * ${at(w, 'run.sh')}\n`}),
      },
    }),
    '[NC-pointer-deep] a link one level inside ~/.claude/rules': (w) => {
      link(at(w, 'a.txt'), join(w.home, '.claude/rules/mine/x.md'));
      return {};
    },
    '[NC-pointer-dot] the text of ~/.zshrc': (w) => {
      write(w.home, '.zshrc', `export PATH="${at(w, 'bin')}:$PATH"\n`);
      return {};
    },
    '[NC-pointer-hook] a link in the shared git hooks': (w) => {
      link(at(w, 'a.txt'), join(w.primary, '.git/hooks/pre-commit'));
      return {};
    },
  };

  for (const [name, make] of Object.entries(CASES)) {
    test(name, async () => {
      const w = world();
      expect(await heldBy(w, {seams: make(w)})).toContain('points into it');
    });
  }

  test('[NC-pointer-unread] a crontab that cannot be read holds', async () => {
    const outside = {
      bins: [],
      crontab: () => ({error: 'crontab -l failed', ok: false as const}),
    };
    expect(await heldBy(world(), {seams: {outside}})).toContain(
      'C13: could not check',
    );
  });
});

describe('R6: the snapshots of the beads', () => {
  const HISTORY = '.beads/.br_history';
  const bead = (id: string) =>
    `${JSON.stringify({id, updated_at: '2026-12-01T00:00:00Z'})}\n`;

  test('[NC-history-largest] the largest holds a bead that the newest and main lack', async () => {
    const w = world();
    const large = `${HISTORY}/issues.20261202_000000_1.jsonl`;
    write(w.wt, large, bead('x') + bead('only-here'));
    write(w.wt, `${HISTORY}/issues.20261203_000000_1.jsonl`, bead('x'));
    const {beads} = await evidenceOf(w);
    const paths = beads?.ok === true ? beads.value.map((one) => one.path) : [];
    expect(paths).toEqual([large, '.beads/beads.db']);
  });

  test('[NC-history-odd] what br did not name is copied', async () => {
    const w = world();
    write(w.wt, `${HISTORY}/beads.db.good`, 'the good one\n');
    const {beads} = await evidenceOf(w);
    expect(JSON.stringify(beads)).toContain('beads.db.good');
  });
});

test('R7 [NC-detached-ref] a detached HEAD that only a remembered origin/main holds gets a ref', async () => {
  const w = world();
  git(w.wt, ['checkout', '-q', '--detach']);
  const sha = commit(w.wt, 'work.txt', 'mine\n');
  git(w.primary, ['update-ref', 'refs/remotes/origin/main', sha]);
  const evidence = await evidenceOf(w);
  expect(checksOf(evidence)).toEqual([]);
  expect(evidence.reflogOnly).toEqual({ok: true, value: [sha]});
});

describe('R8: exact names', () => {
  for (const path of [
    '.build/shots/a.png',
    '.expo/mine/notes.md',
    'target/my-results/r.csv',
  ]) {
    test(`[NC-top-folder] ${path}`, async () => {
      const w = world({files: BUILDS});
      write(w.wt, path, 'mine\n');
      expect(await heldBy(w)).toContain(
        `holds ${path.split('/')[1] ?? ''}, which its tool did not write`,
      );
    });
  }

  test('[NC-dynamic-version] dynamic-version.local.notes is no file of the tool', async () => {
    const w = world();
    ignoring(w, 'dynamic-version.local.*');
    write(w.wt, 'dynamic-version.local.json', '{}\n');
    write(w.wt, 'dynamic-version.local.d.ts', 'x\n');
    expect(await heldBy(w)).toBe('');
    write(w.wt, 'dynamic-version.local.notes', 'mine\n');
    expect(await heldBy(w)).toContain('dynamic-version.local.notes');
  });
});

describe('R9: built things', () => {
  for (const [tag, name] of [
    ['built-kinds', 'My.saver/x'],
    ['built-kinds', 'My.prefPane/x'],
    ['built-kinds', 'x.apks'],
    ['packed', 'MyApp-1.0.zip'],
    ['packed', 'MyApp.app.tar.xz'],
    ['packed', 'out.TGZ'],
  ] as const) {
    test(`[NC-${tag}] ${name}`, async () => {
      const w = world({files: BUILDS});
      write(w.wt, `.build/release/${name}`, 'z\n');
      expect(await heldBy(w)).toContain(name.split('/')[0] ?? name);
    });
  }

  test('[NC-packed-shipped] what every build writes and what packages ship hold nothing', async () => {
    const w = world({files: BUILDS});
    for (const path of [
      '.build/artifacts/pkg/x.zip',
      '.build/prebuilts/swift-syntax/604.0.0/x.zip',
      '.build/checkouts/pkg/fixture.tar.gz',
      '.build/release/My.framework/x',
      '.build/release/My.bundle/x',
      '.build/release/My.appex/x',
      '.build/release/x.aar',
      'ios/Pods/x.zip',
      'node_modules/pkg/x.tgz',
    ]) {
      write(w.wt, path, 'z\n');
    }
    expect(await heldBy(w)).toBe('');
  });
});

test('R10 [NC-mirror] a mirror in node_modules that somebody pushed to', async () => {
  const w = world();
  const remote = join(w.sb.path, 'remote.git');
  const mirror = join(w.wt, 'node_modules/m.git');
  git(w.sb.path, ['clone', '-q', '--bare', w.primary, remote]);
  git(w.sb.path, ['clone', '-q', '--mirror', remote, mirror]);
  expect(await heldBy(w)).toBe('');
  const mine = commit(w.primary, 'mine.txt', 'mine\n');
  git(w.primary, ['push', '-q', mirror, `${mine}:refs/heads/mywork`]);
  expect(await heldBy(w)).toContain('1 commit that no remote has now');
});

test('R11 [NC-idle-build] a file written two levels into a build folder is recent work', async () => {
  const w = world({files: BUILDS});
  write(w.wt, '.build/release/nightly.log', 'x\n');
  const now = new Date(Date.now() + 10 * DAY);
  const written = new Date(now.getTime() - DAY);
  utimesSync(join(w.wt, '.build/release/nightly.log'), written, written);
  expect(await heldBy(w, {idle: true, seams: {now}})).toContain('nightly.log');
});

test('R12 [NC-restore-native] [NC-restore-beads] [NC-restore-patch] [NC-restore-ref] the commands of the record bring back all that was saved', async () => {
  const w = world({files: EXPO});
  switchOn(w);
  write(w.wt, 'ios/App/Hand.swift', 'hand written\n');
  write(w.wt, 'a.txt', 'changed\n');
  write(w.wt, 'new.txt', 'new\n');
  write(privateDir(w), 'lint-staged_unstaged.patch', 'set aside\n');
  const lost = commit(w.wt, 'lost.txt', 'lost\n');
  git(w.wt, ['reset', '-q', '--soft', 'HEAD~1']);
  git(w.wt, ['rm', '-q', '--cached', 'lost.txt']);
  const {acceptKey} = await evidenceOf(w);
  const {text} = await finish(w, {
    accept: [`primary/done=${acceptKey ?? 'none'}`],
  });
  expect(text).not.toContain('left alone');
  expect(existsSync(w.wt)).toBe(false);
  for (const command of theRecord(w).restore) {
    const ran = Bun.spawnSync(
      ['/bin/sh', '-c', command.replace('justin-sdk-latest', `bun '${CLI}'`)],
      {cwd: w.sb.path, env: {...process.env, ...w.env}},
    );
    expect(`${ran.exitCode} ${ran.stderr.toString()}`).toStartWith('0 ');
  }
  const read = (path: string) =>
    existsSync(path) ? readFileSync(path, 'utf-8') : `${path} is not back`;
  expect(read(join(w.wt, 'ios/App/Hand.swift'))).toBe('hand written\n');
  expect(read(join(w.wt, '.beads/beads.db'))).toBe('pretend sqlite\n');
  expect(read(join(w.wt, 'a.txt'))).toBe('changed\n');
  expect(read(join(w.wt, 'new.txt'))).toBe('new\n');
  const dir = git(w.wt, ['rev-parse', '--absolute-git-dir']).trim();
  expect(read(join(dir, 'lint-staged_unstaged.patch'))).toBe('set aside\n');
  expect(git(w.primary, ['branch', '--contains', lost])).toContain(
    'retired/done/',
  );
  expect(lstatSync(w.wt).isDirectory()).toBe(true);
});

test('R13 [NC-default-branch] a default branch that is another one than the plan’s leaves the repo alone', async () => {
  const w = world();
  switchOn(w);
  const file = await planFile(w);
  git(w.primary, ['update-ref', 'refs/remotes/origin/next', 'main']);
  git(w.primary, [
    ...['symbolic-ref', 'refs/remotes/origin/HEAD'],
    'refs/remotes/origin/next',
  ]);
  const {text} = await finish(w, {paths: [], planFile: file});
  expect(text).toContain('its default branch is');
  expect(existsSync(w.wt)).toBe(true);
});
