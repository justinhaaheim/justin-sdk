/**
 * CHAIN SPEND for the budget (home-base-5pvrz.3, epic home-base-5pvrz B1, B2,
 * B9).
 *
 * B1 A budget hangs on the session CHAIN: handoff links only, goal
 * attribution's `chainOf`, keyed by its root bead. A spawned session is its own
 * chain. Beads come from the exports through the sessions index
 * (`realAttributionReaders`), never from br.
 *
 * B2 Its spend is every request of every member, main transcript plus
 * subagents, at list price (session-cost.ts), over the chain's whole life,
 * typed or not, priced through the per-file cache of budget-cost-cache.ts
 * (B9).
 *
 * A MAYOR chain has a member labelled session-role:mayor (B3: its own default).
 *
 * CRITICAL RULE 7. A member whose transcript is missing or unreadable, a file
 * that could not be read, a model with no list price or a line that looks like
 * a request but is not JSON makes the chain's figure "at least $X" with each
 * reason, never a smaller number read as the whole. A chain the walk cannot
 * settle is `unknown` with the walk's reason.
 */

import type {ChainBeadRead} from './handoff-chain';
import type {EnvLike} from './paths';
import type {GroupMember} from './quota-group';
import type {IndexedSession, SessionIndexRead} from './session-index';

import {statSync} from 'node:fs';

import {subagentTranscriptPaths} from '../session-cost';
import {
  addUsdByModel,
  type FileCostState,
  type FileReadMode,
  priceFileIncremental,
  readSessionCache,
  totalsOf,
  usdSinceOf,
  writeSessionCache,
} from './budget-cost-cache';
import {findTranscript, type TranscriptLookup} from './facts';
import {chainOf, realAttributionReaders} from './goal-attribution';
import {MAYOR_ROLE_LABEL} from './session-bead';
import {sessionBeadSighting} from './session-index';

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

export interface BudgetChainReaders {
  /** Where each session's cost cache lives. */
  cacheDir: string;
  findTranscript: (sessionId: string) => TranscriptLookup;
  /** Subagent transcripts of a main transcript; throws when unlistable. */
  listSubagents: (mainPath: string) => string[];
  readIndex: () => SessionIndexRead;
  showBead: (beadId: string) => ChainBeadRead;
}

export function realBudgetChainReaders(
  env: EnvLike,
  cacheDir: string,
): BudgetChainReaders {
  const attribution = realAttributionReaders(env);
  return {
    cacheDir,
    findTranscript: (sessionId) => findTranscript(sessionId, env),
    listSubagents: subagentTranscriptPaths,
    readIndex: attribution.readIndex,
    showBead: attribution.showBead,
  };
}

// ---------------------------------------------------------------------------
// One session
// ---------------------------------------------------------------------------

