/**
 * Several worktrees through finish-one.ts, one after another, and what is
 * printed about them (home-base-qxz04.31.2). A REMOVAL THAT FAILED STOPS THE RUN: it
 * cannot be repeated. What broke before a removal leaves that worktree alone, and
 * the run goes on, until three broke without one removal between them: then it is
 * likely the disk (home-base-qxz04.31.8, K4). The ones it did not come to are named.
 */

import type {OutputStyle} from '../cli-style';
import type {CommandIo} from '../worktree-salvage/save';
import type {WorktreeEvidence} from './evidence-types';
import type {FinishOptions, FinishTarget, Outcome} from './finish-one';

import {basename} from 'path';

import {paint, sectionHeader, spacedList, stepColumn} from '../cli-style';
import {formatCount} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {finishOne} from './finish-one';

/** So many may break, with no removal between them, before the run stops. */
export const BROKEN_IN_A_ROW = 3;

const WORDS: Record<Outcome['kind'], string> = {
  failed: 'FAILED, so the run stops here',
  left: 'left alone',
  removed: 'removed',
  'would remove': 'would be removed',
};

export interface AllOutcomes {
  /** Not reached, because the run stopped. */
  notTried: string[];
  outcomes: Outcome[];
  /** Why the run stopped before its end; null when it did not. */
  stopped: string | null;
  /** Not reached, because the limit was. */
  waiting: number;
}

/**
 * `limit` counts what is REMOVED, or would be: one that is left alone does not use
 * it up, or the oldest that never go would block every later batch (K3).
 */
export async function finishAll(
  targets: readonly FinishTarget[],
  options: FinishOptions,
  io: Pick<CommandIo, 'stdout'>,
  limit: number | null = null,
): Promise<AllOutcomes> {
  const outcomes: Outcome[] = [];
  let gone = 0;
  let broken = 0;
  for (const [index, target] of targets.entries()) {
    if (limit != null && gone >= limit) {
      const waiting = targets.length - index;
      return {notTried: [], outcomes, stopped: null, waiting};
    }
    const outcome = finishOne(target, options);
    outcomes.push(outcome);
    await io.stdout(
      `${index + 1} of ${targets.length}  ${outcome.name}: ${WORDS[outcome.kind]}\n`,
    );
    if (outcome.kind === 'removed' || outcome.kind === 'would remove') {
      gone += 1;
      broken = 0;
    } else if (outcome.kind === 'left' && outcome.broke) broken += 1;
    const stopped =
      outcome.kind === 'failed'
        ? 'a removal failed after it had started'
        : broken >= BROKEN_IN_A_ROW
          ? `${broken} broke before anything was deleted, with no removal between them, so it may be the disk`
          : null;
    if (stopped != null) {
      const notTried = targets.slice(index + 1).map((rest) => rest.path);
      return {notTried, outcomes, stopped, waiting: 0};
    }
  }
  return {notTried: [], outcomes, stopped: null, waiting: 0};
}

/** Nothing failed. One that a check left alone is no failure. */
export function nothingBroke(outcomes: readonly Outcome[]): boolean {
  return !outcomes.some(
    (outcome) =>
      outcome.kind === 'failed' || (outcome.kind === 'left' && outcome.broke),
  );
}

function indented(text: string, step: number): string {
  return text
    .split('\n')
    .map((line) => `${' '.repeat(stepColumn(step))}${line}`)
    .join('\n');
}

/** The details of one outcome, one per line. */
function detailsOf(outcome: Outcome): string[] {
  switch (outcome.kind) {
    case 'failed':
      return [
        outcome.reason,
        ...(outcome.record == null ? [] : [`record: ${outcome.record}`]),
      ];
    case 'left':
      return [
        ...outcome.reasons,
        ...(outcome.record == null ? [] : [`record: ${outcome.record}`]),
      ];
    case 'removed':
      return [
        ...(outcome.forced == null ? [] : [`--force: ${outcome.forced}`]),
        ...(outcome.archive == null
          ? []
          : [`tmp/ and accepted files archived: ${outcome.archive}`]),
        `branch ${outcome.evidence.branch ?? '(detached)'} kept`,
        `Claude transcripts left in place: ${outcome.evidence.transcripts.dir}`,
        `record: ${outcome.record}`,
        ...outcome.remarks,
      ];
    case 'would remove':
      return outcome.steps;
  }
}

const SECTIONS: {emoji: string; kind: Outcome['kind']; title: string}[] = [
  {emoji: '✅', kind: 'removed', title: 'Removed'},
  {emoji: '📋', kind: 'would remove', title: 'Would be removed'},
  {emoji: '⛔', kind: 'left', title: 'Left alone'},
  {emoji: '❌', kind: 'failed', title: 'FAILED'},
];

export function renderOutcomes(
  {notTried, outcomes, stopped, waiting}: AllOutcomes,
  style: OutputStyle,
): string {
  const blocks: string[] = [];
  for (const {emoji, kind, title} of SECTIONS) {
    const group = outcomes.filter((outcome) => outcome.kind === kind);
    if (group.length === 0) continue;
    blocks.push(
      sectionHeader(`${title}: ${group.length}`, {color: style.color, emoji}),
      ...group.map((outcome) =>
        [
          indented(paint(outcome.name, ['bold'], style.color), 0),
          ...detailsOf(outcome).map((line) => indented(line, 1)),
        ].join('\n'),
      ),
    );
  }
  if (stopped != null) {
    blocks.push(
      sectionHeader(
        `The run stopped, so ${formatCount(notTried.length, 'worktree')} not tried`,
        {color: style.color, emoji: '🛑'},
      ),
      indented(`Why: ${stopped}`, 0),
      ...(notTried.length === 0
        ? []
        : [notTried.map((path) => indented(path, 0)).join('\n')]),
    );
  }
  if (waiting > 0) {
    blocks.push(
      `The limit is reached. Not looked at yet: ${formatCount(waiting, 'worktree')}. The same call takes the next ones.`,
    );
  }
  return spacedList(blocks);
}

/** When it was last worked in: C14's time when it was read, else its HEAD's date. */
function ageKey(repoRoot: string, evidence: WorktreeEvidence): number {
  if (evidence.idle?.ok === true) return Date.parse(evidence.idle.value.at);
  const date = runGit(repoRoot, [
    'log',
    '-1',
    '--format=%ct',
    evidence.head ?? 'HEAD',
  ]);
  const seconds = date.ok ? Number(date.value.trim()) : Number.NaN;
  // An unknown age sorts last: the newest are looked at last.
  return Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : Number.POSITIVE_INFINITY;
}

/** Oldest first; `<repo>/<name>` breaks a tie, so the order is the same each time. */
export function oldestFirst(targets: readonly FinishTarget[]): FinishTarget[] {
  return targets
    .map((target) => ({
      age:
        target.planned == null
          ? Number.POSITIVE_INFINITY
          : ageKey(target.repoRoot, target.planned),
      name: `${basename(target.repoRoot)}/${basename(target.path)}`,
      target,
    }))
    .sort((a, b) =>
      a.age === b.age ? (a.name < b.name ? -1 : 1) : a.age - b.age,
    )
    .map((entry) => entry.target);
}
