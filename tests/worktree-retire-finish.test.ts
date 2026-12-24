/**
 * `worktree-retire finish`, `sweep` and `log` (home-base-qxz04.31.2). Everything
 * runs on throwaway repos under the OS temp folder, with HOME and every XDG
 * folder inside it, so no test sees Justin's config, state or archives.
 *
 * [NC-…] names the negative control in scripts/worktree-retire-controls.ts.
 */

import type {FinishSeams, Step} from '../src/worktree-retire/finish-one';
import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {createHash} from 'crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import {join, resolve} from 'path';
import * as ts from 'typescript';

import {PLAIN_STYLE} from '../src/cli-style';
import {
  type FinishCommandArgs,
  runFinishCommand,
  runLogCommand,
  runSweepCommand,
} from '../src/worktree-retire/finish';
import {runPlanCommand} from '../src/worktree-retire/plan';
import {takeRunLock} from '../src/worktree-retire/run-lock';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {
  cleanWorlds,
  commit,
  DEAD_PID,
  evidenceOf,
  lock,
  NO_PROCESS,
  privateDir,
  PS,
  START,
  world,
} from './worktree-retire-fixtures';
import {runCommand} from './worktree-retire-review-fixtures';

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const MODULE = resolve(import.meta.dirname, '..', 'src', 'worktree-retire');
const LONG = 120_000;

afterEach(cleanWorlds);

const SEAMS: FinishSeams = {
  readProcesses: () => ({ok: true, value: NO_PROCESS}),
  runPs: PS,
};

function io(w: World) {
  const out: string[] = [];
  const push = (text: string) => {
    out.push(text);
    return Promise.resolve();
  };
  return {
    io: {
      cwd: w.primary,
      env: w.env,
      stderr: push,
      stderrStyle: PLAIN_STYLE,
      stdout: push,
      stdoutStyle: PLAIN_STYLE,
    },
    text: () => out.join(''),
  };
}

function configure(w: World, own: Record<string, unknown>): void {
  write(
    w.sb.path,
    'config/justin-sdk/config.json',
    JSON.stringify({componentConfig: {'worktree-retire': own}}),
  );
}

async function finish(
  w: World,
  args: Partial<FinishCommandArgs> = {},
): Promise<{code: number; text: string}> {
  const captured = io(w);
  const code = await runFinishCommand(
    {
      accept: [],
      dryRun: false,
      limit: null,
      paths: args.planFile == null ? [w.wt] : [],
      planFile: null,
      verdictsFile: null,
      ...args,
      seams: {...SEAMS, ...args.seams},
    },
    captured.io,
  );
  return {code, text: captured.text()};
}

async function log(w: World, name: string | null = null): Promise<string> {
  const captured = io(w);
  await runLogCommand({json: false, name}, captured.io);
  return captured.text();
}

interface Recorded {
  notSaved: {path: string}[];
  restore: string[];
  saved: {privateFiles: string[]};
  state: string;
}

function records(w: World): Recorded[] {
  const dir = join(w.sb.path, 'state/worktree-retire/removed/primary');
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map(
      (name) => JSON.parse(readFileSync(join(dir, name), 'utf-8')) as Recorded,
    );
}

/** Path to mode and content, of everything under `root` but `skip`. */
function contents(root: string, skip: readonly string[] = []) {
  const found: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir))) {
      const rel = join(dir, name);
      if (skip.includes(rel)) continue;
      const stat = lstatSync(join(root, rel));
      if (stat.isDirectory()) {
        // Named too, so that a new empty folder is a difference.
        found[rel] = 'folder';
        walk(rel);
      } else if (stat.isSymbolicLink()) {
        found[rel] = `link ${readlinkSync(join(root, rel))}`;
      } else {
        const bytes = readFileSync(join(root, rel));
        found[rel] =
          `${stat.mode.toString(8)} ${createHash('sha256').update(bytes).digest('hex')}`;
      }
    }
  };
  if (existsSync(root)) walk('');
  return found;
}

