/**
 * home-base-ej8ag.5.2 I9: transcripts for the compaction-count tests. A
 * compaction counts only when the session's MAIN transcript holds its
 * `compact_boundary` record, so every test that feeds a starts file gives the
 * session a transcript too. Shapes as Claude Code writes them (measured on
 * session 8da4d4e9, 2026-12-02): a main transcript is
 * `<projects>/<dir>/<sid>.jsonl`; a subagent's is
 * `<projects>/<dir>/<sid>/subagents/agent-<id>.jsonl`, and every record in it
 * carries `isSidechain: true` and the PARENT's session id.
 */

import {appendFileSync, mkdirSync} from 'fs';
import {dirname, join} from 'path';

import {
  appendCompactionStart,
  type CompactionSeen,
  compactionStartsPath,
} from '../src/thread/compaction-count';

type EnvLike = Record<string, string | undefined>;

/** The project directory the fixtures file transcripts under. */
export const FIXTURE_PROJECT = '-Users-test-Dev-fixture';

/** `<root>/<project>/<sid>.jsonl`, the path findTranscript finds. */
export function mainTranscriptPath(root: string, sessionId: string): string {
  return join(root, FIXTURE_PROJECT, `${sessionId}.jsonl`);
}

/** `<root>/<project>/<sid>/subagents/agent-<id>.jsonl`. */
export function subagentTranscriptPath(
  root: string,
  sessionId: string,
  agentId: string,
): string {
  return join(
    root,
    FIXTURE_PROJECT,
    sessionId,
    'subagents',
    `agent-${agentId}.jsonl`,
  );
}

/** One `compact_boundary` record, as a transcript line. */
export function boundaryLine(
  at: Date,
  extra: {agentId?: string; sessionId?: string; trigger?: string} = {},
): string {
  return JSON.stringify({
    ...(extra.agentId == null
      ? {isSidechain: false}
      : {agentId: extra.agentId, isSidechain: true}),
    compactMetadata: {preTokens: 367233, trigger: extra.trigger ?? 'auto'},
    content: 'Conversation compacted',
    ...(extra.sessionId == null ? {} : {sessionId: extra.sessionId}),
    subtype: 'compact_boundary',
    timestamp: at.toISOString(),
    type: 'system',
  });
}

/** Append a line to a transcript, creating it (and its folders) if needed. */
export function appendTranscriptLine(path: string, line: string): void {
  mkdirSync(dirname(path), {recursive: true});
  appendFileSync(path, `${line}\n`);
}

/** A transcript with one ordinary user record, and no compaction. */
export function plainTranscript(path: string, at: Date): void {
  appendTranscriptLine(
    path,
    JSON.stringify({
      message: {content: 'talk about compact_boundary', role: 'user'},
      timestamp: at.toISOString(),
      type: 'user',
    }),
  );
}

/**
 * A compaction of the session itself: the boundary in its main transcript at
 * `at`, then session-start's starts line one second later (the hook runs
 * just after the boundary is stamped).
 */
export function mainCompaction(
  env: EnvLike,
  sessionId: string,
  transcript: string,
  at: Date,
): void {
  appendTranscriptLine(transcript, boundaryLine(at, {sessionId}));
  appendCompactionStart(
    compactionStartsPath(env, sessionId),
    new Date(at.getTime() + 1000),
    {transcriptPath: transcript},
  );
}

/**
 * A subagent's compaction (the 8da4d4e9 case): the boundary in the
 * subagent's own file, and a starts line under the PARENT's session id, as
 * session-start wrote one before the I9 guard (or as it would when the
 * payload names nothing that tells a subagent apart).
 */
export function subagentCompaction(
  env: EnvLike,
  root: string,
  sessionId: string,
  agentId: string,
  at: Date,
  seen: CompactionSeen = {},
): void {
  appendTranscriptLine(
    subagentTranscriptPath(root, sessionId, agentId),
    boundaryLine(at, {agentId, sessionId}),
  );
  appendCompactionStart(
    compactionStartsPath(env, sessionId),
    new Date(at.getTime() + 1000),
    seen,
  );
}
