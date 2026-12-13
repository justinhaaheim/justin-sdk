/**
 * The compactions term of the unattended count for a handoff by compaction
 * (home-base-5igc3.68.5 D8). The chain walk (handoff-chain.ts) counts the
 * handoffs since Justin last typed in the chain; a compaction is no new bead,
 * so the walk never sees one. The compaction gate adds this session's own
 * compactions since Justin last typed in it, all of them when he never did.
 *
 * - WHEN HE LAST TYPED: the newest user line of this session's message log
 *   that classifyUserLine calls `typed`, the walk's own rule. The kickoff and
 *   the compact-handoff mod's continue and failure prompts are not his.
 * - WHICH COMPACTIONS: session-start's starts lines after that time, cut to
 *   the ones the MAIN transcript backs (effectiveCompactions, I9 of
 *   home-base-ej8ag.5.2), so a subagent's compaction, which appends to its
 *   parent's starts file, does not count.
 * - Compactions of EARLIER sessions in the chain are not counted: only this
 *   session's starts file is read (out of the bead's scope).
 *
 * CRITICAL RULE 7, toward the cautious side: a log that is missing or cannot
 * be read, a line that cannot be read, or a typed line with no time can only
 * hide a later typed line, so each makes the count larger, never smaller. A
 * starts file or a transcript that cannot be read is `unknown`, and the gate
 * refuses on it.
 */

import type {CompactionsSinceTyped} from './handoff-gate';
import type {MessageLogRead} from './message-log';
import type {EnvLike} from './paths';

import {
  compactionStartsPath,
  readCompactionStartsSince,
} from './compaction-count';
import {classifyUserLine} from './handoff-chain';
import {readMessageLog} from './message-log';
import {effectiveCompactions} from './session-handoff';

/** The newest line Justin typed with a readable time, or null: none. */
export function lastTypedAt(
  log: MessageLogRead,
): null | {at: string; ms: number} {
  if (log.kind !== 'read') return null;
  let newest: null | {at: string; ms: number} = null;
  for (const line of log.lines) {
    if (line.role !== 'user' || line.at == null) continue;
    if (classifyUserLine(line.text) !== 'typed') continue;
    const ms = Date.parse(line.at);
    if (Number.isNaN(ms)) continue;
    if (newest == null || ms > newest.ms) newest = {at: line.at, ms};
  }
  return newest;
}

/** This session's compactions since Justin last typed in it (see the header). */
export function compactionsSinceJustinTyped(input: {
  env: EnvLike;
  /** Injected in tests; absent: readMessageLog. */
  readLog?: (sessionId: string) => MessageLogRead;
  sessionId: string;
}): CompactionsSinceTyped {
  const {env, sessionId} = input;
  const log = (input.readLog ?? ((id) => readMessageLog(id, env)))(sessionId);
  const typed = lastTypedAt(log);
  const starts = readCompactionStartsSince(
    compactionStartsPath(env, sessionId),
    typed?.ms ?? null,
  );
  if (starts.kind === 'unreadable') {
    return {kind: 'unknown', reason: starts.reason};
  }
  const effective = effectiveCompactions({env, sessionId, starts});
  if (effective.kind === 'unknown') {
    return {kind: 'unknown', reason: effective.reason};
  }
  return {count: effective.count, kind: 'counted', since: typed?.at ?? null};
}