/** Modified, staged, staged and edited again, deleted, new, executable, linked, odd names. */
function dirty(w: World): void {
  write(w.wt, 'a.txt', 'changed\n');
  write(w.wt, 'package.json', '{"staged": 1}\n');
  git(w.wt, ['add', 'package.json']);
  write(w.wt, 'package.json', '{"staged": 2}\n');
  rmSync(join(w.wt, 'b.txt'));
  write(w.wt, 'new/plain.txt', 'new\n');
  write(w.wt, 'staged-new.txt', 'staged new\n');
  git(w.wt, ['add', 'staged-new.txt']);
  write(w.wt, 'tool.sh', '#!/bin/sh\n');
  chmodSync(join(w.wt, 'tool.sh'), 0o755);
  symlinkSync('a.txt', join(w.wt, 'link'));
  write(w.wt, "odd 'name' $x\n—é.txt", 'odd\n');
  writeFileSync(join(w.wt, 'binary.bin'), Buffer.from([0, 255, 10, 13, 0]));
}

async function keyOf(w: World): Promise<string> {
  const {acceptKey} = await evidenceOf(w);
  if (acceptKey == null) throw new Error('no accept key');
  return `primary/done=${acceptKey}`;
}

/** Run each command a record prints, with this checkout's SDK and not the published one. */
function restore(w: World, commands: readonly string[]): void {
  for (const command of commands) runCommand(w, command);
}

describe('the round trip', () => {
  test(
    '[NC-change] held; accepted with its key it goes; its record brings every file back',
    async () => {
      // Enrolled, so the record names the repo's own SDK: here this checkout's.
      const w = world({
        files: {
          'justin-sdk.config.json': '{}\n',
          'package.json': JSON.stringify({
            scripts: {'justin-sdk': `bun ${CLI}`},
          }),
        },
      });
      configure(w, {remove: true});
      dirty(w);
      // `bun run justin-sdk` runs from the main checkout, whose script is whole.
      const kept = ['.git', '.beads', 'node_modules'];
      const before = contents(w.wt, kept);
      const head = git(w.wt, ['rev-parse', 'HEAD']);

      const held = await finish(w);
      expect(held.code).toBe(1);
      expect(held.text).toContain('C6: 9 uncommitted or untracked paths');
      expect(existsSync(w.wt)).toBe(true);

      const gone = await finish(w, {accept: [await keyOf(w)]});
      expect(gone.text).toContain('Removed: 1');
      expect(gone.code).toBe(0);
      expect(existsSync(w.wt)).toBe(false);
      expect(await log(w)).toContain('worktree-salvage restore');

      restore(w, records(w)[0]?.restore ?? []);
      expect(contents(w.wt, kept)).toEqual(before);
      expect(git(w.wt, ['rev-parse', 'HEAD'])).toBe(head);
      expect(git(w.wt, ['branch', '--show-current']).trim()).toBe('done');
    },
    LONG,
  );

  test(
    '[NC-old-key] a file changed after the key was given refuses the key',
    async () => {
      const w = world();
      configure(w, {remove: true});
      dirty(w);
      const accept = [await keyOf(w)];
      write(w.wt, 'a.txt', 'changed more\n');
      const result = await finish(w, {accept});
      expect(result.code).toBe(1);
      expect(result.text).toContain('does not match what is there now');
      expect(contents(w.wt)['a.txt']).toBeDefined();
    },
    LONG,
  );

  test(
    '[NC-force-lock] a bun.lock that bun install rewrote goes, and its record brings it back',
    async () => {
      const w = world();
      configure(w, {remove: true});
      write(w.wt, 'bun.lock', 'new lock\n');
      const gone = await finish(w);
      expect(gone.text).toContain('--force: only bun install changed bun.lock');
      expect(gone.code).toBe(0);
      restore(w, records(w)[0]?.restore ?? []);
      expect(readFileSync(join(w.wt, 'bun.lock'), 'utf-8')).toBe('new lock\n');
    },
    LONG,
  );

  test(
    '[NC-private-copy] an accepted patch lint-staged set aside is in the record',
    async () => {
      const w = world();
      configure(w, {remove: true});
      write(privateDir(w), 'lint-staged_unstaged.patch', 'my edits\n');
      expect((await finish(w)).text).toContain(
        'C4: lint-staged_unstaged.patch',
      );
      expect((await finish(w, {accept: [await keyOf(w)]})).code).toBe(0);
      const [copy = ''] = records(w)[0]?.saved.privateFiles ?? [];
      expect(readFileSync(copy, 'utf-8')).toBe('my edits\n');
    },
    LONG,
  );

  test(
    'what goes unsaved is listed: tmp/, and an accepted folder',
    async () => {
      const w = world();
      configure(w, {archiveTmp: false, remove: true});
      write(w.wt, 'tmp/run/out.txt', 'x\n');
      write(w.wt, 'artifacts/shot.png', 'x\n');
      expect((await finish(w, {accept: [await keyOf(w)]})).code).toBe(0);
      const listed = records(w)[0]?.notSaved.map((file) => file.path) ?? [];
      expect(listed).toContain('tmp/run/out.txt');
      expect(listed).toContain('artifacts/shot.png');
    },
    LONG,
  );
});

