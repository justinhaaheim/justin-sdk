/**
 * The test interlock, the child readers, and `plan --every-repo` of
 * worktree-retire (home-base-qxz04.31.1).
 */

import type {MachineFacts} from '../src/worktree-retire/in-use';

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {existsSync, mkdirSync, readFileSync, renameSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {readRepoContext, worktreeTask} from '../src/worktree-retire/evidence';
import {runFinishCommand} from '../src/worktree-retire/finish';
import {readMachine} from '../src/worktree-retire/in-use';
import {
  interlockRefusal,
  ONLY_UNDER_ENV,
} from '../src/worktree-retire/interlock';
import {
  buildPlan,
  type PlanCommandArgs,
  planCounts,
  writePlanFile,
} from '../src/worktree-retire/plan';
import {readAll} from '../src/worktree-retire/readers';
import {removeWorktree} from '../src/worktree-retire/remove';
import {runRunCommand} from '../src/worktree-retire/run';
import {addLinkedWorktree, git, write} from './git-fixtures';
import {
  checksOf,
  CLASSED_BY,
  cleanWorlds,
  commit,
  evidenceOf,
  NO_PROCESS,
  PS,
  type World,
  world,
} from './worktree-retire-fixtures';

afterEach(cleanWorlds);

const SEAMS = {
  readProcesses: () => ({ok: true as const, value: NO_PROCESS}),
  runPs: PS,
};

/** Run `body` with the interlock variable at `value` (null: unset). */
async function withOnlyUnder(value: string | null, body: () => Promise<void>) {
  const before = process.env[ONLY_UNDER_ENV];
  if (value == null) delete process.env[ONLY_UNDER_ENV];
  else process.env[ONLY_UNDER_ENV] = value;
  try {
    await body();
  } finally {
    if (before == null) delete process.env[ONLY_UNDER_ENV];
    else process.env[ONLY_UNDER_ENV] = before;
  }
}

async function thrownBy(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'it did not throw';
  } catch (error) {
    return String(error);
  }
}

function planArgs(w: World): PlanCommandArgs {
  return {candidates: true, paths: [], repo: w.primary, seams: SEAMS};
}

function never(): never {
  throw new Error('the plan lacks a worktree');
}

function machineOf(w: World): MachineFacts {
  return readMachine(w.env, w.home, SEAMS);
}

describe('the interlock', () => {
  test('[NC-interlock] every entry point refuses a repo outside the folder, and under a test file with none set', async () => {
    const w = world();
    const evidence = await evidenceOf(w);
    const plan = await buildPlan(planArgs(w), {cwd: w.primary, env: w.env});
    if (!plan.ok) throw new Error(plan.error);
    const file = writePlanFile(plan.value, w.env, new Date());
    const options = {env: w.env, home: w.home, machine: machineOf(w)};
    const context = readRepoContext(w.primary, options);
    if (!context.ok) throw new Error(context.error);
    const silent = () => Promise.resolve();
    const io = {
      cwd: w.primary,
      env: w.env,
      isTty: true,
      prompt: () => Promise.resolve('1'),
      stderr: silent,
      stderrStyle: PLAIN_STYLE,
      stdout: silent,
      stdoutStyle: PLAIN_STYLE,
    };
    const elsewhere = join(w.sb.path, 'elsewhere');
    const common = join(w.primary, '.git');
    mkdirSync(elsewhere);
    for (const value of [elsewhere, null]) {
      const words = value == null ? 'is not set' : 'allows only';
      await withOnlyUnder(value, async () => {
        const planning = buildPlan(planArgs(w), {cwd: w.primary, env: w.env});
        expect(await thrownBy(planning)).toContain(words);
        const running = runRunCommand({planFile: file, seams: SEAMS}, io);
        expect(await thrownBy(running)).toContain(words);
        expect(() => readRepoContext(w.primary, options)).toThrow(words);
        expect(() => worktreeTask(context.value, w.wt)).toThrow(words);
        expect(() =>
          removeWorktree(w.primary, common, evidence, CLASSED_BY),
        ).toThrow(words);
        const finishing = runFinishCommand(
          {
            accept: [],
            dryRun: false,
            limit: null,
            paths: [w.wt],
            planFile: null,
            seams: SEAMS,
            verdictsFile: null,
          },
          io,
        );
        expect(await thrownBy(finishing)).toContain(words);
      });
    }
    expect(existsSync(w.wt)).toBe(true);
    // Negative control: the same call inside the folder removes it.
    expect(removeWorktree(w.primary, common, evidence, CLASSED_BY)).toEqual({
      forced: null,
      ok: true,
    });
  }, 60_000);

  test('a value that names no folder refuses everything; real use with none set refuses nothing', () => {
    expect(interlockRefusal(tmpdir(), '')).toContain('not an absolute path');
    expect(interlockRefusal(tmpdir(), 'tmp')).toContain('not an absolute path');
    expect(interlockRefusal(tmpdir(), '/no/such/folder')).toContain(
      'does not exist',
    );
    expect(interlockRefusal(`${tmpdir()}/gone/x`, tmpdir())).toBeNull();
    expect(interlockRefusal(`${tmpdir()}/../x`, tmpdir())).toContain('refused');
    expect(interlockRefusal('/r', null, '/r/src/cli.ts')).toBeNull();
    expect(interlockRefusal('/r', null, '/r/a.test.ts')).toContain(
      'under a test file',
    );
  });

  test('the command line says it in one line and exits 2', () => {
    const w = world();
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const out = spawnSync(
      process.execPath,
      [cli, 'worktree-retire', 'plan', '--candidates', '--repo', w.primary],
      {
        encoding: 'utf-8',
        env: {...process.env, ...w.env, [ONLY_UNDER_ENV]: w.home},
      },
    );
    expect(out.status).toBe(2);
    expect(out.stderr.trim()).toStartWith(
      `worktree-retire: ${ONLY_UNDER_ENV} allows only`,
    );
    expect(existsSync(w.env.XDG_STATE_HOME ?? '')).toBe(false);
  }, 60_000);
});

