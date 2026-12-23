/**
 * C14 and C15, which only the daily sweep needs (design of
 * home-base-qxz04.31): nobody has said this work is done, so the worktree must
 * have been idle for days, and no session that worked there may still have an
 * open request or question. `plan --idle` shows both.
 */

import type {Measured} from '../worktree-salvage/status';

import {lstatSync, readdirSync, readFileSync} from 'fs';
import {join} from 'path';

import {isAbsent} from '../tree-walk';
import {worktreeActivity} from '../worktree-activity';
import {couldNotCheck, type Hold, hold} from './evidence-types';

export const IDLE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The newest of reclaim's activity signs and the mtimes of `files`. */
export function readActivity(
  root: string,
  home: string,
  files: Iterable<string>,
  /** The newest file in tmp/, .beads/ and the other ignored folders that are read (A7). */
  ignored: {ms: number; what: string} | null = null,
): Measured<{ms: number; what: string}> {
  const signs = worktreeActivity({home}, root, null);
  if (!signs.ok) return signs;
  let newest: {ms: number; what: string} =
    ignored != null && ignored.ms > signs.value.ms ? ignored : signs.value;
  for (const file of files) {
    try {
      const ms = lstatSync(join(root, file)).mtimeMs;
      if (ms > newest.ms) newest = {ms, what: file};
    } catch (error) {
      // A deleted tracked file has no time; its deletion is an uncommitted change.
      if ((error as {code?: unknown}).code === 'ENOENT') continue;
      return {error: `${file}: ${String(error)}`, ok: false};
    }
  }
  return {ok: true, value: newest};
}

/** C14. A time in the future is recent, the cautious reading of a wrong clock. */
export function idleHolds(
  activity: Measured<{ms: number; what: string}>,
  now: Date,
  days = IDLE_DAYS,
): Hold[] {
  if (!activity.ok) return [couldNotCheck('C14', activity.error)];
  const age = now.getTime() - activity.value.ms;
  return age >= days * DAY_MS
    ? []
    : [
        hold(
          'C14',
          `worked in less than ${days} days ago: ${activity.value.what}, ${new Date(activity.value.ms).toISOString()}`,
        ),
      ];
}

/** Session id to the open requests and questions it filed, from the repo's beads export. */
export function readOpenBySession(
  repoRoot: string,
): Measured<Map<string, string[]>> {
  const beads = join(repoRoot, '.beads');
  const path = join(beads, 'issues.jsonl');
  const open = new Map<string, string[]>();
  try {
    if (isAbsent(beads)) return {ok: true, value: open};
    for (const line of readFileSync(path, 'utf-8').split('\n')) {
      if (line.trim() === '') continue;
      const issue = JSON.parse(line) as {
        id: string;
        labels?: string[];
        status: string;
      };
      if (issue.status === 'closed' || issue.status === 'tombstone') continue;
      const labels = issue.labels ?? [];
      if (!labels.includes('request') && !labels.includes('ask')) continue;
      for (const label of labels) {
        if (!label.startsWith('sid:')) continue;
        const sid = label.slice('sid:'.length);
        open.set(sid, [...(open.get(sid) ?? []), issue.id]);
      }
    }
  } catch (error) {
    return {error: `${path}: ${String(error)}`, ok: false};
  }
  return {ok: true, value: open};
}

/** C15. The sessions are the transcripts in the worktree's Claude Code folder. */
export function openWorkHolds(
  transcriptsDir: string,
  open: Measured<ReadonlyMap<string, string[]>>,
): Hold[] {
  let names: string[];
  try {
    if (isAbsent(transcriptsDir)) return [];
    names = readdirSync(transcriptsDir);
  } catch (error) {
    return [couldNotCheck('C15', String(error))];
  }
  const sids = names
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => name.slice(0, -'.jsonl'.length));
  if (sids.length === 0) return [];
  if (!open.ok) return [couldNotCheck('C15', open.error)];
  return sids.flatMap((sid) => {
    const ids = open.value.get(sid);
    return ids == null
      ? []
      : [
          hold(
            'C15',
            `session ${sid.slice(0, 8)}, which worked there, has open requests or questions: ${ids.join(', ')}`,
          ),
        ];
  });
}