describe('the switch', () => {
  /** Everything a run could write to: the repo with its worktree, archive, state, config. */
  const everything = (w: World) => contents(w.sb.path);

  test(
    '[NC-switch] off, finish and sweep print what they would do and write nothing',
    async () => {
      const w = world();
      lock(w, `claude session x (pid ${DEAD_PID} start ${START})`);
      write(w.wt, 'bun.lock', 'new lock\n');
      const app = initRepo(w.sb, 'home/Dev/app', {
        '.gitignore': 'x\n',
        a: '1\n',
      });
      addLinkedWorktree(app, join(app, '.claude/worktrees/old'), 'old');
      const before = everything(w);
      const off = await finish(w);
      expect(off.text).toContain('NOTHING IS REMOVED OR WRITTEN: switched off');
      expect(off.text).toContain('Would be removed: 1');
      expect(off.text).toContain('clear stale lock');
      expect(off.code).toBe(0);
      const captured = io(w);
      const later = new Date(Date.now() + 10 * 86_400_000);
      const seams = {...SEAMS, now: later};
      expect(await runSweepCommand({dryRun: false, seams}, captured.io)).toBe(
        0,
      );
      expect(captured.text()).toContain('switched off: remove and sweep');
      expect(captured.text()).toContain('app/old');
      expect(everything(w)).toEqual(before);
      // Control: on, --dry-run still writes nothing in them; without it, it does.
      configure(w, {remove: true});
      const on = everything(w);
      expect((await finish(w, {dryRun: true})).text).toContain('a dry run');
      expect(everything(w)).toEqual(on);
      expect((await finish(w)).code).toBe(0);
      expect(everything(w)).not.toEqual(on);
    },
    LONG,
  );

  test(
    '[NC-user-only] a repo’s own config turns nothing on, and an unreadable user config is off',
    async () => {
      const own = {generated: {primary: ['artifacts/']}, remove: true};
      const w = world({
        files: {
          'justin-sdk.config.json': JSON.stringify({
            componentConfig: {'worktree-retire': own},
          }),
        },
      });
      expect((await finish(w)).text).toContain('switched off');
      write(w.wt, 'artifacts/a', 'x\n');
      expect((await finish(w)).text).toContain('C9: artifacts/');
      rmSync(join(w.wt, 'artifacts'), {recursive: true});
      write(w.sb.path, 'config/justin-sdk/config.json', '{ not json');
      expect((await finish(w)).text).toContain('counts as switched off');
      expect(existsSync(w.wt)).toBe(true);
      // Control: the user's file does turn it on.
      configure(w, own);
      expect((await finish(w)).code).toBe(0);
    },
    LONG,
  );

  test(
    '[NC-sweep-switch] sweep needs both keys; on, it takes only what is idle for 3 days',
    async () => {
      const w = world();
      const app = initRepo(w.sb, 'home/Dev/app', {
        '.gitignore': 'x\n',
        a: '1\n',
      });
      const old = addLinkedWorktree(
        app,
        join(app, '.claude/worktrees/old'),
        'old',
      );
      const sweep = async (now?: Date) => {
        const captured = io(w);
        const seams = {...SEAMS, now};
        const code = await runSweepCommand({dryRun: false, seams}, captured.io);
        return {code, text: captured.text()};
      };
      const later = new Date(Date.now() + 4 * 86_400_000);
      configure(w, {remove: true});
      expect((await sweep(later)).text).toContain('switched off: sweep is not');
      expect(existsSync(old)).toBe(true);
      configure(w, {remove: true, sweep: true});
      expect((await sweep()).code).toBe(0);
      expect(existsSync(old)).toBe(true);
      expect((await sweep(later)).code).toBe(0);
      expect(existsSync(old)).toBe(false);
    },
    LONG,
  );
});

