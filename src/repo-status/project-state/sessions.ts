/**
 * SESSIONS (home-base-5igc3.113.4): which sessions a repo has, whether each is
 * working now, and what its checkout touches. Pure: every source is read
 * before (sources.ts) and handed in, so the tests build it from stand-ins.
 *
 * Which sessions: the union, by session id, of repo-status's 14-day scan,
 * threads --json's sessions for the repo, and the live claude processes whose
 * session belongs to the repo. State: `triage live --json` (D7). Waiting on
 * Justin: threads' status and the open question beads whose `sid:` names the
 * session. What it touches: its checkout's footprint (D8), labelled so.
 *
 * Disagreements between the sources are printed, never resolved (three tools
 * gave three answers on 2026-12-21, home-base-5igc3.113).
 */

import type {TreeIssue} from '../../thread/session-tree';
import type {
  LiveProcessesRead,
  ScanRead,
  ScanSession,
  ThreadsRead,
  ThreadsSession,
  TranscriptRead,
  TriageRead,
  WorkingDirsRead,
} from './sources';
import type {
  BranchesValue,
  QuestionItem,
  Section,
  SessionFootprint,
  SessionItem,
  SessionLive,
  SessionsValue,
  SourcePart,
  WorktreesValue,
} from './types';

import {basename} from 'node:path';

import {isQuestion, openQuestionsOf, sessionOfBead} from './beads';
import {aboutHits, isActive, localTime} from './read-first';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Two "last active" times further apart than this disagree. */
const LAST_ACTIVE_TOLERANCE_MS = 60_000;
const TITLE_CHARS = 100;

export interface SessionsInput {
  about: readonly string[];
  branches: Section<BranchesValue>;
  live: LiveProcessesRead;
  /** The repo each live-only session's transcript places it in. */
  liveRepoOf: ReadonlyMap<string, string | null>;
  /** The default branch, when MAIN was read. */
  mainBranch: string | null;
  now: Date;
  /** This repo's beads, or null when they could not be read. */
  records: readonly TreeIssue[] | null;
  repoRoot: string;
  scan: ScanRead;
  threads: ThreadsRead;
  /** Transcripts read for sessions the scan did not list. */
  transcripts: ReadonlyMap<string, TranscriptRead>;
  triage: TriageRead;
  windowDays: number;
  /** Every working directory of each listed session's transcript. */
  workingDirs: ReadonlyMap<string, WorkingDirsRead>;
  worktrees: Section<WorktreesValue>;
}

/** threads --json's sessions of this repo: its folder name, as the inbox records it. */
export function threadsOfRepo(
  threads: ThreadsRead,
  repoRoot: string,
): ThreadsSession[] {
  if (threads.kind !== 'read') return [];
  const name = basename(repoRoot);
  return threads.sessions.filter((s) => s.repo === name);
}

/**
 * Every session id of this repo, from the three sources: the scan, threads
 * for this repo, and live processes whose session one of those lists or whose
 * transcript places it here. A live session threads lists for another repo is
 * that repo's.
 */
