/**
 * e2e-justin-loop-fixture.ts — where `bun run e2e:justin-loop` builds its
 * fixtures, and the guards around them (home-base-0aepv).
 *
 * Claude Code 2.1.337 refuses `claude --bg` in a folder it has not trusted, and
 * a trusted parent folder does not cover a new subfolder (measured 2026-12-05).
 * A fresh `mkdtemp` folder per run can therefore never start a session. So the
 * run reuses two FIXED folders that Justin trusts once by hand (D1):
 *
 *     <root>/a/repo   <root>/b/repo
 *     <root> = ${XDG_CACHE_HOME:-$HOME/.cache}/justin-sdk/e2e-justin-loop
 *
 * Four guards, each tested in tests/e2e-justin-loop-fixture.test.ts:
 *
 *   - EMPTYING (D2), the one destructive step. Only inside `<root>/<scenario>/`,
 *     only when its marker file is there, never `repo/` itself (trust is keyed
 *     by its path), and never following a symlink.
 *   - TRUST (D3). Every scenario's `repo` is checked, read-only, before
 *     anything is dispatched. Not trusted, or not checkable, is a refusal that
 *     prints the steps.
 *   - ONE RUN AT A TIME (D4). `<root>/.run.lock` holds the pid. A live pid
 *     refuses; a dead one is named and replaced.
 *   - THE LOCK IS RELEASED on a normal return, a thrown error, process.exit and
 *     SIGINT/SIGTERM/SIGHUP.
 *   - NO OPEN SESSION (home-base-1r6d.33.17). Right after the lock, before
 *     anything is emptied, a live `claude agents --json` row whose `cwd` is a
 *     fixture `repo` refuses the run, and so does a listing that cannot be
 *     read (scripts/e2e-justin-loop-agents.ts).
 *
 * Nothing here writes ~/.claude.json: trust is granted by Justin, by hand.
 */
import type {EnvLike} from '../src/thread/paths';
import type {TrustCheck} from '../src/thread/spawn';

import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {checkFolderTrust} from '../src/thread/spawn';
import {type AgentsRead, openSessionRefusal} from './e2e-justin-loop-agents';

export type Scenario = 'a' | 'b';

/** The file whose presence allows emptying a scenario folder (D2). */
export const FIXTURE_MARKER = '.justin-loop-e2e-fixture';

export const MARKER_TEXT =
  "This folder belongs to justin-sdk's `bun run e2e:justin-loop` (home-base-0aepv). " +
  'Before each run the script empties this folder, keeping this marker file and `repo/`, ' +
  'and only where this marker file exists. `repo/` is trusted in Claude Code by its path, ' +
  'so it is emptied, never deleted.\n';

export const LOCK_FILE = '.run.lock';

/** `${XDG_CACHE_HOME:-$HOME/.cache}/justin-sdk/e2e-justin-loop` (D1). */
export function fixtureRootFor(env: EnvLike): string {
  const xdg = env.XDG_CACHE_HOME;
  const home = env.HOME != null && env.HOME !== '' ? env.HOME : homedir();
  const base = xdg != null && xdg !== '' ? xdg : join(home, '.cache');
  return join(base, 'justin-sdk', 'e2e-justin-loop');
}

export interface ScenarioDirs {
  /** `<root>/<scenario>`: everything the run writes lives in here. */
  dir: string;
  /** `<dir>/repo`: the trusted folder the sessions run in. Never deleted. */
  repo: string;
}

export type Refusal = {message: string; ok: false};

/** `lstat`, or null when nothing is there. Any other failure throws. */
function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as {code?: unknown}).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Remove one entry. `lstat`, never `stat`: a symlink is removed as a link and
 * its target is never touched (D2). A real directory goes recursively; bun
 * 1.4.5's recursive `rmSync` removes a nested symlink as a link too (measured
 * 2026-12-08, and held by the nested-link test).
 */
function removeEntry(path: string): void {
  if (lstatSync(path).isDirectory()) rmSync(path, {recursive: true});
  else rmSync(path);
}

/**
 * Make `<root>/<scenario>/` ready for a run (D2).
 *
 *   - Missing: created, with its marker and an empty `repo/`.
 *   - Not a real folder (a file, a symlink): refused.
 *   - No marker: refused when it has any content (named), adopted when empty.
 *   - Marker present: every entry except the marker and `repo/` is removed,
 *     and every entry INSIDE `repo/`. `repo/` keeps its inode.
 *
 * Every refusal comes before anything is removed.
 */