/** Act right after one step. */
function at(wanted: Step, act: () => void) {
  return (step: Step) => {
    if (step === wanted) act();
  };
}
/** Each one breaks a step. The worktree is named, it is whole, and the run stops. */
const FAILURES: {
  accept?: true;
  break: (w: World) => FinishSeams;
  name: string;
  says: string;
}[] = [
  {
    break: () => ({
      copyFile: () => {
        throw new Error('disk error');
      },
    }),
    name: 'a save that fails',
    says: 'copying .beads/beads.db failed: disk error',
  },
  {
    break: () => ({
      copyFile: (source, dest) => {
        writeFileSync(dest, 'other bytes\n');
        const bytes = readFileSync(source);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return {bytes: bytes.length, sha256};
      },
    }),
    name: '[NC-copy] a copy that differs',
    says: 'does not match what was read',
  },
  {
    accept: true,
    break: () => ({
      salvage: {readIndexBlob: () => ({error: 'no blob', ok: false})},
    }),
    name: 'an accepted change that cannot be saved',
    says: 'the uncommitted change could not be saved',
  },
  {
    break: () => ({freeBytes: () => 10}),
    name: '[NC-space] no free space',
    says: 'only 10 bytes free',
  },
  {
    break: () => ({freeBytes: () => null}),
    name: 'free space that cannot be measured',
    says: 'could not be measured',
  },
  {
    break: (w) => ({
      after: at('saved', () => {
        chmodSync(
          join(w.sb.path, 'state/worktree-retire/removed/primary'),
          0o555,
        );
      }),
    }),
    name: '[NC-record] a record that cannot be written',
    says: 'its record could not be written',
  },
  {
    break: (w) => ({
      after: at('recorded', () => {
        write(w.wt, '.beads/beads.db', 'pretend sqlitE\n');
      }),
    }),
    name: '[NC-changed-after] a beads file that changes after the save',
    says: '.beads/beads.db changed after the copy',
  },
  {
    accept: true,
    break: (w) => ({
      after: at('recorded', () => {
        write(w.wt, 'a.txt', 'changed yet again\n');
      }),
    }),
    name: 'an accepted file that changes after the save',
    says: 'accept key: was',
  },
  {
    break: (w) => ({
      after: at('recorded', () => {
        write(w.wt, 'late.txt', 'late\n');
      }),
    }),
    name: 'a file that appears after the save',
    says: 'late.txt',
  },
  {
    break: (w) => {
      let handles = NO_PROCESS;
      return {
        after: at('recorded', () => {
          handles = [
            ...NO_PROCESS,
            {command: 'zsh', fd: 'cwd', path: w.wt, pid: 77},
          ];
        }),
        readProcesses: () => ({ok: true, value: handles}),
      };
    },
    name: '[NC-second-reading] a process that starts in it after the save',
    says: 'in use: pid 77',
  },
  {
    accept: true,
    break: (w) => ({
      after: at('checked', () => {
        write(w.wt, 'late.txt', 'late\n');
      }),
    }),
    name: '[NC-last-look] a file that appears after the second reading, where --force would take it',
    says: 'changed since: ?? late.txt',
  },
  {
    break: (w) => ({
      after: at('checked', () => {
        write(w.wt, '.env.local', 'KEY=1\n');
      }),
    }),
    name: '[NC-last-look] an ignored file that appears after the second reading',
    says: 'ignored files changed: .env.local',
  },
  {
    break: (w) => {
      lock(w, `claude session x (pid ${DEAD_PID} start ${START})`);
      return {
        after: at('checked', () => {
          write(privateDir(w), 'locked', 'claude session y (pid 1 start now)');
        }),
      };
    },
    name: '[NC-new-lock] a new session’s lock in place of the stale one',
    says: 'its lock changed',
  },
];

