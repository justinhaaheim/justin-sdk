/**
 * The removal itself, by git and by nothing else (home-base-qxz04.31, design
 * NEVER): git's own `worktree remove`, for one worktree, just after a last look.
 *
 * WHY A LAST LOOK. Between the second full reading and git's deletion another
 * program can still write. Without --force git refuses a changed or untracked
 * file by itself, but it deletes a new IGNORED file in silence, and with --force
 * it deletes everything. So HEAD, the branch, git status, the submodules, the
 * beads files, the class and the digest of every ignored path, and for an accepted
 * change the bytes themselves, are read once more right here (A6).
 * WHAT STAYS OPEN: an ignored file written after this look read its folder and
 * before git deletes it is lost. That is as long as the rest of the look and
 * git's own deletion take: seconds in a worktree with a big node_modules, not
 * milliseconds. A file changed in a folder that can be made again is seen only
 * when it is one of those that are copied first (R2).
 *
 * --force is passed in three cases only: the bun.lock that `bun install` rewrote,
 * an accepted uncommitted change that still equals what was saved, and, after
 * git refused because of submodules, submodules this run verified. A modules/
 * folder that a submodule left behind is a C8 hold, never a case for --force (F3).
 *
 * git's removal can fail half-way, and then it has unregistered the worktree and
 * cannot be asked again (measured 2026-12-22). So what is left is named, and
 * the whole run stops (outcomes.ts). A refusal of git's own that left all of it whole
 * is no such failure: the worktree is left alone and the run goes on (K4). Git that was
 * killed, or ended in any other way, had started: what it deleted first may be in a
 * folder that nothing here compares, such as node_modules (L6).
 */

import type {Measured} from '../worktree-salvage/status';
import type {IgnoredClasses, WorktreeEvidence} from './evidence-types';

import {execFileSync} from 'child_process';
import {existsSync, readdirSync, readFileSync} from 'fs';
import {join} from 'path';

import {gitEnv, gitTimeLimitMs} from '../git-env';
import {formatCount} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {classifyIgnored, readBeadsFiles} from './contents';
import {copiedLine, submoduleLines} from './evidence-types';
import {readLink, readSubmodules, readTracked} from './git-state';
import {assertUnderInterlock} from './interlock';
import {readStatuses} from './statuses';
import {uncommittedFindings} from './uncommitted';

/**
 * What git exits with when it refuses, before it deletes anything. A `worktree
 * remove` that failed half-way exits with 255 (measured on git 2.54).
 */
const GIT_DIED = 128;

