/**
 * What both review tests of worktree-retire do to a throwaway worktree
 * (home-base-qxz04.31.4 and .5): run finish on it, switch
 * the removal on, give it a submodule, write an open bead.
 */

import type {Verdict} from '../src/worktree-retire/accept';
import type {FinishCommandArgs} from '../src/worktree-retire/finish';
import type {FinishSeams} from '../src/worktree-retire/finish-one';
import type {PlanCommandArgs} from '../src/worktree-retire/plan';
import type {RetireRecord} from '../src/worktree-retire/record';
import type {World} from './worktree-retire-fixtures';

import {execFileSync} from 'child_process';
import {existsSync, lstatSync, readdirSync, readFileSync} from 'fs';
import {join, resolve} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {runFinishCommand, runSweepCommand} from '../src/worktree-retire/finish';
import {runPlanCommand} from '../src/worktree-retire/plan';
import {
  addLinkedWorktree,
  addSubmodule,
  git,
  initRepo,
  write,
} from './git-fixtures';
import {evidenceOf, NO_PROCESS, PS} from './worktree-retire-fixtures';

/** Every hold's words, or '' when nothing holds it. */
export async function heldBy(
  w: World,
  args: Partial<PlanCommandArgs> = {},
): Promise<string> {
  const {holds} = await evidenceOf(w, args);
  return holds.map((entry) => `${entry.check}: ${entry.detail}`).join('\n');
}

export async function finish(
  w: World,
  args: Partial<FinishCommandArgs> = {},
  env: Record<string, string> = {},
): Promise<{code: number; text: string}> {
  const out: string[] = [];
  const push = (text: string) => {
    out.push(text);
    return Promise.resolve();
  };
  const code = await runFinishCommand(
    {
      accept: [],
      dryRun: false,
      limit: null,
      paths: [w.wt],
      planFile: null,
      verdictsFile: null,
      ...args,
      seams: {
        readProcesses: () => ({ok: true, value: NO_PROCESS}),
        runPs: PS,
        ...args.seams,
      },
    },
    {
      cwd: w.primary,
      env: {...w.env, ...env},
      stderr: push,
      stderrStyle: PLAIN_STYLE,
      stdout: push,
      stdoutStyle: PLAIN_STYLE,
    },
  );
  return {code, text: out.join('')};
}

export function switchOn(
  w: World,
  folder = join(w.sb.path, 'config'),
  own: Record<string, unknown> = {remove: true},
): void {
  write(
    folder,
    'justin-sdk/config.json',
    JSON.stringify({componentConfig: {'worktree-retire': own}}),
  );
}

/** What the user config says already, and that nothing is archived first (A9). */
export function archiveOff(w: World): void {
  const file = join(w.sb.path, 'config/justin-sdk/config.json');
  const config = JSON.parse(readFileSync(file, 'utf-8')) as {
    componentConfig: {'worktree-retire': Record<string, unknown>};
  };
  config.componentConfig['worktree-retire'].archiveTmp = false;
  write(w.sb.path, 'config/justin-sdk/config.json', JSON.stringify(config));
}

/** The user config calls these folders generated, so they may go. */
export function declare(w: World, folders: string[]): void {
  write(
    w.sb.path,
    'config/justin-sdk/config.json',
    JSON.stringify({
      componentConfig: {'worktree-retire': {generated: {primary: folders}}},
    }),
  );
}

export function openBead(w: World, notes: string): void {
  write(
    w.home,
    'Dev/home-base/.beads/issues.jsonl',
    `${JSON.stringify({id: 'hb-1', notes, status: 'open', title: 'Compare'})}\n`,
  );
}

/** `sub` in main and in the worktree's tree, not initialised there. Returns its remote. */
export function withSubmodule(
  w: World,
  files: Record<string, string> = {},
): string {
  const source = initRepo(w.sb, 'sub-src', {'s.txt': 's\n', ...files});
  const bare = join(w.sb.path, 'sub.git');
  git(w.sb.path, ['clone', '-q', '--bare', source, bare]);
  const before = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = 'file';
  try {
    addSubmodule(w.primary, bare, 'sub');
  } finally {
    if (before == null) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = before;
  }
  git(w.wt, ['merge', '-q', '--ff-only', 'main']);
  return bare;
}

export function identify(repo: string): void {
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test']);
}

export function initSubmodule(w: World): string {
  git(w.wt, [
    ...['-c', 'protocol.file.allow=always'],
    ...['submodule', 'update', '--init', '-q'],
  ]);
  identify(join(w.wt, 'sub'));
  return join(w.wt, 'sub');
}

/** The submodule moves to `sha`'s commit in the worktree and in main, so it is clean. */
export function recordSubmodule(w: World): void {
  git(w.wt, ['add', 'sub']);
  git(w.wt, ['commit', '-qm', 'move sub']);
  git(w.primary, ['merge', '-q', '--ff-only', 'done']);
}