export function prepareScenarioDir(
  root: string,
  scenario: Scenario,
): Refusal | {dirs: ScenarioDirs; note: string; ok: true} {
  const dir = join(root, scenario);
  const repo = join(dir, 'repo');
  const marker = join(dir, FIXTURE_MARKER);
  const dirs = {dir, repo};

  const dirStat = lstatOrNull(dir);
  if (dirStat == null) {
    mkdirSync(repo, {recursive: true});
    writeFileSync(marker, MARKER_TEXT, {flag: 'wx'});
    return {dirs, note: `created ${dir}, with its marker`, ok: true};
  }
  if (!dirStat.isDirectory()) {
    return {
      message: `${dir} is not a folder (it is a file or a symlink), so nothing was deleted. Move it away and run again.`,
      ok: false,
    };
  }

  const entries = readdirSync(dir).sort();
  if (lstatOrNull(marker)?.isFile() !== true) {
    if (entries.length > 0) {
      return {
        message: `${dir} has no marker file ${FIXTURE_MARKER} and is not empty, so nothing was deleted. It holds: ${entries.join(', ')}. Move its contents away and run again.`,
        ok: false,
      };
    }
    mkdirSync(repo);
    writeFileSync(marker, MARKER_TEXT, {flag: 'wx'});
    return {dirs, note: `adopted the empty ${dir}, with a marker`, ok: true};
  }

  const repoStat = lstatOrNull(repo);
  if (repoStat != null && !repoStat.isDirectory()) {
    return {
      message: `${repo} is not a folder (it is a file or a symlink), so nothing was deleted. Move it away and run again.`,
      ok: false,
    };
  }
  if (repoStat == null) mkdirSync(repo);

  let removed = 0;
  for (const name of entries) {
    if (name === FIXTURE_MARKER || name === 'repo') continue;
    removeEntry(join(dir, name));
    removed++;
  }
  for (const name of readdirSync(repo)) {
    removeEntry(join(repo, name));
    removed++;
  }
  return {
    dirs,
    note: `emptied ${dir} (${removed} entr${removed === 1 ? 'y' : 'ies'} removed, marker and repo/ kept)`,
    ok: true,
  };
}

/**
 * The refusal for a `repo` that Claude Code does not trust, or whose trust
 * could not be checked (D3); null when it is trusted.
 */
export function trustRefusal(
  scenario: Scenario,
  repo: string,
  check: TrustCheck,
): string | null {
  if (check.kind === 'trusted') return null;
  const reason =
    check.kind === 'unknown'
      ? `could not check whether Claude Code trusts ${repo}: ${check.reason}`
      : `Claude Code does not trust ${repo} yet (${check.path} has no hasTrustDialogAccepted for it), and \`claude --bg\` refuses a folder it does not trust.`;
  return [
    `scenario ${scenario.toUpperCase()}: ${reason}`,
    '  Trust it once by hand, then run again:',
    `    cd ${repo}`,
    '    claude',
    '    choose "Yes, I trust this folder"',
    '    type /exit',
  ].join('\n');
}

/**
 * Is `pid` running? EPERM means it is (it exists, and is not ours). Only ESRCH
 * says it is gone; any other error counts as alive, the cautious direction,
 * since alive is a refusal.
 */
export function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as {code?: unknown}).code !== 'ESRCH';
  }
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as {code?: unknown}).code === 'ENOENT') return null;
    throw error;
  }
}

/** Exclusive create: false when the file already exists. */
function createLock(path: string, pid: number): boolean {
  try {
    writeFileSync(path, `${pid}\n`, {flag: 'wx'});
    return true;
  } catch (error) {
    if ((error as {code?: unknown}).code === 'EEXIST') return false;
    throw error;
  }
}

export interface RunLock {
  path: string;
  /** Removes the lock if it still holds our pid. Never throws. */
  release: () => void;
}

/**
 * Take `<root>/.run.lock` (D4). A live holder refuses, naming its pid. A dead
 * holder is replaced, and `replaced` names it. A lock without a pid refuses: it
 * may be a run that has created the file and not yet written to it.
 */
