/**
 * The second attack of 2026-12-22 on `worktree-retire` (home-base-qxz04.31.5,
 * findings F1 to F10), and the two sweeps it did not reach. Each test repeats
 * the reviewer's steps on a throwaway repo and was seen to fail on 576e4eeb.
 *
 * [NC-…] names the negative control in scripts/worktree-retire-controls.ts.
 */

import type {FinishSeams} from '../src/worktree-retire/finish-one';
import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import {basename, join, resolve} from 'path';

import {runLogCommand, SCHEDULED_LIMIT} from '../src/worktree-retire/finish';
import {runPlanCommand} from '../src/worktree-retire/plan';
import {runRunCommand} from '../src/worktree-retire/run';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {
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
  identify,
  initSubmodule,
  io,
  openBead,
  planFile,
  SEAMS,
  sweep,
  switchOn,
  withSubmodule,
} from './worktree-retire-review-fixtures';

const LONG = 300_000;
const DAY = 86_400_000;
const EXPO = {'app.json': '{"expo": {"name": "x"}}\n'};
const SWIFT = {'Package.swift': '// swift\n'};
const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

afterEach(cleanWorlds);

function verdicts(w: World, worktree: string, verdict = 'keep'): string {
  const file = join(w.sb.path, 'verdicts.json');
  writeFileSync(
    file,
    JSON.stringify([{key: null, verdict, why: 'I need it', worktree}]),
  );
  return file;
}

/** Justin types the count that `run` shows. */
async function run(w: World, file: string, seams: FinishSeams = {}) {
  const captured = io(w);
  const code = await runRunCommand(
    {planFile: file, seams: {...SEAMS, ...seams}},
    {...captured.io, isTty: true, prompt: () => Promise.resolve('1')},
  );
  return {code, text: captured.text()};
}

