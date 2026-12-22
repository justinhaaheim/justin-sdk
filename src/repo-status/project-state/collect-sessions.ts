/**
 * The session and bead half of a run (home-base-5igc3.113.4). threads --json,
 * the live-process read and triage live each run ONCE for every repo; the
 * scan, the export and the holder lookups once per repo.
 *
 * Order: threads and the live processes are started before the git sections
 * (they run while git works); then per repo the scan and the beads; then the
 * holders of matched in-progress beads; then one triage live call for every
 * session and holder; then the transcripts of sessions the scan did not read
 * that will be listed; then the sections.
 */

import type {HoldersOutcome} from '../../thread/holders';
import type {
  LiveProcessesRead,
  ScanRead,
  SessionSources,
  ThreadsRead,
  TranscriptRead,
  TriageRead,
  WorkingDirsRead,
} from './sources';
import type {
  BeadsValue,
  HoldersPart,
  RepoSections,
  Section,
  SessionLive,
  SessionsValue,
} from './types';

import {join} from 'node:path';

import {whereWords} from '../../thread/session-card';
import {beadsSection, HOLDER_LOOKUPS, readRepoBeads} from './beads';
import {
  buildSessions,
  repoSessionIds,
  type SessionsInput,
  threadsOfRepo,
  unplacedLiveIds,
} from './sessions';
import {SCAN_DAYS} from './sources';

export interface StartedSources {
  live: Promise<LiveProcessesRead>;
  threads: Promise<ThreadsRead>;
}

/** Start the run-wide reads, so they run while the git sections are collected. */
export function startSources(sources: SessionSources): StartedSources {
  return {live: sources.liveProcesses(), threads: sources.threads()};
}

/**
 * A live-process read that does not see the session running this command is
 * incomplete: inside the Claude Code sandbox, ps sees only its own processes
 * and returns a short list with no error (D3). Never "none running".
 */
export function checkLiveRead(
  live: LiveProcessesRead,
  selfSessionId: string | null,
): LiveProcessesRead {
  if (live.kind !== 'read' || selfSessionId == null) return live;
  if (live.sessionIds.has(selfSessionId)) return live;
  return {
    command: 'ps -axo pid,tty,command (and the cmux tree)',
    kind: 'failed',
    reason: `the live-process read did not see this very session (${selfSessionId}), so it is incomplete: the Claude Code sandbox hides other processes. Run with the sandbox off`,
  };
}

export interface RepoInput {
  /** The repo's main checkout. */
  root: string;
  /** The git sections; may still be running while the sessions are read. */
  sections: Promise<RepoSections> | RepoSections;
}

export interface RepoOutput {
  beads: Section<BeadsValue>;
  sessions: Section<SessionsValue>;
  tookMs: number;
}

function holdersPart(outcome: HoldersOutcome, triage: TriageRead): HoldersPart {
  if (outcome.kind !== 'found') return outcome;
  return {
    holders: outcome.holders.map((h) => {
      const chain =
        triage.kind === 'read'
          ? triage.bySessionId.get(h.sessionId.toLowerCase())
          : undefined;
      const live: SessionLive | null =
        triage.kind !== 'read'
          ? {kind: 'couldNotCheck', reason: triage.reason}
          : chain == null
            ? null
            : {kind: 'read', ...chain};
      return {
        inbox: h.status == null ? null : whereWords(h.status),
        live,
        problem: h.problem,
        sessionBeadId: h.sessionBeadId,
        sessionId: h.sessionId.toLowerCase(),
        title: h.title,
      };
    }),
    kind: 'found',
  };
}

