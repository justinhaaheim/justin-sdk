/**
 * The one command every report and card prints for bringing a session's tab
 * forward (home-base-zoaly D1): `bun run --cwd <root> justin-sdk thread focus
 * <target>`.
 *
 * Justin, 2026-12-03, about questions of other sessions: "I need a command to
 * focus the workspace/tab, at a minimum." `thread focus` walks to the newest
 * session of the target's chain and decides when it RUNS whether that session
 * has a live tab (D6): a report printed inside the Claude Code sandbox cannot
 * read cmux or ps, so it never decides it here.
 *
 * - target: the session bead id, or the claude session id when there is no
 *   session bead (focus takes both).
 * - root: the primary checkout of the repo the printing command runs in, so
 *   the command runs the SDK that printed it and survives a removed worktree.
 *   `resolveFocusRoot` resolves it once per run (one git process) and checks
 *   that it holds `node_modules/.bin/justin-sdk`. When it cannot, the command
 *   is the bare `bun run justin-sdk thread focus <target>` with a caveat
 *   saying where to run it: a path that was not checked is never printed.
 *
 * Deliberately light: no import of focus.ts, so Part 1 and the inbox stay
 * light (D1).
 */

import type {Piece} from './value-pieces';

import {spawnSync} from 'node:child_process';
import {basename, dirname, resolve} from 'node:path';

import {resolveWorktreeSdkBin, sdkRun, sdkRunAt} from '../sdk-invocation';
import {zshWord} from './respawn';
import {tildeText} from './value-pieces';

/** Where the focus command runs the SDK from, or why that is not known. */
export type FocusRoot =
  | {kind: 'found'; root: string}
  | {kind: 'notFound'; reason: string};

/** The command, and the caveat to print after it (null when none is needed). */
export interface FocusCommand {
  caveat: null | string;
  command: string;
}

/**
 * The root a caller that resolved none gets (a view or read built by hand):
 * the bare command and where to run it, never a guessed path.
 */
export const FOCUS_ROOT_NOT_RESOLVED: FocusRoot = {
  kind: 'notFound',
  reason: "this output did not resolve the SDK's checkout",
};

/** How long the one git call may run. */
const GIT_TIMEOUT_MS = 10_000;

/** D1: `root` when it holds the SDK's bin, else why not. No process spawned. */
export function focusRootAt(root: string): FocusRoot {
  const bin = resolveWorktreeSdkBin(root);
  return bin.ok
    ? {kind: 'found', root}
    : {
        kind: 'notFound',
        reason: `${root} has no node_modules/.bin/justin-sdk`,
      };
}

/**
 * D1: the primary checkout of the repo `cwd` is in, when it holds the SDK's
 * bin. One `git rev-parse --git-common-dir`, nothing else spawned. Every
 * failure is `notFound` with its reason, never a guessed path (rule 7).
 */
export function resolveFocusRoot(cwd: string): FocusRoot {
  const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  let run: ReturnType<typeof spawnSync>;
  try {
    run = spawnSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT_MS,
    });
  } catch (error) {
    return {
      kind: 'notFound',
      reason: `git ${args.join(' ')} could not run in ${cwd}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const stdout = typeof run.stdout === 'string' ? run.stdout.trim() : '';
  if (run.error != null || run.status !== 0 || stdout === '') {
    const stderr = typeof run.stderr === 'string' ? run.stderr.trim() : '';
    const why =
      run.error?.message ??
      (stderr === '' ? `exit ${String(run.status)}` : stderr);
    return {
      kind: 'notFound',
      reason: `git ${args.join(' ')} failed in ${cwd}: ${why}`,
    };
  }
  const commonDir = resolve(cwd, stdout);
  if (basename(commonDir) !== '.git') {
    return {
      kind: 'notFound',
      reason: `the repo's git dir ${commonDir} is not a checkout's .git, so its primary checkout is not known`,
    };
  }
  return focusRootAt(dirname(commonDir));
}

/** The caveat after a bare command: where to run it, and why. */
export function focusCaveat(reason: string): string {
  return `run it in a repo with justin-sdk installed: ${reason}`;
}

/**
 * D1's spelling for any SDK command printed for Justin: pinned to `root`, or
 * bare with the caveat. The handoff summary's report command uses it too (D4).
 */
export function sdkCommandOf(args: string, root: FocusRoot): FocusCommand {
  return root.kind === 'found'
    ? {caveat: null, command: sdkRunAt(zshWord(root.root), args)}
    : {caveat: focusCaveat(root.reason), command: sdkRun(args)};
}

/** D1: the focus command for `target`, from `root`. */
export function focusCommandOf(target: string, root: FocusRoot): FocusCommand {
  return sdkCommandOf(`thread focus ${target}`, root);
}

/**
 * D4: the root for commands printed about a session, from its checkout (the
 * handoff summary): `resolveFocusRoot` there, or why it is not known.
 */
export function focusRootOfCheckout(checkout: null | string): FocusRoot {
  return checkout == null
    ? {kind: 'notFound', reason: "this session's checkout is not known"}
    : resolveFocusRoot(checkout);
}

/** `<command>`, or `<command> (<caveat>)`, for a line printed as plain text. */
export function focusCommandText(target: string, root: FocusRoot): string {
  const {caveat, command} = focusCommandOf(target, root);
  return caveat == null ? command : `${command} (${caveat})`;
}

/**
 * D2: the note under `## Other questions the message names`, said once. It
 * says where the commands work (F4, F5) and what they do at run time (D6).
 */
export const ITS_TAB_NOTE =
  "Run an Its tab command in a cmux tab, or with ! in Claude Code: it brings forward the newest session of that question's chain. When that session has no open tab, the command says so and prints how to resume it.";

/** D2: the label of the per-question line. */
export const ITS_TAB_LABEL = 'Its tab';

/**
 * D2, D7: the value of an `Its tab:` line: the focus command for a session,
 * or why its session is not known (a silent omission would read as "no tab").
 */
export type ItsTab =
  | {caveat: null | string; command: string; kind: 'command'}
  | {kind: 'notKnown'; why: string};

/**
 * D2, D7: an `Its tab:` value as pieces, so each renderer styles the command
 * (markdownValue, ansiValue). Part 1's named questions and the shared
 * question renderer both print it this way.
 */
export function itsTabPieces(tab: ItsTab): Piece[] {
  if (tab.kind === 'notKnown') return [`not known (${tildeText(tab.why)})`];
  return tab.caveat == null
    ? [{code: tab.command}]
    : [{code: tab.command}, ` (${tildeText(tab.caveat)})`];
}