describe('F1: a keep verdict', () => {
  for (const name of ['Primary/done', 'primary/done ', 'primary/Done']) {
    test(`[NC-verdict-unknown] ${JSON.stringify(name)} names no worktree of the plan: refused`, async () => {
      const w = world();
      switchOn(w);
      const file = await planFile(w);
      const args = {paths: [], planFile: file, verdictsFile: verdicts(w, name)};
      const {code, text} = await finish(w, args);
      expect(existsSync(w.wt)).toBe(true);
      expect(code).toBe(2);
      expect(text).toContain(JSON.stringify(name));
      // By path too: the file may name only what is given.
      expect((await finish(w, {verdictsFile: args.verdictsFile})).code).toBe(2);
    });
  }

  for (const verdict of ['keep', 'merge']) {
    test(`[NC-keep-stored] ${verdict}, given once, holds against a later sweep, run and finish`, async () => {
      const w = world();
      const [old = ''] = app(w, ['old']);
      const file = verdicts(w, 'app/old', verdict);
      const given = await finish(w, {paths: [old], verdictsFile: file});
      expect(given.code).toBe(1);
      const swept = await sweep(w);
      expect(existsSync(old)).toBe(true);
      expect(swept.code).toBe(0);
      const later = await finish(w, {paths: [old]});
      expect(existsSync(old)).toBe(true);
      expect(later.text).toContain('I need it');
      expect(later.text).toContain('--forget-keep app/old');
    });
  }

  test('[NC-keep-stored] run leaves it too, by a plan made before the verdict', async () => {
    const w = world();
    switchOn(w);
    const file = await planFile(w);
    await finish(w, {verdictsFile: verdicts(w, 'primary/done')});
    const {code} = await run(w, file);
    expect(existsSync(w.wt)).toBe(true);
    expect(code).toBe(1);
  });

  test('[NC-keep-off] it is stored while the switch is off', async () => {
    const w = world();
    await finish(w, {verdictsFile: verdicts(w, 'primary/done')});
    switchOn(w);
    expect((await finish(w)).code).toBe(1);
    expect(existsSync(w.wt)).toBe(true);
  });

  test('[NC-page-stores] a page shows it and stores none (home-base-qxz04.31.6), so a later finish is not held', async () => {
    const w = world();
    switchOn(w);
    const plan = await planFile(w);
    const page = join(w.sb.path, 'page.html');
    const code = await runPlanCommand(
      {
        candidates: false,
        from: plan,
        paths: [],
        repo: null,
        reportFile: page,
        seams: SEAMS,
        verdictsFile: verdicts(w, 'primary/done'),
      },
      io(w).io,
    );
    expect(code).toBe(0);
    // It stays on the page, with the words of the verdict.
    expect(readFileSync(page, 'utf-8')).toContain('I need it');
    // Without the verdict a later finish is not held by what a page said.
    const later = await finish(w);
    expect({code: later.code, kept: existsSync(w.wt)}).toEqual({
      code: 0,
      kept: false,
    });
  });

  test('[NC-page-stores] and the state folder is byte for byte as it was', async () => {
    const w = world();
    const plan = await planFile(w);
    const state = join(w.sb.path, 'state');
    const files = () =>
      readdirSync(state, {recursive: true})
        .map(String)
        .sort()
        .map((path) => {
          const full = join(state, path);
          return [
            path,
            statSync(full).isFile() ? readFileSync(full, 'utf-8') : '',
          ];
        });
    const before = files();
    const args = {candidates: false, from: plan, paths: [], repo: null};
    await runPlanCommand(
      {
        ...args,
        reportFile: join(w.sb.path, 'page.html'),
        seams: SEAMS,
        verdictsFile: verdicts(w, 'primary/done'),
      },
      io(w).io,
    );
    expect(existsSync(join(w.sb.path, 'page.html'))).toBe(true);
    expect(files()).toEqual(before);
  });

  test('[NC-keep-unreadable] an unreadable file of them holds everything', async () => {
    const w = world();
    switchOn(w);
    write(w.sb.path, 'state/worktree-retire/keeps.jsonl', '{"worktree": "pri');
    const {code, text} = await finish(w);
    expect(existsSync(w.wt)).toBe(true);
    expect({code, held: text.includes('keeps.jsonl')}).toEqual({
      code: 1,
      held: true,
    });
  });

  test('[NC-keep-forget] log lists it, and --forget-keep takes it off', async () => {
    const w = world();
    switchOn(w);
    await finish(w, {verdictsFile: verdicts(w, 'primary/done')});
    const log = async () => {
      const captured = io(w);
      await runLogCommand({json: false, name: null}, captured.io);
      return captured.text();
    };
    expect(await log()).toContain('--forget-keep primary/done');
    expect(
      (await finish(w, {forgetKeep: 'primary/none', paths: []})).code,
    ).toBe(2);
    expect(
      (await finish(w, {forgetKeep: 'primary/done', paths: []})).code,
    ).toBe(0);
    expect(await log()).not.toContain('--forget-keep');
    expect((await finish(w)).code).toBe(0);
  });

  test('[NC-keep-case] the user config’s own list is read without regard to case', async () => {
    const w = world();
    switchOn(w, undefined, {keep: {'Primary/Done ': 'mine'}, remove: true});
    const {code, text} = await finish(w);
    // As that worktree, and not as a key that names nothing (R4).
    expect(text).toContain('on the keep list of the user config: mine');
    expect(code).toBe(1);
    expect(existsSync(w.wt)).toBe(true);
  });
});

test('F2 [NC-run-idle] run holds what was worked in since a plan made with --idle', async () => {
  const w = world();
  const now = new Date(Date.now() + 10 * DAY);
  const file = await planFile(w, true, now);
  expect((await evidenceOf(w, {idle: true, seams: {now}})).verdict).toBe(
    'eligible',
  );
  // Read by the real clock, it was made a moment ago.
  const {code, text} = await run(w, file);
  expect(existsSync(w.wt)).toBe(true);
  expect(code).toBe(1);
  expect(text).toContain('C14');
});