function git(
  cwd: string,
  args: readonly string[],
  /** Never for `worktree remove`: git stopped half-way leaves half a worktree. */
  timeoutMs?: number,
): {ok: false; refused: boolean; stderr: string} | {ok: true} {
  try {
    execFileSync('git', args, {
      cwd,
      // In English: what git refuses is read below.
      env: gitEnv({LC_ALL: 'C'}),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
    return {ok: true};
  } catch (error) {
    const {status, stderr: said} = error as {
      status?: unknown;
      stderr?: Buffer | string | null;
    };
    const stderr = (said ?? '').toString().trim();
    return {
      ok: false,
      refused: status === GIT_DIED && /^fatal: /mu.test(stderr),
      stderr: stderr === '' ? String(error) : stderr,
    };
  }
}

/** What is left of a worktree whose removal failed part-way. */
function leftover(path: string, commonDir: string): string {
  if (!existsSync(path)) return 'the folder is gone';
  // First: once its .git file is deleted, git answers for the main checkout
  // around it, which ignores this folder, and calls it unchanged (C2).
  const link = readLink(path, commonDir);
  const status = link.ok
    ? runGit(path, ['status', '--porcelain=v1', '--untracked-files=all'])
    : link;
  if (status.ok) {
    const rows = status.value.split('\n').filter((line) => line !== '');
    return rows.length === 0
      ? `left on disk: ${path}, and git status shows nothing changed there. It does not show files that git ignores, and some of those may be gone`
      : `left on disk: ${path}, where git status shows ${formatCount(rows.length, 'path')}:\n${rows.slice(0, 20).join('\n')}${rows.length > 20 ? `\n… and ${rows.length - 20} more` : ''}`;
  }
  try {
    const names = readdirSync(path);
    return `left on disk: ${path}, which git no longer knows as a worktree. It holds: ${names.slice(0, 20).join(', ')}`;
  } catch (error) {
    return `left on disk: ${path}, and it cannot be read: ${String(error)}`;
  }
}

/** The commit a branch names; null when it cannot be read or does not exist. */
export function branchSha(repoRoot: string, branch: string): string | null {
  const read = runGit(repoRoot, [
    'rev-parse',
    '--verify',
    '--quiet',
    `refs/heads/${branch}`,
  ]);
  return read.ok ? read.value.trim() : null;
}

/** What it takes to put an ignored path in its class again. */
export interface ClassedBy {
  claudeMade: boolean;
  declared: Measured<string[]>;
}

/** One line per ignored path: its class, and a digest where it goes with no copy. */
function classLines(classes: IgnoredClasses): string[] {
  return [
    ...classes.beads.map((path) => `${path} (beads)`),
    ...classes.copied.map((file) => `${copiedLine(file)} (copied)`),
    ...classes.declared.map(
      (entry) => `${entry.path} (generated) ${entry.digest}`,
    ),
    ...classes.empty.map((path) => `${path} (empty)`),
    ...classes.held.map(
      (entry) => `${entry.path} (held) ${entry.digest ?? 'not read'}`,
    ),
    ...classes.identical.map((path) => `${path} (as in main)`),
    ...classes.rebuildable.map((entry) => `${entry.path} (can be made again)`),
    ...classes.tmp.map((entry) => `${entry.path} (tmp) ${entry.digest}`),
  ];
}

/** Which ignored paths are in another class now, or hold something else. */
function changedIgnored(
  evidence: WorktreeEvidence,
  repoRoot: string,
  ignored: readonly string[],
  by: ClassedBy,
): string[] {
  const tracked = readTracked(evidence.path);
  if (!tracked.ok) return [tracked.error];
  if (evidence.ignored?.ok !== true) return ['the ignored files were not read'];
  const {classes, holds} = classifyIgnored({
    ...by,
    beadsAreCopied: true,
    ignored,
    mainRoot: repoRoot,
    root: evidence.path,
    tracked: tracked.value.paths,
  });
  const before = classLines(evidence.ignored.value);
  const now = classLines(classes);
  const keys = (all: WorktreeEvidence['holds']) =>
    all
      .filter((entry) => entry.check === 'C9')
      .map((entry) => `${entry.detail} ${entry.acceptKey ?? ''}`);
  const known = keys(evidence.holds);
  const problems = [
    ...now.filter((line) => !before.includes(line)),
    ...before.filter((line) => !now.includes(line)),
    ...keys(holds).filter((line) => !known.includes(line)),
  ];
  const beads = readBeadsFiles(evidence.path, classes.beads, repoRoot);
  if (JSON.stringify(beads) !== JSON.stringify(evidence.beads)) {
    problems.push('its beads files');
  }
  return problems;
}

/**
 * Which submodules are not as they were read. The worktree's own status names no file
 * that one ignores, nor any in the folder of one that nobody initialised.
 */
function changedSubmodules(
  evidence: WorktreeEvidence,
  repoRoot: string,
  gitDir: string,
): string[] {
  const {path: root, submodules} = evidence;
  if (submodules?.ok !== true) return ['they were not read'];
  if (submodules.value.length === 0) return [];
  const again = readSubmodules({
    doomed: [root, gitDir],
    forIdle: false,
    mainRoot: repoRoot,
    root,
  });
  if (!again.ok) return [again.error];
  const before = submoduleLines(submodules.value);
  const now = submoduleLines(again.value);
  const added = now.filter((line) => !before.includes(line));
  return added.length > 0
    ? added
    : before.filter((line) => !now.includes(line));
}

/** What differs from `evidence` right now. Empty: nothing does. */
export function lastLook(
  evidence: WorktreeEvidence,
  repoRoot: string,
  commonDir: string,
  by: ClassedBy,
): string[] {
  const root = evidence.path;
  const link = readLink(root, commonDir);
  if (!link.ok) return [link.error];
  const problems: string[] = [];
  if (link.value.head !== evidence.head) problems.push('its HEAD moved');
  if (evidence.branch != null) {
    const branch = branchSha(repoRoot, evidence.branch);
    if (branch !== evidence.head) problems.push('its branch moved');
  }
  const status = readStatuses(root);
  if (!status.ok) return [...problems, status.error];
  const {hidden, ignored, nestedRepos, uncommitted} = status.value;
  const before =
    evidence.uncommitted?.ok === true ? evidence.uncommitted.value : [];
  const added = uncommitted.filter((line) => !before.includes(line));
  if (added.length > 0) problems.push(`changed since: ${added.join(', ')}`);
  if (uncommitted.length < before.length) {
    problems.push('an uncommitted change is gone');
  }
  if (hidden.length > 0) problems.push(`hidden edits: ${hidden.join(', ')}`);
  if (nestedRepos.length > 0) {
    problems.push(`untracked repositories: ${nestedRepos.join(', ')}`);
  }
  const other = changedIgnored(evidence, repoRoot, ignored, by);
  if (other.length > 0) {
    problems.push(`ignored files changed: ${other.slice(0, 5).join(', ')}`);
  }
  const submodules = changedSubmodules(evidence, repoRoot, link.value.gitDir);
  if (submodules.length > 0) {
    problems.push(`its submodules changed: ${submodules.join(', ')}`);
  }
  if (problems.length > 0) return problems;
  // The change itself, byte for byte: git with --force would not look.
  const findings = uncommittedFindings(root, status.value);
  const key = (holds: readonly {acceptKey: string | null; check: string}[]) =>
    holds.find((entry) => entry.check === 'C6')?.acceptKey ?? null;
  if (
    findings.bunLockDiff !== evidence.bunLockDiff ||
    key(findings.holds) !== key(evidence.holds)
  ) {
    problems.push('the uncommitted change is another one than was saved');
  }
  return problems;
}

/**
 * Take a dead session's lock away, only while it still says what was read. A
 * lock somebody makes after this makes git refuse the removal.
 */
export function clearStaleLock(
  repoRoot: string,
  evidence: WorktreeEvidence,
  gitDir: string,
): string | null {
  assertUnderInterlock(repoRoot);
  const stale = evidence.preparations.find(
    (entry) => entry.kind === 'clear stale lock',
  );
  if (stale == null) return null;
  try {
    const text = readFileSync(join(gitDir, 'locked'), 'utf-8').trim();
    if (text !== stale.detail.trim()) return `its lock changed: ${text}`;
  } catch (error) {
    return `its lock could not be read again: ${String(error)}`;
  }
  const unlocked = git(
    repoRoot,
    ['worktree', 'unlock', evidence.path],
    gitTimeLimitMs(),
  );
  return unlocked.ok ? null : `git worktree unlock failed: ${unlocked.stderr}`;
}

export type Removal =
  | {forced: string | null; ok: true}
  /** `untouched`: git refused before it started, so the worktree is whole. */
  | {ok: false; reason: string; untouched: boolean};

/**
 * Remove one worktree. `savedChange` is true only when an accepted change was
 * saved and still matches. THROWS when the test interlock refuses. Any other throw
 * is an answer here, because only this function knows whether git had started.
 */
export function removeWorktree(
  repoRoot: string,
  commonDir: string,
  evidence: WorktreeEvidence,
  by: ClassedBy,
  savedChange = false,
): Removal {
  assertUnderInterlock(repoRoot);
  assertUnderInterlock(evidence.path);
  const kept = (reason: string): Removal => ({
    ok: false,
    reason,
    untouched: true,
  });
  /** A look that breaks says that something differs, never that nothing does. */
  const lookAgain = () => {
    try {
      return lastLook(evidence, repoRoot, commonDir, by);
    } catch (error) {
      return [`it could not be read again: ${String(error)}`];
    }
  };
  const look = () => {
    const problems = lookAgain();
    return problems.length === 0
      ? null
      : kept(`it changed right before the removal: ${problems.join('; ')}`);
  };
  const changed = look();
  if (changed != null) return changed;
  let forced = savedChange
    ? 'an accepted uncommitted change, which is saved'
    : evidence.bunLockDiff != null
      ? 'only bun install changed bun.lock, and its patch is saved'
      : null;
  let removed = git(repoRoot, [
    'worktree',
    'remove',
    ...(forced == null ? [] : ['--force']),
    evidence.path,
  ]);
  if (
    !removed.ok &&
    forced == null &&
    removed.stderr.includes('containing submodules')
  ) {
    const initialized =
      evidence.submodules?.ok === true
        ? evidence.submodules.value.filter((state) => state.initialized)
        : null;
    if (
      initialized != null &&
      initialized.length > 0 &&
      initialized.every((state) => state.verified) &&
      !evidence.holds.some((entry) => entry.check === 'C8')
    ) {
      const since = look();
      if (since != null) return since;
      forced = 'verified submodules only';
      removed = git(repoRoot, ['worktree', 'remove', '--force', evidence.path]);
    }
  }
  if (!removed.ok) {
    const whole = removed.refused && lookAgain().length === 0;
    return {
      ok: false,
      reason: `git worktree remove${forced == null ? '' : ` --force (${forced})`} failed: ${removed.stderr}\n${leftover(evidence.path, commonDir)}`,
      untouched: whole,
    };
  }
  if (existsSync(evidence.path)) {
    return {
      ok: false,
      reason: `git reported success, but ${leftover(evidence.path, commonDir)}`,
      untouched: false,
    };
  }
  return {forced, ok: true};
}