export function received(file: string): void {
  execFileSync('/usr/bin/xattr', [
    '-w',
    'com.apple.quarantine',
    '0081;0;Safari;',
    file,
  ]);
}

const DAY = 86_400_000;
export const SEAMS: FinishSeams = {
  readProcesses: () => ({ok: true, value: NO_PROCESS}),
  runPs: PS,
};

export function io(w: World) {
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

/** A plan of the world's worktree, on disk. Returns its path. */
export async function planFile(
  w: World,
  idle = false,
  now?: Date,
): Promise<string> {
  await runPlanCommand(
    {
      candidates: true,
      idle,
      paths: [],
      repo: w.primary,
      seams: {...SEAMS, now},
    },
    io(w).io,
  );
  const dir = join(w.sb.path, 'state/worktree-retire/plans');
  return join(dir, readdirSync(dir).sort().at(-1) ?? '');
}

/** ~/Dev/app with one linked worktree per name, and both switches on. */
export function app(w: World, names: readonly string[]): string[] {
  switchOn(w, undefined, {remove: true, sweep: true});
  const root = initRepo(w.sb, 'home/Dev/app', {'.gitignore': 'x\n', a: '1\n'});
  return names.map((name) =>
    addLinkedWorktree(root, join(root, '.claude/worktrees', name), name),
  );
}

export async function sweep(
  w: World,
  seams: FinishSeams = {},
  scheduled = false,
) {
  const captured = io(w);
  const now = new Date(Date.now() + 10 * DAY);
  const code = await runSweepCommand(
    {dryRun: false, scheduled, seams: {...SEAMS, now, ...seams}},
    captured.io,
  );
  return {code, text: captured.text()};
}

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

/** A record of `repo`, by the name of its worktree. */
export function recordOf(
  w: World,
  name: string,
  repo = 'primary',
): {file: string; record: RetireRecord} {
  const dir = join(w.sb.path, 'state/worktree-retire/removed', repo);
  const file = readdirSync(dir, {withFileTypes: true}).find(
    (entry) => entry.isFile() && entry.name.endsWith(`-${name}.json`),
  );
  const path = join(dir, file?.name ?? 'no record');
  return {
    file: path,
    record: JSON.parse(readFileSync(path, 'utf-8')) as RetireRecord,
  };
}

/** `later`: a plan with --idle, made at that time, so that each one's age is in it. */
export async function planApp(w: World, later?: Date): Promise<string> {
  await runPlanCommand(
    {
      candidates: false,
      everyRepo: true,
      idle: later != null,
      paths: [],
      repo: null,
      seams: {...SEAMS, now: later},
    },
    io(w).io,
  );
  // By time, not by name: a second plan of the same second is called "…-2.json",
  // which sorts before the first one.
  const dir = join(w.sb.path, 'state/worktree-retire/plans');
  const [newest = 'no plan'] = readdirSync(dir)
    .map((name) => join(dir, name))
    .sort((a, b) => lstatSync(b).mtimeMs - lstatSync(a).mtimeMs);
  return newest;
}

export function verdictsFile(w: World, verdicts: Verdict[]): string {
  write(w.sb.path, 'verdicts.json', JSON.stringify(verdicts));
  return join(w.sb.path, 'verdicts.json');
}

export async function pageOf(w: World, plan: string, verdicts: Verdict[] = []) {
  const captured = io(w);
  const file = join(w.sb.path, 'page.html');
  const code = await runPlanCommand(
    {
      candidates: false,
      from: plan,
      paths: [],
      repo: null,
      reportFile: file,
      verdictsFile: verdictsFile(w, verdicts),
    },
    captured.io,
  );
  const html = existsSync(file) ? readFileSync(file, 'utf-8') : '';
  const row = (worktree: string) =>
    (html.split(`data-worktree="${worktree}"`)[1]?.split('</li>')[0] ?? '')
      .replaceAll(/<[^>]+>/gu, ' ')
      .replaceAll(/\s+/gu, ' ');
  return {code, html, row, text: captured.text()};
}

/** Remove the world's worktree with whatever holds it accepted. */
export async function removeIt(
  w: World,
  own: Record<string, unknown> = {},
): Promise<RetireRecord> {
  switchOn(w, undefined, {remove: true, ...own});
  const {acceptKey} = await evidenceOf(w);
  const {text} = await finish(w, {
    accept: acceptKey == null ? [] : [`primary/done=${acceptKey}`],
  });
  if (existsSync(w.wt)) throw new Error(`not removed: ${text}`);
  return recordOf(w, 'done').record;
}

/** One of the record's restore commands, with this checkout's SDK in place of the published one. */
export function runCommand(w: World, command: string): void {
  const ran = Bun.spawnSync(
    ['/bin/sh', '-c', command.replace('justin-sdk-latest', `bun '${CLI}'`)],
    {cwd: w.sb.path, env: {...process.env, ...w.env}},
  );
  if (ran.exitCode !== 0) {
    throw new Error(
      `${command}\nexit ${ran.exitCode}: ${ran.stderr.toString()}`,
    );
  }
}