describe('F3: a leftover modules/ folder is a hold in the plan', () => {
  /** The submodule leaves the tree; its repository stays in git's private folder. */
  function leftover(w: World): string {
    withSubmodule(w);
    initSubmodule(w);
    git(w.primary, ['rm', '-q', '-f', 'sub']);
    git(w.primary, ['commit', '-qm', 'drop the submodule']);
    return join(privateDir(w), 'modules/sub');
  }
  function dropHere(w: World): void {
    git(w.wt, ['submodule', 'deinit', '-q', '-f', 'sub']);
    git(w.wt, ['merge', '-q', '--ff-only', 'main']);
  }
  const CASES: Record<string, (w: World, repo: string) => void> = {
    'a plain file in modules/': (w) => {
      write(privateDir(w), 'modules/notes.txt', 'mine\n');
    },
    'a repository with an unpushed commit and no HEAD file': (w, repo) => {
      commit(join(w.wt, 'sub'), 'only-here.txt', 'x\n');
      rmSync(join(repo, 'HEAD'));
    },
    'staged work in its index': (w) => {
      write(w.wt, 'sub/staged.txt', 'mine\n');
      git(join(w.wt, 'sub'), ['add', 'staged.txt']);
    },
  };
  for (const [name, make] of Object.entries(CASES)) {
    test(`[NC-modules-left] ${name}`, async () => {
      const w = world();
      const repo = leftover(w);
      const head = readFileSync(join(repo, 'HEAD'), 'utf-8');
      make(w, repo);
      if (!existsSync(join(repo, 'HEAD'))) write(repo, 'HEAD', head);
      dropHere(w);
      if (name.includes('no HEAD')) rmSync(join(repo, 'HEAD'));
      switchOn(w);
      expect(await heldBy(w)).toContain("kept in git's private folder");
      const {code} = await finish(w);
      expect(existsSync(repo)).toBe(true);
      expect(code).toBe(1);
    });
  }

  test('[NC-modules-left] an empty modules/, which git refuses too', async () => {
    const w = world();
    mkdirSync(join(privateDir(w), 'modules'));
    expect(await heldBy(w)).toContain('C8');
  });

  for (const [name, path] of Object.entries({
    '[NC-modules-beside] a file beside a verified submodule’s repository':
      'modules/notes.txt',
    '[NC-modules-strange] a file in its repository': 'modules/sub/notes.txt',
    '[NC-modules-strange] a hook in its repository':
      'modules/sub/hooks/pre-push',
    '[NC-modules-strange] a leftover inside its repository':
      'modules/sub/modules/old/x',
  })) {
    test(name, async () => {
      const w = world();
      withSubmodule(w);
      initSubmodule(w);
      expect(await heldBy(w)).toBe('');
      write(privateDir(w), path, 'mine\n');
      expect(await heldBy(w)).toContain('C8');
    });
  }
});

describe('F4: work in a clone that a tool made', () => {
  function clone(w: World): {bare: string; repo: string} {
    const source = initRepo(w.sb, 'dep', {'d.txt': 'd\n'});
    const bare = join(w.sb.path, 'dep.git');
    git(w.sb.path, ['clone', '-q', '--bare', source, bare]);
    const repo = join(w.wt, 'ios/build/checkouts/dep');
    git(w.sb.path, ['clone', '-q', `file://${bare}`, repo]);
    identify(repo);
    return {bare, repo};
  }

  test('[NC-clone-remote-now] a commit that was pushed, and that the remote has no more', async () => {
    const w = world({files: EXPO});
    const {bare, repo} = clone(w);
    expect(await heldBy(w)).toBe('');
    commit(repo, 'only-here.txt', 'x\n');
    git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/fix']);
    expect(await heldBy(w)).toBe('');
    git(bare, ['update-ref', '-d', 'refs/heads/fix']);
    expect(await heldBy(w)).toContain('ios/build/checkouts/dep/');
  });

  test('[NC-clone-hidden] an edit hidden by assume-unchanged', async () => {
    const w = world({files: EXPO});
    const {repo} = clone(w);
    write(repo, 'd.txt', 'my edit\n');
    git(repo, ['update-index', '--assume-unchanged', 'd.txt']);
    expect(await heldBy(w)).toContain('ios/build/checkouts/dep/');
  });

  test('[NC-reflog-remembered] a commit only the worktree’s reflog and a remembered remote branch name gets a ref', async () => {
    const w = world();
    const bare = join(w.sb.path, 'origin.git');
    git(w.sb.path, ['clone', '-q', '--bare', w.primary, bare]);
    git(w.primary, ['remote', 'add', 'origin', bare]);
    const sha = commit(w.wt, 'only-here.txt', 'x\n');
    git(w.wt, ['push', '-q', 'origin', 'HEAD:refs/heads/fix']);
    git(w.wt, ['reset', '-q', '--hard', 'main']);
    git(bare, ['update-ref', '-d', 'refs/heads/fix']);
    const {reflogOnly} = await evidenceOf(w);
    expect(reflogOnly).toEqual({ok: true, value: [sha]});
  });
});