describe('a failure keeps the worktree, and stops the run once its removal had started', () => {
  for (const c of FAILURES) {
    test(
      c.name,
      async () => {
        const w = world();
        configure(w, {remove: true});
        if (c.accept === true) dirty(w);
        const next = addLinkedWorktree(
          w.primary,
          join(w.primary, '.claude/worktrees/next'),
          'next',
        );
        const seams = c.break(w);
        const accept = c.accept === true ? [await keyOf(w)] : [];
        const result = await finish(w, {accept, paths: [w.wt, next], seams});
        expect(result.code).toBe(1);
        expect(result.text).toContain('done: left alone');
        expect(result.text).toContain(`is still at ${w.wt}`);
        expect(result.text).toContain(c.says);
        // The next one had its own turn (home-base-qxz04.31.8, K4).
        expect(result.text).toContain('2 of 2  next: ');
        expect(readFileSync(join(w.wt, 'src/kept.txt'), 'utf-8')).toBe(
          'tracked\n',
        );
      },
      LONG,
    );
  }

  test(
    '[NC-stop] a removal that fails half-way: what is left is named, and the run stops',
    async () => {
      const w = world();
      configure(w, {remove: true});
      const next = addLinkedWorktree(
        w.primary,
        join(w.primary, '.claude/worktrees/next'),
        'next',
      );
      const after = at('checked', () => {
        chmodSync(join(w.wt, 'node_modules/pkg'), 0o555);
      });
      const seams = {after};
      const result = await finish(w, {paths: [w.wt, next], seams});
      expect(result.code).toBe(1);
      expect(result.text).toContain(`left on disk: ${w.wt}`);
      expect(result.text).toContain('1 worktree not tried');
      expect(existsSync(next)).toBe(true);
      expect(records(w)[0]?.state).toBe('failed');
      expect(await log(w)).toContain('the removal FAILED');
    },
    LONG,
  );
});

/** The end of the process: no step after it may run, so it must not be caught. */
function killed(): never {
  throw Object.assign(new Error('killed'), {name: 'InterlockRefusal'});
}