export function repoSessionIds(input: {
  live: LiveProcessesRead;
  liveRepoOf: ReadonlyMap<string, string | null>;
  repoRoot: string;
  scan: ScanRead;
  threads: ThreadsRead;
}): string[] {
  const ids = new Set<string>();
  if (input.scan.kind === 'read') {
    for (const s of input.scan.sessions) ids.add(s.sessionId);
  }
  for (const s of threadsOfRepo(input.threads, input.repoRoot)) {
    ids.add(s.sessionId);
  }
  if (input.live.kind === 'read') {
    for (const id of input.live.sessionIds) {
      if (ids.has(id)) continue;
      if (input.liveRepoOf.get(id) === input.repoRoot) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Live sessions no source places: not in this repo's scan, and not in
 * threads for any repo. Their transcripts say which repo they belong to.
 */
export function unplacedLiveIds(
  live: LiveProcessesRead,
  threads: ThreadsRead,
  scanned: ReadonlySet<string>,
): string[] {
  if (live.kind !== 'read') return [];
  const known = new Set(
    threads.kind === 'read' ? threads.sessions.map((s) => s.sessionId) : [],
  );
  return [...live.sessionIds].filter(
    (id) => !known.has(id) && !scanned.has(id),
  );
}

function part(read: {
  command?: string;
  kind: 'failed' | 'read';
  reason?: string;
  tookMs?: number;
}): SourcePart {
  return read.kind === 'read'
    ? {kind: 'read', tookMs: read.tookMs ?? null}
    : {
        command: read.command ?? null,
        kind: 'couldNotCheck',
        reason: read.reason ?? 'not read',
      };
}

function liveOf(triage: TriageRead, id: string): SessionLive {
  if (triage.kind !== 'read') {
    return {kind: 'couldNotCheck', reason: triage.reason};
  }
  const chain = triage.bySessionId.get(id);
  if (chain == null) {
    return {
      kind: 'couldNotCheck',
      reason: 'triage live --json did not answer for this session',
    };
  }
  return {kind: 'read', ...chain};
}

/** The checkout whose path holds `cwd`: the longest one, so a worktree wins over the primary. */
function checkoutOf(
  cwd: string,
  worktrees: WorktreesValue,
): WorktreesValue['checkouts'][number] | null {
  let best: WorktreesValue['checkouts'][number] | null = null;
  for (const c of worktrees.checkouts) {
    if (cwd === c.path || cwd.startsWith(`${c.path}/`)) {
      if (best == null || c.path.length > best.path.length) best = c;
    }
  }
  return best;
}

function footprintOfCheckout(
  checkout: WorktreesValue['checkouts'][number],
  isLast: boolean,
  input: SessionsInput,
): SessionFootprint {
  let branchFiles: string[] | null = null;
  let branchFilesNote: string | null = null;
  if (checkout.branch == null) {
    branchFilesNote = 'detached HEAD: no branch';
  } else if (checkout.branch === input.mainBranch) {
    branchFiles = [];
    branchFilesNote = `${checkout.branch} is the default branch: no changes of its own against it`;
  } else if (input.branches.kind !== 'checked') {
    branchFilesNote = 'BRANCHES could not be checked';
  } else {
    const row = input.branches.value.listed.find(
      (b) => b.name === checkout.branch,
    );
    if (row == null) {
      branchFiles = [];
      branchFilesNote = `${checkout.branch} has no work off main (merged or mirrored)`;
    } else {
      branchFiles = row.changedFiles;
      if (branchFiles == null)
        branchFilesNote = 'its changed files could not be read';
    }
  }
  return {
    branch: checkout.branch,
    branchFiles,
    branchFilesNote,
    checkout: checkout.path,
    isLast,
    isPrimary: checkout.isPrimary,
    uncommitted: checkout.uncommitted,
  };
}

/**
 * D8: the footprint of every checkout the session worked in, its last one
 * first. `dirs` is every working directory its transcript records (most
 * recent last); when they could not be read, only `lastCwd` is used and the
 * note says so.
 */
function footprintsOf(
  lastCwd: string | null,
  dirs: WorkingDirsRead | null,
  input: SessionsInput,
): {footprints: SessionFootprint[]; note: string | null} {
  const all =
    dirs?.kind === 'read'
      ? [...dirs.dirs].reverse()
      : lastCwd == null
        ? []
        : [lastCwd];
  const partial =
    dirs?.kind === 'failed'
      ? `only its last working directory was mapped: its other ones could not be read (${dirs.reason})`
      : null;
  if (all.length === 0) {
    return {
      footprints: [],
      note: 'its working directory is not known (no transcript read)',
    };
  }
  if (input.worktrees.kind !== 'checked') {
    return {
      footprints: [],
      note: `WORKTREES could not be checked, so the footprint of its checkouts is unknown (${all.join(', ')})`,
    };
  }
  const worktrees = input.worktrees.value;
  const seen = new Set<string>();
  const footprints: SessionFootprint[] = [];
  const gone: string[] = [];
  const last = lastCwd ?? all[0] ?? null;
  const lastCheckout = last == null ? null : checkoutOf(last, worktrees);
  for (const dir of all) {
    const checkout = checkoutOf(dir, worktrees);
    if (checkout == null) {
      gone.push(dir);
      continue;
    }
    if (seen.has(checkout.path)) continue;
    seen.add(checkout.path);
    footprints.push(
      footprintOfCheckout(
        checkout,
        checkout.path === lastCheckout?.path,
        input,
      ),
    );
  }
  footprints.sort((a, b) => Number(b.isLast) - Number(a.isLast));
  const notes = [
    ...(partial == null ? [] : [partial]),
    ...(gone.length === 0
      ? []
      : [
          `${gone.length === 1 ? 'a working directory' : 'working directories'} in no checkout of this repo now (a removed worktree?): ${gone.join(', ')}`,
        ]),
  ];
  return {footprints, note: notes.length === 0 ? null : notes.join('; ')};
}

function shortTitle(text: string | null): string | null {
  if (text == null) return null;
  const one = text.replace(/\s+/gu, ' ').trim();
  return one.length > TITLE_CHARS ? `${one.slice(0, TITLE_CHARS)}…` : one;
}

interface Facts {
  id: string;
  inScan: ScanSession | null;
  inThreads: ThreadsSession | null;
  liveProcess: boolean | null;
  transcript: TranscriptRead | null;
}

function disagreementsOf(
  facts: Facts,
  live: SessionLive,
  lastActive: SessionItem['lastActive'],
  input: SessionsInput,
): string[] {
  const out: string[] = [];
  const {inScan, inThreads, liveProcess} = facts;
  if (input.scan.kind === 'read' && inScan == null) {
    const windowStart = input.now.getTime() - input.windowDays * DAY_MS;
    const at = lastActive == null ? null : new Date(lastActive.at).getTime();
    // V4 (home-base-5igc3.113.12): a session older than the scan's window is
    // left out by design, so that is no disagreement.
    const olderThanWindow = at != null && at < windowStart;
    if (!olderThanWindow) {
      out.push(
        `repo-status's ${input.windowDays}-day scan does not list it${lastActive == null ? ' (its last activity is unknown)' : `, though it was last active ${localTime(lastActive.at)}, inside its window`}`,
      );
    }
  }
  if (input.threads.kind === 'read' && inThreads == null) {
    out.push(
      'threads --json does not list it for this repo (no session bead in the inbox)',
    );
  }
  if (
    inScan == null &&
    inThreads == null &&
    input.live.kind === 'read' &&
    liveProcess === true
  ) {
    out.push('only the live-process read lists it');
  }
  const threadsWorking =
    inThreads != null &&
    (inThreads.endingKind === 'workingNow' ||
      inThreads.status.includes('Working'));
  if (live.kind === 'read') {
    if (threadsWorking && live.state === 'closed') {
      out.push(
        `threads --json says "${inThreads?.status ?? ''}"${inThreads?.endingKind === 'workingNow' ? ' (ending: workingNow)' : ''}; triage live says closed`,
      );
    }
    if (liveProcess === true && live.state === 'closed') {
      out.push('a claude process runs it, but triage live says closed');
    }
    if (liveProcess === false && live.state === 'working') {
      out.push('triage live says working, but no claude process runs it');
    }
  }
  if (
    inThreads?.lastActivityAt != null &&
    lastActive?.source === 'transcript' &&
    Math.abs(
      new Date(inThreads.lastActivityAt).getTime() -
        new Date(lastActive.at).getTime(),
    ) > LAST_ACTIVE_TOLERANCE_MS
  ) {
    out.push(
      `threads --json stores its last activity as ${localTime(inThreads.lastActivityAt)}; its transcript's last message is ${localTime(lastActive.at)}`,
    );
  }
  return out;
}

/** Shown, or the one-line reason it is only counted. */
function listing(
  item: SessionItem,
  hasOpenWork: boolean,
): {shown: true} | {shown: false; why: string} {
  const live = item.live;
  // Anything but closed and unknown is shown: a state this code does not know
  // must be seen, never counted as closed.
  if (
    live.kind === 'read' &&
    live.state !== 'closed' &&
    live.state !== 'unknown'
  ) {
    return {shown: true};
  }
  if (hasOpenWork) return {shown: true};
  if (item.liveProcess === true) return {shown: true};
  if (live.kind === 'couldNotCheck') {
    return {
      shown: false,
      why: 'state not checked (triage live could not answer) and no open question or request',
    };
  }
  if (live.state === 'unknown') {
    return {
      shown: false,
      why: 'state unknown, no open question or request, and no claude process seen',
    };
  }
  return {
    shown: false,
    why: 'closed, with no open question or request',
  };
}

export function buildSessions(input: SessionsInput): Section<SessionsValue> {
  const sources: SessionsValue['sources'] = {
    liveProcesses: part(input.live),
    scan: part(input.scan),
    threads: part(input.threads),
    triageLive: part(input.triage),
  };
  if (input.scan.kind !== 'read' && input.threads.kind !== 'read') {
    // Neither source that lists a repo's sessions could be read: the list is
    // unknown, never empty. (Live processes alone cannot be placed without them.)
    return {
      command: input.scan.command,
      kind: 'couldNotCheck',
      reason: `no list of this repo's sessions could be read: ${input.scan.reason}; ${input.threads.reason}`,
    };
  }
  const scanById = new Map(
    (input.scan.kind === 'read' ? input.scan.sessions : []).map((s) => [
      s.sessionId,
      s,
    ]),
  );
  const threadsById = new Map(
    threadsOfRepo(input.threads, input.repoRoot).map((s) => [s.sessionId, s]),
  );
  const records = input.records ?? [];
  const questionsBySession = new Map<string, QuestionItem[]>();
  const titles = new Map<string, string>();
  for (const q of openQuestionsOf(records, input.now, titles)) {
    if (q.sessionId == null) continue;
    const list = questionsBySession.get(q.sessionId) ?? [];
    list.push(q);
    questionsBySession.set(q.sessionId, list);
  }
  const requestsBySession = new Map<string, number>();
  for (const r of records) {
    if (r.status === 'closed' || isQuestion(r)) continue;
    if (!r.labels.includes('request')) continue;
    const sid = sessionOfBead(r);
    if (sid == null) continue;
    requestsBySession.set(sid, (requestsBySession.get(sid) ?? 0) + 1);
  }

  const shown: SessionItem[] = [];
  const notListed = new Map<string, number>();
  let notListedDisagreements = 0;
  for (const id of repoSessionIds(input)) {
    const inScan = scanById.get(id) ?? null;
    const inThreads = threadsById.get(id) ?? null;
    const transcript =
      inScan == null ? (input.transcripts.get(id) ?? null) : null;
    const liveProcess =
      input.live.kind === 'read' ? input.live.sessionIds.has(id) : null;
    const facts: Facts = {id, inScan, inThreads, liveProcess, transcript};
    const live = liveOf(input.triage, id);

    const cwd =
      inScan?.cwd ?? (transcript?.kind === 'found' ? transcript.cwd : null);
    const transcriptAt =
      inScan?.lastTimestamp ??
      (transcript?.kind === 'found' ? transcript.lastTimestamp : null);
    const lastActive: SessionItem['lastActive'] =
      transcriptAt != null
        ? {at: transcriptAt, source: 'transcript'}
        : inThreads?.lastActivityAt != null
          ? {at: inThreads.lastActivityAt, source: 'threads'}
          : null;
    const openQuestions = questionsBySession.get(id) ?? [];
    const openRequests = requestsBySession.get(id) ?? 0;
    const hasOpenWork =
      input.records == null
        ? (inThreads?.openQuestions ?? 0) > 0 ||
          inThreads?.section === 'needsYou' ||
          inThreads?.section === 'stoppedOpen'
        : openQuestions.length > 0 || openRequests > 0;
    const {footprints, note} = footprintsOf(
      cwd,
      input.workingDirs.get(id) ?? null,
      input,
    );
    const title =
      inThreads?.title ??
      shortTitle(
        inScan?.firstUserMessage ??
          (transcript?.kind === 'found' ? transcript.firstUserMessage : null),
      );
    const files = footprints.flatMap((fp) => [
      ...(fp.uncommitted ?? []),
      ...(fp.branchFiles ?? []),
    ]);
    const working = live.kind === 'read' && isActive(live.state);
    const item: SessionItem = {
      beadId: inThreads?.beadId ?? null,
      cwd,
      disagreements: disagreementsOf(facts, live, lastActive, input),
      footprintNote: note,
      footprints,
      hits: aboutHits(input.about, {
        files: [...new Set(files)],
        name: null,
        title,
      }),
      inbox:
        inThreads == null
          ? null
          : {
              ending: inThreads.endingKind,
              openQuestions: inThreads.openQuestions,
              requests: inThreads.requests,
              section: inThreads.section,
              status: inThreads.status,
            },
      lastActive,
      live,
      liveProcess,
      openQuestions,
      openRequests,
      resume:
        inScan?.resumeCommand ??
        (transcript?.kind === 'found' ? transcript.resumeCommand : null) ??
        `claude --resume ${id}`,
      sessionId: id,
      sources: {
        liveProcess: liveProcess === true,
        scan: inScan != null,
        threads: inThreads != null,
      },
      title,
      // V5 (home-base-5igc3.113.12): "waiting on you" is the SDK's blocking
      // rule (`blockingOf`, group "blocking": open at P0 or P1), as triage uses.
      waitingOnYou:
        !working &&
        (openQuestions.some((q) => q.blocking?.group === 'blocking') ||
          inThreads?.section === 'needsYou' ||
          (inThreads?.status.startsWith('🛑') ?? false)),
    };
    const listed = listing(item, hasOpenWork);
    if (listed.shown) {
      shown.push(item);
    } else {
      notListed.set(listed.why, (notListed.get(listed.why) ?? 0) + 1);
      if (item.disagreements.length > 0) notListedDisagreements += 1;
    }
  }
  const stateRank = (s: SessionItem): number =>
    s.live.kind !== 'read'
      ? 3
      : isActive(s.live.state)
        ? 0
        : s.live.state === 'closed' || s.live.state === 'unknown'
          ? 2
          : 1;
  shown.sort((a, b) => {
    const byState = stateRank(a) - stateRank(b);
    if (byState !== 0) return byState;
    const byWaiting = Number(b.waitingOnYou) - Number(a.waitingOnYou);
    if (byWaiting !== 0) return byWaiting;
    return (b.lastActive?.at ?? '').localeCompare(a.lastActive?.at ?? '');
  });
  return {
    kind: 'checked',
    value: {
      notListed: [...notListed.entries()].map(([why, count]) => ({
        count,
        why,
      })),
      notListedDisagreements,
      shown,
      sources,
      windowDays: input.windowDays,
    },
  };
}