describe('F5: an open bead that names a path git ignores', () => {
  const NAMES: [string, string, string][] = [
    [
      'build/Logs/Test/Run.xcresult/data',
      'the failing run is build/Logs/Test/Run.xcresult in the done worktree',
      'names build',
    ],
    ['ios/App/Hand.swift', 'done: see `ios/App/Hand.swift`.', 'names ios'],
    ['ios/App/Hand.swift', 'see .claude/worktrees/done/ios', 'names ios'],
    ['ios/My App/Hand.swift', 'done: "ios/My App/Hand.swift"', 'names ios'],
    ['ios/App/Hand.swift', 'done: IOS/app/hand.swift', 'names ios'],
  ];
  for (const [path, notes, says] of NAMES) {
    test(`[NC-need-any] ${notes}`, async () => {
      const w = world({files: EXPO});
      write(w.wt, path, 'mine\n');
      for (const item of ['Index.noindex', 'ModuleCache.noindex']) {
        if (path.startsWith('build/')) write(w.wt, `build/${item}/x`, 'x\n');
      }
      expect(await heldBy(w)).toBe('');
      openBead(w, notes);
      const held = await heldBy(w);
      expect(held).toContain('C17');
      expect(held).toContain(says);
    });
  }

  test('a tracked path, a program in node_modules/.bin and the copied beads hold nothing', async () => {
    const w = world();
    write(w.wt, 'node_modules/.bin/tool', 'x\n');
    mkdirSync(join(w.wt, 'target/empty'), {recursive: true});
    openBead(
      w,
      'done: src/kept.txt, ./node_modules/.bin/tool, target/empty and .beads/beads.db',
    );
    expect(await heldBy(w)).toBe('');
  });

  test('[NC-need-agent] an agent’s worktree, named by the start of its id', async () => {
    const w = world();
    const path = addLinkedWorktree(
      w.primary,
      join(w.primary, '.claude/worktrees/agent-a73eec6641692722a'),
      'worktree-agent-a73eec6641692722a',
    );
    write(path, 'tmp/paid.json', 'x\n');
    openBead(w, 'The paid runs are in tmp/ of agent a73eec66');
    const {holds} = await evidenceOf(w, {paths: [path]});
    expect(holds.map((entry) => entry.check)).toEqual(['C17']);
    openBead(w, 'tmp/ of agent a73eec6');
    expect((await evidenceOf(w, {paths: [path]})).holds).toEqual([]);
  });
});

describe('F6: signing files, and plain files at the top of a tool’s folder', () => {
  for (const [name, tag] of [
    ['upload.key', 'shipped'],
    ['AuthKey.PEM', 'shipped'],
    ['dist.cer', 'shipped'],
    ['key.properties', 'gradle'],
    ['release.keystore.bak', 'anywhere'],
    ['upload.jks.old', 'anywhere'],
  ]) {
    test(`[NC-signing-${tag}] ${name}`, async () => {
      const w = world({files: EXPO});
      write(w.wt, `ios/App/${name}`, 'secret\n');
      expect(await heldBy(w)).toContain(`holds signing files: App/${name}`);
    });
  }

  test('[NC-signing-package] certificates that packages ship hold nothing', async () => {
    const w = world({files: EXPO});
    write(w.wt, 'node_modules/pkg/test/key.pem', 'public\n');
    write(w.wt, 'ios/Pods/gRPC/roots.pem', 'public\n');
    expect(await heldBy(w)).toBe('');
  });

  test('[NC-top-dot] a dot file no package manager writes', async () => {
    const w = world({files: SWIFT});
    write(w.wt, 'node_modules/.package-lock.json', '{}\n');
    write(w.wt, '.build/workspace-state.json', '{}\n');
    write(w.wt, '.build/.buildSystem_debug', 'x\n');
    expect(await heldBy(w)).toBe('');
    write(w.wt, 'node_modules/.env.mine', 'secret\n');
    expect(await heldBy(w)).toContain('node_modules/: holds .env.mine');
    write(w.wt, '.build/results.json', '{}\n');
    write(w.wt, '.build/.notes', 'mine\n');
    expect(await heldBy(w)).toContain('.build/: holds .notes');
  });
});