describe('two at once, and a run that dies', () => {
  test(
    '[NC-run-lock] a second finish of the same worktree refuses, and the first one works',
    async () => {
      const w = world();
      configure(w, {remove: true});
      let second = Promise.resolve({code: -1, text: ''});
      const seams = {
        after: at('saved', () => {
          second = finish(w);
        }),
      };
      const first = await finish(w, {seams});
      expect((await second).text).toContain('another finish is at work');
      expect((await second).code).toBe(1);
      expect(first.code).toBe(0);
      expect(existsSync(w.wt)).toBe(false);
    },
    LONG,
  );

  test(
    'the lock of another process holds, and goes with that process however it ends',
    async () => {
      const w = world();
      const script = join(w.sb.path, 'hold.ts');
      writeFileSync(
        script,
        `import {takeRunLock} from ${JSON.stringify(join(MODULE, 'run-lock.ts'))};\n// Kept, or bun collects it and the lock goes with it.\nglobalThis.lock = takeRunLock(${JSON.stringify(w.sb.path)}, '/r');\nconsole.log(globalThis.lock.kind);\nsetInterval(() => {}, 1000);\n`,
      );
      const child = Bun.spawn(['bun', script], {stdout: 'pipe'});
      try {
        const {value} = await child.stdout.getReader().read();
        expect(new TextDecoder().decode(value)).toBe('held\n');
        expect(takeRunLock(w.sb.path, '/r').kind).toBe('busy');
        const other = takeRunLock(w.sb.path, '/another-repo');
        expect(other.kind).toBe('held');
      } finally {
        // A helper left running holds this run's output open, and whoever waits
        // for that waits for ever.
        child.kill('SIGKILL');
      }
      await child.exited;
      expect(takeRunLock(w.sb.path, '/r').kind).toBe('held');
    },
    LONG,
  );

  for (const [step, words, stays] of [
    ['saved', 'before its record', true],
    ['recorded', 'interrupted: the run ended before', true],
    ['removed', 'the folder is gone, and this run ended before it', false],
  ] as const) {
    test(
      `killed after "${step}": log says what is true`,
      async () => {
        const w = world();
        configure(w, {remove: true});
        const after = at(step, killed);
        let died = '';
        try {
          await finish(w, {seams: {after}});
        } catch (error) {
          died = String(error);
        }
        expect(died).toContain('killed');
        expect(existsSync(w.wt)).toBe(stays);
        expect((await log(w)).replaceAll(/\s+/gu, ' ')).toContain(words);
        // Nothing is left locked: the same call then works, or finds it gone.
        expect((await finish(w)).code).toBe(stays ? 0 : 2);
      },
      LONG,
    );
  }

  test(
    '[NC-branch] a branch another session moved: said, and the commit keeps a name',
    async () => {
      const w = world();
      configure(w, {remove: true});
      const head = git(w.wt, ['rev-parse', 'HEAD']).trim();
      const seams = {
        after: at('removed', () => {
          git(w.primary, ['update-ref', 'refs/heads/done', 'HEAD~1']);
        }),
      };
      const result = await finish(w, {seams});
      expect(result.code).toBe(1);
      expect(result.text).toContain('its branch done no longer names');
      const ref = `refs/retired-worktrees/done/${head}`;
      expect(git(w.primary, ['rev-parse', ref]).trim()).toBe(head);
    },
    LONG,
  );

  test(
    'a record folder that already exists is left as it is, and another name is used',
    async () => {
      const w = world();
      configure(w, {remove: true});
      const now = new Date();
      const dir = join(w.sb.path, 'state/worktree-retire/removed/primary');
      const first = await finish(w, {
        seams: {
          after: at('saved', killed),
          now,
        },
      }).catch(String);
      expect(first).toContain('killed');
      const [taken = ''] = readdirSync(dir);
      write(join(dir, taken), 'mine.txt', 'mine\n');
      expect((await finish(w, {seams: {now}})).code).toBe(0);
      expect(readdirSync(dir)).toContain(`${taken}-2.json`);
      expect(readdirSync(join(dir, taken))).toContain('mine.txt');
    },
    LONG,
  );
});

