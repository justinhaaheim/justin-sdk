/**
 * One finished worktree in a throwaway repo, for the worktree-retire tests
 * (home-base-qxz04.31.1). Untouched, it is ELIGIBLE; each test then changes one
 * thing. Everything is under the OS temp folder, HOME included, and the
 * process readers are injected, so nothing here can see a real checkout.
 */

import type {PsRunner} from '../src/claude-process';
import type {WorktreeEvidence} from '../src/worktree-retire/evidence-types';
import type {PlanCommandArgs} from '../src/worktree-retire/plan';
import type {ProcessHandle} from '../src/worktree-retire/processes';
import type {Sandbox} from './sandbox';

import {execFileSync} from 'child_process';
import {mkdirSync, realpathSync} from 'fs';
import {join} from 'path';

import {forgetRemotes} from '../src/repo-status/branch-safety';
import {buildPlan, planWorktrees} from '../src/worktree-retire/plan';
import {addLinkedWorktree, git, initPrimary, write} from './git-fixtures';
import {createSandbox} from './sandbox';

export const START = 'Tue Dec 22 16:15:30 2026';
/** The pid of the live Claude process in `PS`. */
export const LIVE_PID = 4242;
export const DEAD_PID = 999_999;

/** `ps -axo pid=,stat=,lstart=` with launchd, this process and one Claude process. */
export const PS: PsRunner = () => ({
  error: null,
  signal: null,
  status: 0,
  stderr: '',
  stdout: [1, process.pid, LIVE_PID]
    .map((pid) => `${pid} Ss   ${START}`)
    .join('\n'),
});

export const NO_PROCESS: ProcessHandle[] = [
  {command: 'elsewhere', fd: 'cwd', path: '/', pid: 1},
];

/** How `finish` classed the ignored files of a worktree Claude Code made. */
export const CLASSED_BY = {
  claudeMade: true,
  declared: {ok: true as const, value: []},
};

export interface World {
  env: Record<string, string>;
  home: string;
  primary: string;
  sb: Sandbox;
  wt: string;
}

const IGNORED = [
  '.beads/',
  '.build/',
  '.claude/worktrees/',
  '.detox-build*/',
  '.env*',
  '.expo/',
  '.xcode-derived-data/',
  '/artifacts/',
  '/build/',
  '/ios/',
  'node_modules/',
  'target/',
  'tmp/',
].join('\n');

const sandboxes: Sandbox[] = [];

export function cleanWorlds(): void {
  for (const sb of sandboxes.splice(0)) {
    // A test may leave a locked file or a closed folder behind on purpose.
    execFileSync('/usr/bin/find', [
      sb.path,
      ...['-type', 'd', '-exec', '/bin/chmod', 'u+rwx', '{}', ';'],
    ]);
    execFileSync('/usr/bin/chflags', ['-R', 'nouchg', sb.path]);
    sb.cleanup();
  }
}

export function world(
  options: {files?: Record<string, string>; folder?: string} = {},
): World {
  const sb = createSandbox();
  sandboxes.push(sb);
  const primary = realpathSync(
    initPrimary(sb, {
      '.gitignore': `${IGNORED}\n`,
      'a.txt': 'one\n',
      'bun.lock': 'old lock\n',
      'package.json': '{}\n',
      'src/kept.txt': 'tracked\n',
      ...options.files,
    }),
  );
  write(primary, 'b.txt', 'two\n');
  git(primary, ['add', 'b.txt']);
  git(primary, ['commit', '-qm', 'second']);
  const wt = realpathSync(
    addLinkedWorktree(
      primary,
      join(primary, options.folder ?? '.claude/worktrees', 'done'),
      'done',
    ),
  );
  write(wt, '.beads/beads.db', 'pretend sqlite\n');
  // Main holds all of the snapshot, so there is nothing in it to copy.
  write(
    wt,
    '.beads/.br_history/issues.20261201_000000_1.jsonl',
    '{"id":"x","updated_at":"2026-12-01T00:00:00Z"}\n',
  );
  write(
    primary,
    '.beads/issues.jsonl',
    '{"id":"x","updated_at":"2026-12-01T00:00:00Z"}\n',
  );
  write(wt, 'node_modules/pkg/index.js', 'module.exports = 1;\n');
  const home = join(sb.path, 'home');
  mkdirSync(join(home, '.claude', 'sessions'), {recursive: true});
  return {
    env: {
      HOME: home,
      XDG_CONFIG_HOME: join(sb.path, 'config'),
      XDG_DATA_HOME: join(sb.path, 'data'),
      XDG_STATE_HOME: join(sb.path, 'state'),
    },
    home,
    primary,
    sb,
    wt,
  };
}

/** The evidence for the world's worktree, through the same path as `plan`. */
export async function evidenceOf(
  w: World,
  args: Partial<PlanCommandArgs> = {},
): Promise<WorktreeEvidence> {
  forgetRemotes();
  const plan = await buildPlan(
    {
      candidates: false,
      paths: [w.wt],
      repo: w.primary,
      ...args,
      seams: {
        readProcesses: () => ({ok: true, value: NO_PROCESS}),
        runPs: PS,
        ...args.seams,
      },
    },
    {cwd: w.primary, env: w.env},
  );
  if (!plan.ok) throw new Error(plan.error);
  const [evidence] = planWorktrees(plan.value);
  if (evidence == null) throw new Error('the plan holds no worktree');
  return evidence;
}

/** Which checks hold it, each once. */
export function checksOf(evidence: WorktreeEvidence): string[] {
  return [...new Set(evidence.holds.map((entry) => entry.check))].sort();
}

/** The private folder git keeps for the worktree. */
export function privateDir(w: World): string {
  return join(w.primary, '.git', 'worktrees', 'done');
}

/** Commit one file in `cwd`. Returns the new commit. */
export function commit(cwd: string, file: string, text: string): string {
  write(cwd, file, text);
  git(cwd, ['add', '-f', file]);
  git(cwd, ['commit', '-qm', `add ${file}`]);
  return git(cwd, ['rev-parse', 'HEAD']).trim();
}

export function lock(w: World, reason: string): void {
  git(w.primary, ['worktree', 'lock', '--reason', reason, w.wt]);
}

/** The user config declares artifacts/ deletable in this repo. */
export function declareArtifacts(w: World): void {
  write(
    w.sb.path,
    'config/justin-sdk/config.json',
    JSON.stringify({
      componentConfig: {
        'worktree-retire': {generated: {primary: ['artifacts/']}},
      },
    }),
  );
}

export function register(w: World, entry: Record<string, unknown>): void {
  write(
    w.home,
    `.claude/sessions/${String(entry.pid)}.json`,
    JSON.stringify({
      procStart: START,
      sessionId: 'a-session',
      startedAt: 1,
      ...entry,
    }),
  );
}