describe('the child readers', () => {
  test('give what this process gives, in order; a dead one holds its worktree', async () => {
    const w = world();
    commit(w.wt, 'c.txt', 'c\n');
    addLinkedWorktree(w.primary, join(w.primary, '.claude/worktrees/b'), 'b');
    const context = readRepoContext(w.primary, {
      env: w.env,
      home: w.home,
      machine: machineOf(w),
    });
    if (!context.ok) throw new Error(context.error);
    const paths = context.value.worktrees.slice(1).map((entry) => entry.path);
    const tasks = paths.map((path) => worktreeTask(context.value, path));
    const here = await readAll(tasks);
    expect(Object.fromEntries(here.map((e) => [e.name, e.verdict]))).toEqual({
      b: 'eligible',
      done: 'held',
    });
    expect(await readAll(tasks, {readers: 2})).toEqual(here);

    const dead = await readAll(tasks, {argv: ['/usr/bin/false'], readers: 2});
    expect(dead.map((e) => e.verdict)).toEqual(['held', 'held']);
    for (const e of dead) {
      expect(e.holds.at(-1)?.detail).toContain('its reader');
    }
  }, 60_000);
});

describe('plan --every-repo', () => {
  test('covers every worktree of every repo in ~/Dev, and changes no list', async () => {
    const w = world();
    const other = world();
    addLinkedWorktree(other.primary, join(other.sb.path, 'wt', 'two'), 'two');
    write(other.wt, '.env', 'KEY=1\n');
    // Both repos move into one ~/Dev; git finds the worktrees again.
    const dev = join(w.home, 'Dev');
    mkdirSync(join(dev, 'not-a-repo'), {recursive: true});
    for (const [from, name] of [
      [w.primary, 'first'],
      [other.primary, 'second'],
    ] as const) {
      const to = join(dev, name);
      renameSync(from, to);
      git(to, ['worktree', 'repair', join(to, '.claude/worktrees/done')]);
    }
    const lists = () =>
      ['first', 'second'].map((name) =>
        git(join(dev, name), ['worktree', 'list', '--porcelain']),
      );
    const before = lists();
    const plan = await buildPlan(
      {candidates: false, everyRepo: true, paths: [], repo: null, seams: SEAMS},
      {cwd: w.home, env: w.env},
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(lists()).toEqual(before);
    expect(
      plan.value.repos.map((repo) => [repo.repoName, repo.worktrees.length]),
    ).toEqual([
      ['first', 1],
      ['second', 2],
    ]);
    expect(
      checksOf(
        plan.value.repos[1]?.worktrees.find((e) => e.name === 'done') ??
          never(),
      ),
    ).toEqual(['C9']);
    expect(planCounts(plan.value).verdicts).toEqual([
      {verdict: 'eligible', worktrees: 2},
      {verdict: 'held', worktrees: 1},
    ]);
    const file = writePlanFile(plan.value, w.env, new Date());
    expect(file).toContain('/every-repo-');
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual(plan.value);
  }, 60_000);
});