export async function collectSessionsAndBeads(input: {
  about: readonly string[];
  beadsAt: ReadonlyMap<string, string>;
  now: Date;
  repos: readonly RepoInput[];
  sources: SessionSources;
  started: StartedSources;
}): Promise<RepoOutput[]> {
  const {about, now, sources} = input;
  const threads = await input.started.threads;
  const live = checkLiveRead(await input.started.live, sources.selfSessionId);

  const perRepo: {
    beads: Section<BeadsValue>;
    exported: ReturnType<typeof readRepoBeads>;
    holderOutcomes: Map<string, HoldersOutcome>;
    holdersRefused: string | null;
    root: string;
    scan: ScanRead;
    sections: Promise<RepoSections> | RepoSections;
    started: number;
    tookMs: number;
  }[] = [];
  for (const repo of input.repos) {
    const started = Date.now();
    const scan = await sources.scan(repo.root, now);
    const exported = readRepoBeads(
      repo.root,
      input.beadsAt.get(repo.root) ?? null,
    );
    const beads = beadsSection({
      about,
      exported,
      now,
      root: repo.root,
      sessionTitles: new Map(),
    });
    const holderOutcomes = new Map<string, HoldersOutcome>();
    let holdersRefused: string | null = null;
    if (beads.kind === 'checked') {
      const inProgress = beads.value.matches.filter(
        (m) => m.status === 'in_progress',
      );
      // F7: no holder lookup opens this repo's database unless its br and
      // home-base's are the same version; and the lookup is given the repo's
      // own database, so it never searches another repo's.
      const gate =
        inProgress.length === 0 ? null : await sources.brGate(repo.root);
      if (gate?.kind === 'refused') holdersRefused = gate.reason;
      else {
        const db = join(repo.root, '.beads', 'beads.db');
        for (const match of inProgress.slice(0, HOLDER_LOOKUPS)) {
          holderOutcomes.set(
            match.id,
            await sources.holders(match.id, repo.root, db),
          );
        }
      }
    }
    perRepo.push({
      beads,
      exported,
      holderOutcomes,
      holdersRefused,
      root: repo.root,
      scan,
      sections: repo.sections,
      started,
      tookMs: Date.now() - started,
    });
  }

  // Live sessions that neither threads (any repo) nor a scan places: their
  // transcripts say which repo they belong to.
  const scanned = new Set(
    perRepo.flatMap((r) =>
      r.scan.kind === 'read' ? r.scan.sessions.map((s) => s.sessionId) : [],
    ),
  );
  const transcripts = new Map<string, TranscriptRead>();
  const liveRepoOf = new Map<string, string | null>();
  for (const id of unplacedLiveIds(live, threads, scanned)) {
    const read = await sources.transcript(id);
    transcripts.set(id, read);
    liveRepoOf.set(id, read.kind === 'found' ? read.repoRoot : null);
  }

  // One triage live call for every session of every repo, and every holder.
  const ids = new Set<string>();
  for (const r of perRepo) {
    for (const id of repoSessionIds({
      live,
      liveRepoOf,
      repoRoot: r.root,
      scan: r.scan,
      threads,
    })) {
      ids.add(id);
    }
    for (const outcome of r.holderOutcomes.values()) {
      if (outcome.kind !== 'found') continue;
      for (const h of outcome.holders) ids.add(h.sessionId.toLowerCase());
    }
  }
  const triage: TriageRead =
    ids.size === 0
      ? {bySessionId: new Map(), kind: 'read', tookMs: 0}
      : await sources.triageLive([...ids]);

  const out: RepoOutput[] = [];
  for (const r of perRepo) {
    const started = Date.now();
    const sections = await r.sections;
    const base: SessionsInput = {
      about,
      branches: sections.branches,
      live,
      liveRepoOf,
      mainBranch:
        sections.main.kind === 'checked' ? sections.main.value.branch : null,
      now,
      records: r.exported.kind === 'read' ? r.exported.records : null,
      repoRoot: r.root,
      scan: r.scan,
      threads,
      transcripts,
      triage,
      windowDays: SCAN_DAYS,
      workingDirs: new Map(),
      worktrees: sections.worktrees,
    };
    // Two passes: the first decides which sessions are listed; the second
    // has the transcripts of the listed ones the scan did not read (their
    // fixed last-active time, working directory and resume command).
    const first = buildSessions(base);
    const workingDirs = new Map<string, WorkingDirsRead>();
    if (first.kind === 'checked') {
      for (const s of first.value.shown) {
        workingDirs.set(s.sessionId, await sources.workingDirs(s.sessionId));
        if (s.sources.scan || transcripts.has(s.sessionId)) continue;
        transcripts.set(s.sessionId, await sources.transcript(s.sessionId));
      }
    }
    const sessions = buildSessions({...base, transcripts, workingDirs});

    const titles = new Map<string, string>();
    for (const s of threadsOfRepo(threads, r.root))
      titles.set(s.sessionId, s.title);
    if (sessions.kind === 'checked') {
      for (const s of sessions.value.shown) {
        if (s.title != null) titles.set(s.sessionId, s.title);
      }
    }
    let beads = r.beads;
    if (beads.kind === 'checked') {
      const value = beads.value;
      beads = {
        kind: 'checked',
        value: {
          ...value,
          matches: value.matches.map((m) => {
            if (m.status !== 'in_progress') return m;
            const outcome = r.holderOutcomes.get(m.id);
            return {
              ...m,
              holders:
                r.holdersRefused != null
                  ? {
                      command: `cd ${r.root} && bun run justin-sdk thread holders ${m.id}`,
                      kind: 'couldNotCheck' as const,
                      reason: r.holdersRefused,
                    }
                  : outcome == null
                    ? {
                        command: `bun run justin-sdk thread holders ${m.id}`,
                        kind: 'notLookedUp' as const,
                      }
                    : holdersPart(outcome, triage),
            };
          }),
          openQuestions: value.openQuestions.map((q) => ({
            ...q,
            sessionTitle:
              q.sessionId == null ? null : (titles.get(q.sessionId) ?? null),
          })),
        },
      };
    }
    out.push({beads, sessions, tookMs: r.tookMs + (Date.now() - started)});
  }
  return out;
}