describe('finish --plan', () => {
  test(
    '[NC-verdict] takes the oldest first, up to --limit, and accepts exactly the keys marked junk',
    async () => {
      const w = world();
      configure(w, {remove: true});
      const add = (name: string, date: string) => {
        const path = addLinkedWorktree(
          w.primary,
          join(w.primary, '.claude/worktrees', name),
          name,
        );
        process.env.GIT_COMMITTER_DATE = date;
        try {
          commit(path, `${name}.txt`, name);
        } finally {
          delete process.env.GIT_COMMITTER_DATE;
        }
        git(w.primary, ['merge', '-q', '--no-edit', name]);
        return realpathSync(path);
      };
      const young = add('young', '2026-12-01T00:00:00Z');
      const old = add('old', '2026-01-01T00:00:00Z');
      const junk = add('junk', '2025-01-01T00:00:00Z');
      const merge = add('merge', '2024-01-01T00:00:00Z');
      for (const path of [junk, merge]) write(path, 'a.txt', 'edited\n');
      const captured = io(w);
      await runPlanCommand(
        {candidates: true, paths: [], repo: w.primary, seams: SEAMS},
        captured.io,
      );
      const dir = join(w.sb.path, 'state/worktree-retire/plans');
      const planFile = join(dir, readdirSync(dir)[0] ?? '');
      const text = readFileSync(planFile, 'utf-8');
      const plan = JSON.parse(text) as {
        repos: {worktrees: {acceptKey: string; name: string}[]}[];
      };
      const verdictsFile = join(w.sb.path, 'verdicts.json');
      const verdicts = (plan.repos[0]?.worktrees ?? [])
        .filter((entry) => ['junk', 'merge'].includes(entry.name))
        .map(({acceptKey, name}) => ({
          key: acceptKey,
          verdict: name,
          why: 'looked at it',
          worktree: `primary/${name}`,
        }));
      writeFileSync(verdictsFile, JSON.stringify(verdicts));
      const two = await finish(w, {limit: 2, planFile, verdictsFile});
      expect(two.text).toContain('4 may go, 1 held');
      expect([junk, old, young, merge].map((p) => existsSync(p))).toEqual([
        false,
        false,
        true,
        true,
      ]);
      // What changed since the plan is left alone.
      write(young, 'late.txt', 'late\n');
      const rest = await finish(w, {planFile, verdictsFile});
      expect(rest.text).toContain('changed since the plan');
      expect(existsSync(young)).toBe(true);
      expect(existsSync(merge)).toBe(true);
    },
    LONG,
  );
});

describe('refusals', () => {
  test(
    'from inside the worktree: held, and told to use ExitWorktree keep first',
    () => {
      const w = world();
      const ran = Bun.spawnSync(
        ['bun', CLI, 'worktree-retire', 'finish', w.wt],
        {cwd: w.wt, env: {...process.env, ...w.env}},
      );
      expect(ran.exitCode).toBe(1);
      expect(ran.stdout.toString()).toContain(
        'ExitWorktree (action: keep) first',
      );
      expect(existsSync(w.wt)).toBe(true);
    },
    LONG,
  );

  test(
    'a wrong key, a name that was not given, and no worktree at all: exit 2',
    async () => {
      const w = world();
      for (const [args, says] of [
        [{accept: ['primary/done=xyz']}, '--accept takes'],
        [{accept: ['primary/other=0123456789abcdef']}, 'names "primary/other"'],
        [{paths: []}, 'name one or more worktrees'],
        [{limit: 2}, '--limit takes'],
      ] as const) {
        const result = await finish(w, args as Partial<FinishCommandArgs>);
        expect(result.code).toBe(2);
        expect(result.text).toContain(says);
      }
    },
    LONG,
  );
});

/** What the module may not do, by its syntax: `prune`, and any delete but the temp index's. */
function forbidden(name: string, text: string): string[] {
  const found: string[] = [];
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      /(?<!-)\bprune\b|\brm -|^rm$|\/bin\/rm|-delete/u.test(node.text)
    ) {
      found.push(`${name}: ${node.text.slice(0, 40)}`);
    }
    if (
      ts.isIdentifier(node) &&
      /^(?:rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rimraf)$/u.test(
        node.text,
      ) &&
      ts.isCallExpression(node.parent) &&
      node.parent.arguments[0]?.getText() !== 'temp'
    ) {
      found.push(`${name}: ${node.parent.getText().slice(0, 40)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('the module never prunes and never deletes a folder itself', () => {
  const names = readdirSync(MODULE).filter((name) => name.endsWith('.ts'));
  expect(names.length).toBeGreaterThan(15);
  const read = (name: string) => readFileSync(join(MODULE, name), 'utf-8');
  expect(names.flatMap((name) => forbidden(name, read(name)))).toEqual([]);
  // Controls: each of these would be found.
  for (const bad of [
    "git(root, ['worktree', 'prune']);",
    'rmSync(evidence.path, {recursive: true});',
    "spawnSync('rm', ['-rf', path]);",
    'execSync(`rm -rf ${path}`);',
  ]) {
    expect(forbidden('bad.ts', bad)).toHaveLength(1);
  }
});