test('F8 [NC-half-removed] a worktree whose removal was cut off, and what is left of it', async () => {
  const w = world();
  write(w.wt, 'tmp/x', 'x\n');
  rmSync(join(w.wt, '.git'));
  const held = await heldBy(w);
  expect(held).toMatch(/half removed, \d+ files left at /u);
  expect(held).toContain(w.wt);
  rmSync(w.wt, {recursive: true});
  expect(await heldBy(w)).toBe('C1: directory is gone');
});

test('F9 [NC-run-switch-text] the help of run says that the switch does not cover it', () => {
  const ran = Bun.spawnSync(['bun', CLI, 'worktree-retire', 'run', '--help']);
  expect(ran.stdout.toString().replaceAll(/\s+/gu, ' ')).toContain(
    'The remove switch does NOT cover run',
  );
});

test(
  'F10 [NC-change-too-big] an accepted change over 20 MB is left alone, and the batch goes on',
  async () => {
    const w = world();
    switchOn(w);
    const big = addLinkedWorktree(w.primary, join(w.sb.path, 'big'), 'big');
    const small = addLinkedWorktree(w.primary, join(w.sb.path, 'small'), 's');
    const [, evidence] = [0, await evidenceOf(w, {paths: [small]})];
    expect(evidence.verdict).toBe('eligible');
    write(big, 'big.bin', 'x'.repeat(21 * 1024 * 1024));
    const {holds} = await evidenceOf(w, {paths: [big]});
    const key = holds[0]?.acceptKey ?? '0000000000000000';
    const {code, text} = await finish(w, {
      accept: [`primary/big=${key}`],
      paths: [big, small],
    });
    expect(text).toContain('so no key accepts it');
    expect(existsSync(big)).toBe(true);
    expect(existsSync(small)).toBe(false);
    expect(code).toBe(1);
    const state = join(w.sb.path, 'state/worktree-retire/removed/primary');
    expect(readdirSync(state).some((name) => name.includes('big'))).toBe(false);
  },
  LONG,
);

describe('the sweep the reviewer did not reach', () => {
  test(
    '[NC-sweep-limit] 42 are ready: the daily job takes 40, says so, and the next one takes the rest',
    async () => {
      const w = world();
      const names = Array.from(
        {length: SCHEDULED_LIMIT + 2},
        (_, index) => `w${String(index).padStart(2, '0')}`,
      );
      const paths = app(w, names);
      const first = await sweep(w, {}, true);
      expect(first.code).toBe(0);
      expect(first.text).toContain('Ready: 42. This run takes the oldest 40');
      expect(paths.filter((path) => existsSync(path))).toHaveLength(2);
      const second = await sweep(w, {}, true);
      expect(second.code).toBe(0);
      expect(paths.filter((path) => existsSync(path))).toEqual([]);
    },
    LONG,
  );

  test(
    '[NC-sweep-middle] one breaks in the middle: the job is red, and the rest are tried and named',
    async () => {
      const w = world();
      const paths = app(w, ['w1', 'w2', 'w3']);
      let recorded = 0;
      const {code, text} = await sweep(
        w,
        {
          after: (step) => {
            if (step !== 'recorded') return;
            recorded += 1;
            // Whichever comes second is written to while it is being saved.
            if (recorded === 2) {
              for (const path of paths.filter((one) => existsSync(one))) {
                write(path, 'late.txt', `${basename(path)}\n`);
              }
            }
          },
        },
        true,
      );
      expect(code).toBe(1);
      expect(paths.filter((path) => existsSync(path))).toHaveLength(2);
      expect(text).toContain('3 of 3');
      expect(text).toContain('it changed while it was being saved');
    },
    LONG,
  );
});