export interface SessionSpend {
  /** Bytes priced in this read (0 when every file was unchanged). */
  bytesPriced: number;
  /** Why the cache could not be written, or null (the figure is unaffected). */
  cacheWriteFailure: string | null;
  files: number;
  /** Reasons the figure is a lower bound; empty when it is the whole. */
  incomplete: string[];
  /** Epoch ms of the newest dated request, or null for none. */
  latestAtMs: number | null;
  /** The main transcript, or null when it was not found. */
  mainPath: string | null;
  /** How each file was read. */
  modes: Record<FileReadMode, number>;
  requests: number;
  /** Priced dollars: the whole when `incomplete` is empty, else a lower bound. */
  usd: number;
  /** `usd` by canonical model id (home-base-5pvrz.6: the week share). */
  usdByModel: Record<string, number>;
  /**
   * The priced dollars dated at or after the week's start, and the requests
   * that have no date (home-base-5igc3.41); null when no week start was given.
   */
  week: {undated: number; usd: number} | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Price one session (main transcript and subagents) through its cache, and
 * write the cache back when anything moved.
 */
export function priceSessionSpend(
  sessionId: string,
  readers: BudgetChainReaders,
  weekStartMs: number | null = null,
): SessionSpend {
  const spend: SessionSpend = {
    bytesPriced: 0,
    cacheWriteFailure: null,
    files: 0,
    incomplete: [],
    latestAtMs: null,
    mainPath: null,
    modes: {cold: 0, unchanged: 0, warm: 0},
    requests: 0,
    usd: 0,
    usdByModel: {},
    week: weekStartMs == null ? null : {undated: 0, usd: 0},
  };
  const found = readers.findTranscript(sessionId);
  if (found.status !== 'found') {
    spend.incomplete.push(
      found.status === 'failed'
        ? `${sessionId}: its transcript could not be looked for: ${found.error}`
        : `${sessionId}: no transcript under ${found.searched}`,
    );
    return spend;
  }
  spend.mainPath = found.path;
  let files: string[];
  try {
    files = [found.path, ...readers.listSubagents(found.path)];
  } catch (error) {
    files = [found.path];
    spend.incomplete.push(
      `${sessionId}: its subagent transcripts could not be listed: ${errorText(error)}`,
    );
  }
  const cache = readSessionCache(sessionId, readers.cacheDir);
  const next: Record<string, FileCostState> = {};
  let moved = false;
  for (const file of files) {
    const prior = cache.files[file] ?? null;
    let state: FileCostState | null = prior;
    try {
      const read = priceFileIncremental(file, prior);
      state = read.state;
      spend.modes[read.mode] += 1;
      spend.bytesPriced += read.bytesPriced;
      if (read.mode !== 'unchanged') moved = true;
    } catch (error) {
      spend.incomplete.push(
        `${file} could not be read: ${errorText(error)}${prior == null ? '' : ' (its dollars from an earlier read are counted)'}`,
      );
    }
    if (state == null) continue;
    next[file] = state;
    spend.files += 1;
    const totals = totalsOf(state);
    spend.usd += totals.pricedUsd;
    addUsdByModel(spend.usdByModel, totals.pricedUsdByModel);
    spend.requests += totals.requests;
    if (spend.week != null && weekStartMs != null) {
      const since = usdSinceOf(state, weekStartMs);
      spend.week.usd += since.usd;
      spend.week.undated += since.undated;
    }
    if (totals.unpricedParts > 0) {
      spend.incomplete.push(
        `${file}: ${totals.unpricedParts} part(s) have no list price (${state.unpricedReasons.join('; ')})`,
      );
    }
    if (state.unparseableLines > 0) {
      spend.incomplete.push(
        `${file}: ${state.unparseableLines} line(s) that look like requests are not JSON`,
      );
    }
    if (
      state.latestAtMs != null &&
      (spend.latestAtMs == null || state.latestAtMs > spend.latestAtMs)
    ) {
      spend.latestAtMs = state.latestAtMs;
    }
  }
  if (moved || Object.keys(next).length !== Object.keys(cache.files).length) {
    // A cache that could not be written makes the next read slower, never
    // the figure wrong, so it is not a reason for "at least".
    spend.cacheWriteFailure = writeSessionCache(sessionId, readers.cacheDir, {
      files: next,
      version: cache.version,
    });
  }
  return spend;
}

// ---------------------------------------------------------------------------
// One chain
// ---------------------------------------------------------------------------

export interface ChainMemberSpend extends GroupMember {
  /** The member's newest sighting's repo, or null. */
  repo: string | null;
  spend: SessionSpend;
}

export interface ChainSpend {
  /** Reasons the figure is a lower bound; empty when it is the whole. */
  incomplete: string[];
  isMayor: boolean;
  kind: 'chain';
  /** Epoch ms of the chain's newest dated request, or null. */
  latestAtMs: number | null;
  members: ChainMemberSpend[];
  /** The repo of the root's session, or null when the index names none. */
  repo: string | null;
  root: string;
  /** The root session bead's title, or null when it could not be shown. */
  title: string | null;
  /** Priced dollars over every member: a lower bound when incomplete. */
  usd: number;
  /** `usd` by canonical model id (home-base-5pvrz.6: the week share). */
  usdByModel: Record<string, number>;
  /** The chain's spend in the usage week, or null when no week start was given. */
  week: ChainWeekSpend | null;
}

/**
 * A chain's spend dated at or after the usage week's start
 * (home-base-5igc3.41). `incomplete` holds the chain's own reasons plus any
 * undated request, which could not be placed in or out of the week.
 */
export interface ChainWeekSpend {
  incomplete: string[];
  startMs: number;
  usd: number;
}

export type ChainSpendRead = ChainSpend | {kind: 'unknown'; reason: string};

function repoOf(session: IndexedSession | undefined): string | null {
  if (session == null) return null;
  return (
    sessionBeadSighting(session.sightings)?.repo ??
    session.sightings.find((sighting) => sighting.repo != null)?.repo ??
    null
  );
}

function indexedById(readers: BudgetChainReaders): Map<string, IndexedSession> {
  const index = readers.readIndex();
  return new Map(
    index.kind === 'read'
      ? index.sessions.map((session) => [session.sessionId, session])
      : [],
  );
}

/**
 * Price every member of the chain through `beadId` (B1, B2), and, given
 * `weekStartMs`, its spend since then (home-base-5igc3.41).
 */
export function measureChainSpend(
  beadId: string,
  readers: BudgetChainReaders,
  options: {
    indexed?: Map<string, IndexedSession>;
    weekStartMs?: number | null;
  } = {},
): ChainSpendRead {
  const weekStartMs = options.weekStartMs ?? null;
  let weekUsd = 0;
  let weekUndated = 0;
  const chain = chainOf(beadId, readers.showBead);
  if (chain.kind === 'unknown') return {kind: 'unknown', reason: chain.reason};
  const indexed = options.indexed ?? indexedById(readers);
  const members: ChainMemberSpend[] = [];
  const incomplete: string[] = [];
  let usd = 0;
  const usdByModel: Record<string, number> = {};
  let latestAtMs: number | null = null;
  let isMayor = false;
  for (const member of chain.members) {
    const shown = readers.showBead(member.beadId);
    if (shown.kind === 'found' && shown.labels.includes(MAYOR_ROLE_LABEL)) {
      isMayor = true;
    }
    const spend = priceSessionSpend(member.sessionId, readers, weekStartMs);
    weekUsd += spend.week?.usd ?? 0;
    weekUndated += spend.week?.undated ?? 0;
    members.push({
      ...member,
      repo: repoOf(indexed.get(member.sessionId)),
      spend,
    });
    usd += spend.usd;
    addUsdByModel(usdByModel, spend.usdByModel);
    incomplete.push(...spend.incomplete);
    if (
      spend.latestAtMs != null &&
      (latestAtMs == null || spend.latestAtMs > latestAtMs)
    ) {
      latestAtMs = spend.latestAtMs;
    }
  }
  const root = readers.showBead(chain.root);
  return {
    incomplete,
    isMayor,
    kind: 'chain',
    latestAtMs,
    members,
    repo:
      members.find((member) => member.beadId === chain.root)?.repo ??
      members.find((member) => member.repo != null)?.repo ??
      null,
    root: chain.root,
    title: root.kind === 'found' ? (root.title ?? null) : null,
    usd,
    usdByModel,
    week:
      weekStartMs == null
        ? null
        : {
            incomplete: [
              ...incomplete,
              ...(weekUndated > 0
                ? [
                    `${weekUndated} request(s) have no time, so they could not be placed in or out of the week`,
                  ]
                : []),
            ],
            startMs: weekStartMs,
            usd: weekUsd,
          },
  };
}

// ---------------------------------------------------------------------------
// Which chain a session is in
// ---------------------------------------------------------------------------

export type SessionChainLookup =
  | {beadId: string; kind: 'found'; sessionId: string}
  | {kind: 'none'; reason: string};

/** A session's own session bead, through the sessions index (B1). */
export function sessionBeadOf(
  sessionId: string | null,
  readers: Pick<BudgetChainReaders, 'readIndex'>,
): SessionChainLookup {
  if (sessionId == null || sessionId === '') {
    return {
      kind: 'none',
      reason:
        'CLAUDE_CODE_SESSION_ID is not set, so this is not run from a Claude Code session',
    };
  }
  const index = readers.readIndex();
  if (index.kind === 'missing') {
    return {
      kind: 'none',
      reason: `there is no sessions index at ${index.path}`,
    };
  }
  if (index.kind === 'failed') {
    return {
      kind: 'none',
      reason: `the sessions index ${index.path} could not be read: ${index.error}`,
    };
  }
  const session = index.sessions.find((one) => one.sessionId === sessionId);
  if (session == null) {
    return {
      kind: 'none',
      reason: `session ${sessionId} is not in the sessions index ${index.path} (its session bead is filed after its first prompt)`,
    };
  }
  const sighting = sessionBeadSighting(session.sightings);
  if (sighting == null) {
    return {
      kind: 'none',
      reason: `the sessions index names no session bead for ${sessionId}`,
    };
  }
  return {beadId: sighting.beadId, kind: 'found', sessionId};
}

// ---------------------------------------------------------------------------
// Chains active in a window
// ---------------------------------------------------------------------------

export interface ActiveCandidate {
  /** Main transcript modified at or after the window's start. */
  mainPath: string;
  sessionId: string;
}

/** A file that vanished between the listing and the stat holds nothing now. */
function modifiedSince(path: string, sinceMs: number): boolean {
  try {
    return statSync(path).mtimeMs >= sinceMs;
  } catch {
    return false;
  }
}

/**
 * Sessions whose main transcript or a subagent transcript was modified at or
 * after `sinceMs`: a file not modified since then holds no request dated in
 * the window. Throws when the transcripts root cannot be listed.
 */
export function recentSessions(
  root: string,
  sinceMs: number,
  list: (dir: string) => string[],
): ActiveCandidate[] {
  const out: ActiveCandidate[] = [];
  for (const project of list(root)) {
    const dir = `${root}/${project}`;
    let entries: string[];
    try {
      entries = list(dir);
    } catch {
      continue; // A file, not a project directory.
    }
    for (const entry of entries) {
      if (!entry.endsWith('.jsonl')) continue;
      const mainPath = `${dir}/${entry}`;
      const sessionId = entry.slice(0, -'.jsonl'.length);
      if (modifiedSince(mainPath, sinceMs)) {
        out.push({mainPath, sessionId});
        continue;
      }
      // A subagent can run on while its parent's file stands still.
      let subagents: string[] = [];
      try {
        subagents = list(`${dir}/${sessionId}/subagents`);
      } catch {
        continue;
      }
      if (
        subagents.some(
          (name) =>
            name.endsWith('.jsonl') &&
            modifiedSince(`${dir}/${sessionId}/subagents/${name}`, sinceMs),
        )
      ) {
        out.push({mainPath, sessionId});
      }
    }
  }
  return out;
}