export function acquireRunLock(
  root: string,
  pid: number = process.pid,
  isAlive: (pid: number) => boolean = pidIsAlive,
): Refusal | {lock: RunLock; ok: true; replaced: number | null} {
  const path = join(root, LOCK_FILE);
  const lock: RunLock = {
    path,
    release: () => {
      try {
        if (readOrNull(path)?.trim() === String(pid)) rmSync(path);
      } catch (error) {
        process.stderr.write(
          `could not remove the lock ${path}: ${String(error)}\n`,
        );
      }
    },
  };
  if (createLock(path, pid)) return {lock, ok: true, replaced: null};

  const text = readOrNull(path)?.trim() ?? '';
  if (!/^\d+$/.test(text)) {
    return {
      message: `${path} holds no pid (${JSON.stringify(text)}). Another e2e run may be starting. If none is, remove the file and run again.`,
      ok: false,
    };
  }
  const holder = Number(text);
  if (isAlive(holder)) {
    return {
      message: `another e2e run holds ${path}: pid ${holder} is running. Two runs would empty each other's fixture. Wait for it to end. If pid ${holder} is not an e2e run, remove the file and run again.`,
      ok: false,
    };
  }
  // Read it again just before removing it, so a lock another run took in the
  // meantime is not the one removed.
  if (readOrNull(path)?.trim() !== text) {
    return {
      message: `${path} changed while it was being read. Run again.`,
      ok: false,
    };
  }
  rmSync(path);
  if (!createLock(path, pid)) {
    return {
      message: `another e2e run took ${path} at the same moment. Run again.`,
      ok: false,
    };
  }
  return {lock, ok: true, replaced: holder};
}

export interface FixturesOptions {
  /** Read for the trust check only: CLAUDE_CONFIG_DIR, HOME. */
  env: EnvLike;
  /**
   * The LIVE `claude agents --json` listing, read once before any folder is
   * emptied (33.17). Required, so no caller can skip the check by omission;
   * tests inject it, and nothing here runs `claude`.
   */
  liveAgents: () => AgentsRead;
  log?: (line: string) => void;
  pid?: number;
  /** Usually fixtureRootFor(process.env). Created when missing. */
  root: string;
  scenarios: readonly Scenario[];
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const SIGNAL_NUMBER: Record<(typeof SIGNALS)[number], number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGTERM: 15,
};

/**
 * The only way the e2e reaches its fixtures: take the lock, refuse if a Claude
 * Code session is open in a fixture `repo` (33.17), prepare every scenario's
 * folder, check every scenario's trust, and only then call `run`
 * for each scenario in turn. A refusal at any step returns before `run` is
 * ever called, so nothing is dispatched and nothing is spent.
 */
export async function withFixtures<T>(
  options: FixturesOptions,
  run: (scenario: Scenario, dirs: ScenarioDirs) => Promise<T>,
): Promise<Refusal | {ok: true; results: T[]}> {
  const log = options.log ?? ((line: string) => console.log(line));
  mkdirSync(options.root, {recursive: true});
  // One path form throughout: the handoff bead's worktree is compared against
  // paths the sessions print, and trust is looked up by exact path.
  const root = realpathSync(options.root);

  const taken = acquireRunLock(root, options.pid);
  if (!taken.ok) return taken;
  const {lock} = taken;
  if (taken.replaced != null) {
    log(
      `replaced the lock of pid ${taken.replaced}, which is no longer running (${lock.path})`,
    );
  }

  const onExit = () => lock.release();
  const onSignal = (signal: (typeof SIGNALS)[number]) => {
    lock.release();
    process.exit(128 + SIGNAL_NUMBER[signal]);
  };
  process.on('exit', onExit);
  for (const signal of SIGNALS) process.on(signal, onSignal);
  try {
    // 33.17: a Claude Code session open in a fixture `repo` (the trust step's,
    // left open) would have its folder emptied under it. Checked before the
    // emptying, so a refusal leaves every folder as it was.
    const open = openSessionRefusal(
      options.liveAgents(),
      options.scenarios.map((scenario) => ({
        repos: [
          ...new Set([
            join(root, scenario, 'repo'),
            join(options.root, scenario, 'repo'),
          ]),
        ],
        scenario,
      })),
    );
    if (open != null) {
      return {
        message: `Nothing was run, nothing was emptied and nothing was spent.\n\n${open}`,
        ok: false,
      };
    }

    const prepared: [Scenario, ScenarioDirs][] = [];
    for (const scenario of options.scenarios) {
      const result = prepareScenarioDir(root, scenario);
      if (!result.ok) return result;
      log(result.note);
      prepared.push([scenario, result.dirs]);
    }

    const refusals = prepared
      .map(([scenario, dirs]) =>
        trustRefusal(
          scenario,
          dirs.repo,
          checkFolderTrust(dirs.repo, options.env),
        ),
      )
      .filter((text): text is string => text != null);
    if (refusals.length > 0) {
      return {
        message: `Nothing was run and nothing was spent.\n\n${refusals.join('\n\n')}`,
        ok: false,
      };
    }

    const results: T[] = [];
    for (const [scenario, dirs] of prepared) {
      results.push(await run(scenario, dirs));
    }
    return {ok: true, results};
  } finally {
    lock.release();
    process.off('exit', onExit);
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
}
