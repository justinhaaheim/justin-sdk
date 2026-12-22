/**
 * `thread status` and the v4 `thread show` (status report v4, epic
 * home-base-vzwbj.4 D3/D4; built by home-base-vzwbj.4.3). Both print Part 1
 * from the session model; they differ in who reads them and what follows.
 *
 * `thread status` — Claude, before yielding on a work turn (D3):
 *   SESSION BEADS: ENABLED
 *   Part 1, ready to paste (its status is the one the session will have once
 *     Claude stops: never 🏃, and Claude's yield counted as the last message)
 *   What to mark — ONLY what cannot be derived (session-status.ts
 *     `whatToMark`), or "Nothing to mark." When the yield would be ⚠️, one
 *     entry per open request: the close command, keep working, or the P0
 *     (home-base-vzwbj.4.16 G2; home-base-tg45h).
 *   If you stop now the inbox will say: <status> — and for ⚠️ only, what that
 *     leads to, how to settle each open request, and the only reasons to hand
 *     off (G2; home-base-tg45h; home-base-qlxlp)
 * With the knob off it prints `SESSION BEADS: DISABLED` and exits 0 — the line
 * the v4 rule branches on to write the legacy report instead (D6).
 *
 * `thread show [session bead | request or question id | --session <uuid>]` —
 * Justin (or Claude), knob on: Part 1 LIVE (🏃 when the session is running),
 * then `Related epics:` — the nearest epic above each request and each bead
 * the session created, with its open children (related-epics.ts,
 * home-base-y1hg0.7) — then `From Claude:` and the last message Claude
 * yielded with any pasted Part 1 stripped (it was stale the moment it was
 * pasted), then `Your messages:` —
 * every prompt, newest last, each cut at 400 characters (`--full`: uncut).
 *
 * Exit: 0 printed · 1 no session bead, or the sessions index unreadable.
 */

import type {OutputStyle} from '../cli-style';
import type {JobHealthNotice} from '../job-health';
import type {VitalsNotice} from '../vitals';
import type {ChangeCommits} from './ask-changes';
import type {TriageLinksLookup} from './ask-render';
import type {FocusRoot} from './focus-command';
import type {PickupState} from './handoff-auto-pickup';
import type {ChainReaders} from './handoff-chain';
import type {MessageLine} from './message-log';
import type {MessageQuestions} from './message-questions';
import type {
  ChainFooterInput,
  ClaudeMessageInput,
  PartOneView,
  Piece,
} from './part-one';
import type {EnvLike} from './paths';
import type {QuestionMoveReaders, QuestionMoves} from './question-moved';
import type {RelatedEpics} from './related-epics';
import type {
  LeftQuestionRead,
  ReportDelta,
  ReportTurn,
  SnapshotBlock,
} from './report-delta';
import type {SnapshotSaveOutcome} from './report-snapshots';
import type {CodeReviewsLoad} from './review-findings';
import type {ActionLine, OptionalLine} from './session-card';
import type {CreatedBeads} from './session-created';
import type {Measured, SessionModel} from './session-model';
import type {
  MarkItem,
  OverarchingFacts,
  SessionStatus,
  StatusCounts,
} from './session-status';
import type {TriageLinksReader} from './triage-links';

import {readFileSync, renameSync, rmSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

import {fallbackDbOf} from '../beads/br';
import {
  BODY_COLUMN,
  outputStyle,
  pad,
  paint,
  PLAIN_STYLE,
  sectionHeader,
  spacedList,
  wrapHanging,
} from '../cli-style';
import {jobHealthNotice, readJobHealth} from '../job-health';
import {SDK_HANDOFF_CALL, sdkRun} from '../sdk-invocation';
import {readVitals, vitalsNotice} from '../vitals';
import {writeStdout} from '../write-stdout';
import {parseInstant} from './answer-store';
import {changeCommitsOf} from './ask-changes-git';
import {
  type ChainCostRead,
  readChainCost,
  type ReadChainCostInput,
  unknownChainCostRead,
} from './chain-cost';
import {registryChainNamer} from './chain-names';
import {successorsOf} from './chain-step';
import {realChainWalkReaders} from './chain-walk';
import {resolveFocusRoot} from './focus-command';
import {
  PICKUP_DONE_LINE,
  pickupNotDoneWords,
  pickupQuestionsWords,
  pickupRefusedText,
  pickupRunningWords,
} from './handoff-auto-pickup';
import {
  CHAIN_WALK_LIMIT,
  realChainReaders,
  walkUnattendedChain,
} from './handoff-chain';
import {walkedSessionMarks} from './handoff-marks';
import {handoffNumberOf} from './handoff-number';
import {
  chainLines,
  type ChainViewReaders,
  hasHandoffRecord,
  readHandoffChain,
  realChainViewReaders,
  type UnattendedCountView,
} from './handoff-view';
import {leftQuestionReads, resolveMessageQuestions} from './message-questions';
import {
  modModeFallbackLine,
  reportByModMode,
  writeModPending,
} from './mod-report-state';
import {
  chainRequestList,
  readChainRequests,
  realChainRequestReaders,
} from './overarching';
import {
  isOmRuleLine,
  isRuleLine,
  isSeparatorLine,
  partOneView,
  renderPartOne,
  statusWords,
  stripPastedPartOne,
  tildeText,
  whenWords,
} from './part-one';
import {threadsBeadsDir} from './paths';
import {assignMissingQuestionIds} from './question-id-assign';
import {
  checkQuestionMoves,
  questionMoveMarks,
  realQuestionMoveReaders,
} from './question-moved';
import {findRelatedEpics, renderRelatedEpics} from './related-epics';
import {questionsLeftSince} from './report-delta';
import {
  blockShownIn,
  newestShownMessage,
  readTurnEnds,
  reportBaselineFor,
  saveReportSnapshot,
  snapshotBlockOf,
} from './report-snapshots';
import {
  CHAIN_STATE_LIMIT,
  type ChainLookup,
  chainSessionOf,
  NO_CHAIN_LOOKUP,
  type RequestStateLine,
  requestStatesOf,
  successorBeadOf,
  successorToFollow,
} from './request-state';
import {
  chainPredecessors,
  loadCodeReviews,
  reviewMarks,
} from './review-findings';
import {deriveAction, optionalLine} from './session-card';
import {loadCreatedBeads} from './session-created';
import {
  realHandoffNumberReaders,
  realSuccessorBeadReader,
} from './session-handoff';
import {readSessionIndex} from './session-index';
import {
  lastAssistantLine,
  loadSession,
  resolveSessionId,
  userLines,
} from './session-model';
import {
  NO_MARKS,
  SESSION_NAME_LIMIT,
  type SessionMarks,
  stampedHandoffNumber,
} from './session-name';
import {sessionPickupState} from './session-pickup';
import {repairMissingSessionBead, repairRefusalNote} from './session-repair';
import {sessionIdFrom} from './session-select';
import {
  deriveStatus,
  openQuestions,
  statusCounts,
  statusFactsOf,
  whatToMark,
  withNewestSuccessor,
} from './session-status';
import {
  closeCommand,
  forceCloseCommand,
  type Tracker,
  trackerOfBeadsDir,
} from './tracker-words';
import {readSessionModelAt, type SessionModelRead} from './transcript-model';
import {normalizeText, saveStatusBlock} from './trim-guard';

/** `thread show` cuts each of Justin's messages here unless `--full`. */
export const USER_MESSAGE_CUT = 400;

/**
 * Every legacy thread id (the ~/Dev/threads store) starts with this: 847 of
 * 847 in its export, measured 2026-10-11.
 */
export const LEGACY_THREAD_ID_PREFIX = 'th-';

/**
 * R8 (home-base-vzwbj.4.9): with componentConfig.thread.sessionBeads on,
 * `thread show <id>` and `thread answer <id>` take v4 selectors, which left
 * every legacy thread id unreachable (exit 1). True when the selector
 * resolves to NO v4 session AND is a legacy id: the `th-` shape, or an id the
 * legacy store's export holds. A selector v4 resolves always stays v4.
 */
export function routesToLegacyThread(input: {
  cwd: string;
  env: EnvLike;
  selector: string | null;
}): boolean {
  const selector = input.selector?.trim() ?? '';
  if (selector === '') return false;
  const resolved = resolveSessionId({
    cwd: input.cwd,
    env: input.env,
    selector,
    sessionIdOption: null,
  });
  if (resolved.kind === 'found') return false;
  if (selector.startsWith(LEGACY_THREAD_ID_PREFIX)) return true;
  try {
    return readFileSync(
      join(threadsBeadsDir(input.env), 'issues.jsonl'),
      'utf8',
    ).includes(`"id":${JSON.stringify(selector)}`);
  } catch {
    // No legacy export to look in: the id is not shown to be a legacy one,
    // and the v4 handler's refusal names what it searched.
    return false;
  }
}

export const SESSION_BEADS_ENABLED_LINE = 'SESSION BEADS: ENABLED';
export const SESSION_BEADS_DISABLED_LINE = 'SESSION BEADS: DISABLED';

interface CommonOptions {
  cwd?: string;
  env?: EnvLike;
  /**
   * home-base-zoaly D1: where the printed focus commands run the SDK from.
   * Absent: resolved once per run from `cwd` (`resolveFocusRoot`). Tests pass
   * one.
   */
  focusRoot?: FocusRoot;
  now?: Date;
  style?: OutputStyle;
  /** IANA zone for printed times; undefined = this machine's. */
  timeZone?: string;
  /**
   * home-base-5igc3.124 TL4: how the questions' links into the Triage app are
   * looked up; absent = the real lookUpTriageLinks. Tests pass one.
   */
  triageLinks?: TriageLinksReader;
}

/** TL4: the one lookup of a run, over what its report prints, in that order. */
async function triageLinksOf(
  options: CommonOptions,
  input: {
    cwd: string;
    env: EnvLike;
    messageQuestions: MessageQuestions | null;
    model: SessionModel;
  },
): Promise<null | TriageLinksLookup> {
  const {lookUpTriageLinks, questionsToLink} = await import('./triage-links');
  return await (options.triageLinks ?? lookUpTriageLinks)({
    cwd: input.cwd,
    env: input.env,
    questions: questionsToLink(
      openQuestions(input.model),
      input.messageQuestions,
    ),
  });
}

export type ReportLoad =
  | {
      /** The dashboard's "You need to" line (deriveAction), for Part 1. */
      action: ActionLine;
      /** home-base-g22jt.7: review-gate reviews of this session, read now. */
      codeReviews: CodeReviewsLoad;
      /**
       * componentConfig.thread.compactQuestions (home-base-1rxt0.4 D3):
       * unchanged P2 to P4 questions take one line in `thread status`.
       */
      compactQuestions: boolean;
      counts: StatusCounts;
      /**
       * The beads this session created with a plain `br create`, for What to
       * mark (home-base-vzwbj.4.19 D2). Read here, not in loadSession, so the
       * inbox — which never prints What to mark — does not pay for a second
       * pass over every transcript.
       */
      created: Measured<CreatedBeads>;
      /**
       * componentConfig.thread.defaultUsedPrompt (home-base-qzftf.34.2 F1):
       * only where it is on does What to mark judge question timers and name
       * `thread default-used`.
       */
      defaultUsedPrompt: boolean;
      /**
       * componentConfig.thread.handoff.successor: only where it is on does the
       * verdict name the handoff call (home-base-jm5kg.8).
       */
      handoffSuccessor: boolean;
      /**
       * home-base-1rxt0.10 D5 and R3: the chores health file, read now, for
       * Part 1's Jobs line, IN A MAYOR SESSION ONLY (its bead labelled
       * session-role:mayor). Null: not a mayor session (the file is not read),
       * nothing broken, or chores never ran on this Mac.
       */
      jobHealth: JobHealthNotice | null;
      kind: 'loaded';
      /**
       * home-base-idnon: the mayor mark and handoff number for the status
       * block's Session line, the number walked when no label holds it.
       */
      marks: SessionMarks;
      model: SessionModel;
      /** The dashboard's "Optional" line, null when no P1–P4 is open. */
      optional: OptionalLine | null;
      /**
       * home-base-jm5kg.5 D3: the chain's requests for What to mark, read only
       * with titleSummary on (null otherwise).
       */
      overarching: Measured<OverarchingFacts> | null;
      /** home-base-npbse.1.2 item 5, home-base-jm5kg.11.2. */
      pickup: PickupState;
      /**
       * home-base-5erbf: why Questions for you may lack questions the handoff
       * pickup carries here (`pickupQuestionsWords`); null when it is whole.
       */
      questionsIncomplete: null | string;
      /**
       * componentConfig.thread.reportByMod (home-base-eoesm D4): the knob
       * alone; mod mode also needs the mod's marker (mod-report-state.ts).
       */
      reportByMod: boolean;
      /**
       * home-base-l2ejg.5 (D7): each request's state line, by request id,
       * following the handoff chain when this session has a successor.
       */
      requestStates: ReadonlyMap<string, RequestStateLine>;
      /** componentConfig.thread.workspaceDescription (home-base-jm5kg.18). */
      shortLabels: boolean;
      status: SessionStatus;
      /** componentConfig.thread.titleSummary (home-base-ys9t7.9.1). */
      titleSummary: boolean;
      /** componentConfig.thread.trimGuard (home-base-7761p.23). */
      trimGuard: boolean;
      /**
       * home-base-sg9q9.7 D4: home-base `vitals`'s latest result, read now,
       * for Part 1's Vitals line, IN A MAYOR SESSION ONLY, like `jobHealth`.
       * Null: not a mayor session (the file is not read), every check but
       * jobs ok, or vitals never recorded on this Mac.
       */
      vitals: VitalsNotice | null;
    }
  | {detail: string; kind: 'unreadable'}
  | {kind: 'disabled'; reason: string}
  | {kind: 'noSession'; reason: string};

async function knobOn(
  cwd: string,
  env: EnvLike,
): Promise<
  | {ok: false; reason: string}
  | {
      autoPickup: boolean;
      /** componentConfig.thread.chainNames (home-base-l2ejg.11). */
      chainNames: boolean;
      compactQuestions: boolean;
      defaultUsedPrompt: boolean;
      handoffSuccessor: boolean;
      ok: true;
      /** componentConfig.thread.reportByMod (home-base-eoesm D4). */
      reportByMod: boolean;
      shortLabels: boolean;
      titleSummary: boolean;
      trimGuard: boolean;
    }
> {
  const {resolveThreadConfig} = await import('./config');
  const config = resolveThreadConfig({cwd, env});
  return config.sessionBeads
    ? {
        autoPickup: config.handoff.autoPickup,
        chainNames: config.chainNames,
        compactQuestions: config.compactQuestions,
        defaultUsedPrompt: config.defaultUsedPrompt,
        handoffSuccessor: config.handoff.successor,
        ok: true,
        reportByMod: config.reportByMod,
        shortLabels: config.nameWorkspaces && config.workspaceDescription,
        titleSummary: config.titleSummary,
        trimGuard: config.trimGuard,
      }
    : {
        ok: false,
        reason: `componentConfig.thread.sessionBeads is not true (resolved from: ${config.sessionBeadsSource})`,
      };
}

/**
 * The successor's Claude session id, as the inbox resolves it (D3 rule 3): the
 * sessions index line that CREATED the successor's session bead. Null when
 * there is no successor, no such line, or the index could not be read — then
 * deriveAction points at the handoff in Claude's last message instead of
 * naming a session to resume, which is the cautious line, not a reassuring one.
 */
function successorSessionIdOf(
  successor: string | null,
  env: EnvLike,
): string | null {
  if (successor == null) return null;
  const index = readSessionIndex(env);
  if (index.kind !== 'read') return null;
  for (const indexed of index.sessions) {
    for (const sighting of indexed.sightings) {
      if (sighting.event === 'created' && sighting.beadId === successor) {
        return indexed.sessionId;
      }
    }
  }
  return null;
}

/**
 * home-base-l2ejg.5 (D7): the successors of a handed-off session, read for its
 * requests' state lines, so a request the next session carries shows that
 * session's state. Read only when the session bead names a successor
 * (`continued-by:`), one load per link, at most CHAIN_STATE_LIMIT links. Never
 * throws: a successor that cannot be found or loaded is recorded with why,
 * and its requests' lines say so.
 *
 * home-base-1vcgs.2: a link that names two or more successors loads each of
 * them, and the walk goes on from the one the state lines follow
 * (`successorToFollow`: the newest, or the first label when the newest is
 * unknown), so the lines and this walk pick the same successor.
 */
async function successorChainOf(
  model: SessionModel,
  input: {
    /** componentConfig.thread.chainNames, as loadForReport resolved it. */
    chainNames: boolean;
    cwd: string;
    env: EnvLike;
    now: Date;
  },
): Promise<ChainLookup> {
  const found = new Map<string, ReturnType<ChainLookup>>();
  const lookup: ChainLookup = (beadId) =>
    found.get(beadId) ?? {
      kind: 'unknown',
      reason: 'the next session was not looked up',
    };
  let labels: readonly string[] = model.beads.session?.labels ?? [];
  // home-base-l2ejg.11.1: each successor is named as Part 1 names this
  // session (loadForReport): its label, or else the registry, looked up only.
  const namer = input.chainNames
    ? registryChainNamer(input.env, {assign: false})
    : null;
  /** One successor as a chain link, or why it is unknown. Never throws. */
  const load = async (beadId: string): Promise<ReturnType<ChainLookup>> => {
    const sessionId = successorSessionIdOf(beadId, input.env);
    if (sessionId == null) {
      return {
        kind: 'unknown',
        reason: 'the sessions index names no session for it',
      };
    }
    try {
      const loaded = await loadSession({
        cwd: input.cwd,
        env: input.env,
        selector: null,
        sessionIdOption: sessionId,
      });
      if (loaded.kind !== 'loaded') {
        return {
          kind: 'unknown',
          reason: loaded.kind === 'unreadable' ? loaded.detail : loaded.reason,
        };
      }
      const status = deriveStatus(statusFactsOf(loaded.model), {
        asIfYielded: false,
        now: input.now,
      });
      const bead = loaded.model.beads.session;
      return {
        kind: 'found',
        session: chainSessionOf(loaded.model, status, {
          chainNames: input.chainNames,
          ...(bead == null
            ? {}
            : {
                marks: walkedSessionMarks(
                  bead,
                  realHandoffNumberReaders({
                    env: input.env,
                    fallbackDbs: [fallbackDbOf(bead.beadsDir)],
                  }),
                  {chainNames: input.chainNames, namer},
                ),
              }),
        }),
      };
    } catch (error) {
      return {
        kind: 'unknown',
        reason: `it could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
  const followed = new Set<string>();
  for (let hop = 0; hop < CHAIN_STATE_LIMIT; hop += 1) {
    const named = successorsOf(labels);
    const first = successorBeadOf(labels);
    const toLoad = named.length > 1 ? named : first == null ? [] : [first];
    for (const beadId of toLoad) {
      if (!found.has(beadId)) found.set(beadId, await load(beadId));
    }
    const next = successorToFollow(labels, lookup);
    if (next == null || followed.has(next)) break;
    followed.add(next);
    const entry = found.get(next);
    if (entry?.kind !== 'found') break;
    labels = entry.session.labels;
  }
  return lookup;
}

/**
 * home-base-jm5kg.5 D3: every request of this session and the sessions it
 * continues. This session's own requests come from the model already loaded,
 * so a session with no handoff link reads nothing more.
 */
function overarchingFactsOf(
  model: SessionModel,
  input: {cwd: string; env: EnvLike},
): Measured<OverarchingFacts> {
  const session = model.beads.session;
  if (session == null) {
    return {ok: false, reason: 'the session bead was not found'};
  }
  if (model.beads.problems.length > 0) {
    return {ok: false, reason: model.beads.problems.join('; ')};
  }
  const read = readChainRequests(
    {id: session.id, labels: session.labels, title: session.title},
    realChainRequestReaders({
      cwd: input.cwd,
      env: input.env,
      known: new Map([
        [session.id, model.beads.requests.map((node) => node.request)],
      ]),
    }),
  );
  if (read.kind === 'failed') return {ok: false, reason: read.reason};
  return {
    ok: true,
    value: {
      chained: read.sessions.length > 1,
      requests: chainRequestList(read),
    },
  };
}

async function loadForReport(input: {
  asIfYielded: boolean;
  /** loadSession's `checkBdExport`, for the first read (home-base-5igc3.97.8). */
  checkBdExport?: boolean;
  cwd: string;
  env: EnvLike;
  /** How the session is read; default `loadSession`. Tests pass a wrapper. */
  loadSession?: typeof loadSession;
  now: Date;
  selector: string | null;
  sessionId: string | null;
}): Promise<ReportLoad> {
  const knob = await knobOn(input.cwd, input.env);
  if (!knob.ok) return {kind: 'disabled', reason: knob.reason};
  const readSession = input.loadSession ?? loadSession;
  const sessionInput = {
    cwd: input.cwd,
    env: input.env,
    selector: input.selector,
    sessionIdOption: input.sessionId,
  };
  // home-base-5igc3.97.8: the bd check runs once; the re-read below reads the
  // export it left.
  let loaded = await readSession(
    input.checkBdExport === true
      ? {...sessionInput, checkBdExport: true}
      : sessionInput,
  );
  if (loaded.kind !== 'loaded') return loaded;
  // home-base-ttztr: while an attempt holds the lock, What to mark says so
  // instead of offering a command that would wait on it. home-base-j2k6m: the
  // inbox reads the same state through the same function.
  const pickupOf = (read: SessionModel): PickupState =>
    sessionPickupState(read, {autoPickup: knob.autoPickup, env: input.env});
  let pickup = pickupOf(loaded.model);
  // home-base-5erbf: the questions came from the export, read BEFORE the
  // database said `picked-up`. A pickup that finished in between (the capture
  // child carries one question per br write while the session's first `thread
  // status` runs) left them short. br flushes each write, so a second read
  // normally holds them all; if it still lacks the label, Questions for you
  // says the list may be incomplete.
  if (pickup.kind === 'done' && pickup.via === 'database') {
    const again = await readSession(sessionInput);
    if (again.kind === 'loaded') {
      loaded = again;
      pickup = pickupOf(again.model);
    }
  }
  const {model} = loaded;
  // home-base-1vcgs.1 F2: with two or more successors, the newest.
  const facts = withNewestSuccessor(
    statusFactsOf(model),
    model.beads.session?.labels ?? [],
    realSuccessorBeadReader({
      env: input.env,
      fallbackDbs:
        model.beads.session == null
          ? []
          : [fallbackDbOf(model.beads.session.beadsDir)],
    }),
  );
  const status = deriveStatus(facts, {
    asIfYielded: input.asIfYielded,
    now: input.now,
  });
  const counts = statusCounts(model);
  const created = loadCreatedBeads({
    sessionDirs: [...new Set(model.sightings.map((entry) => entry.beadsDir))],
    transcriptPath: model.transcript.path,
    transcriptProblem: model.transcript.lastRecordAt.ok
      ? 'the transcript path is not known'
      : model.transcript.lastRecordAt.reason,
  });
  const marks =
    model.beads.session == null
      ? NO_MARKS
      : walkedSessionMarks(
          model.beads.session,
          realHandoffNumberReaders({
            env: input.env,
            fallbackDbs: [fallbackDbOf(model.beads.session.beadsDir)],
          }),
          // home-base-l2ejg.11: the chain's name, from the label or else the
          // registry, looked up only: `thread status` hands out no name.
          {
            chainNames: knob.chainNames,
            namer: knob.chainNames
              ? registryChainNamer(input.env, {assign: false})
              : null,
          },
        );
  // home-base-l2ejg.5: successors are read only when the bead names one.
  const lookup =
    successorBeadOf(model.beads.session?.labels ?? []) == null
      ? NO_CHAIN_LOOKUP
      : await successorChainOf(model, {
          ...input,
          chainNames: knob.chainNames,
        });
  return {
    // home-base-j8q3e.1.7.2 item 3: Part 1's "You need to" is the dashboard's
    // line, from the same function, so the two never disagree.
    action: deriveAction({
      model,
      status,
      successorSessionId: successorSessionIdOf(facts.successor, input.env),
    }),
    // home-base-g22jt.7 (D16): never throws; a failure is one line.
    codeReviews: await loadCodeReviews({
      env: input.env,
      predecessors: chainPredecessors(model.beads.session, input),
      sessionId: model.sessionId,
    }),
    compactQuestions: knob.compactQuestions,
    counts,
    created,
    defaultUsedPrompt: knob.defaultUsedPrompt,
    handoffSuccessor: knob.handoffSuccessor,
    // home-base-1rxt0.10 R3 (Justin, 2026-11-12: "print into the cc mayor
    // session -- ie a place where we can actually act on it"): only a mayor
    // session's report carries the Jobs line; every other session's has none.
    jobHealth: marks.mayor
      ? jobHealthNotice(readJobHealth(input.env), input.now)
      : null,
    kind: 'loaded',
    marks,
    model,
    optional: optionalLine(counts, model.sessionBeadId),
    overarching: knob.titleSummary ? overarchingFactsOf(model, input) : null,
    pickup,
    questionsIncomplete: pickupQuestionsWords(pickup),
    reportByMod: knob.reportByMod,
    requestStates: requestStatesOf({
      lookup,
      session: chainSessionOf(model, status, {
        chainNames: knob.chainNames,
        marks,
      }),
    }),
    shortLabels: knob.shortLabels,
    status,
    titleSummary: knob.titleSummary,
    trimGuard: knob.trimGuard,
    // home-base-sg9q9.7 D4: the same rule as the Jobs line, R3 above.
    vitals: marks.mayor ? vitalsNotice(readVitals(input.env), input.now) : null,
  };
}

function refusalLines(
  command: string,
  load: Exclude<ReportLoad, {kind: 'loaded'}>,
): string[] {
  switch (load.kind) {
    case 'disabled':
      return [`${SESSION_BEADS_DISABLED_LINE} — ${load.reason}.`];
    case 'noSession':
      return [`${command}: ${load.reason}`];
    case 'unreadable':
      return [`${command}: could not read — ${load.detail}`];
  }
}

// ---------------------------------------------------------------------------
// thread status
// ---------------------------------------------------------------------------

export interface ThreadStatusOptions extends CommonOptions {
  /**
   * `--changes` (home-base-88y8m D1): Progress and Questions for you keep only
   * what is new or changed since the last report. The block saved for the
   * Stop hook is this one; the snapshot's items stay the full set.
   */
  changes?: boolean;
  /**
   * `--full` (home-base-1rxt0.4 D5): every question in full, whatever
   * componentConfig.thread.compactQuestions says. The markers stay.
   */
  full?: boolean;
  /**
   * `--message <path>` (home-base-88y8m D4): Claude's reply, as markdown, shown
   * verbatim inside the block as `## From Claude` and stored in the snapshot.
   * Null or absent: no such section.
   */
  message?: string | null;
  /**
   * home-base-eoesm.3: set only by `thread mod-report` (never from the CLI).
   * The run is the session's own whatever CLAUDE_CODE_SESSION_ID says (the mod
   * names the session); `message` is the answer, already read (null for an
   * empty one); the snapshot is saved shown, with the turn; nothing is printed
   * on stdout (it belongs to mod-report's JSON line) and no trim guard block
   * is saved (nothing pastes this report).
   */
  modReport?: ModReportRun | null;
  /**
   * home-base-5uu56.2.5: the readers of the moved-question check; absent =
   * the real ones (the sessions index and br). For tests.
   */
  questionMoveReaders?: QuestionMoveReaders;
  /**
   * home-base-6xvia D6: how the footer's chain cost is read; absent = the real
   * readChainCost (chain-cost.ts). For tests.
   */
  readChainCost?: (input: ReadChainCostInput) => Promise<ChainCostRead>;
  /**
   * `--report-file <path>` (home-base-88y8m D2): also write the full report,
   * the block alone, to this path (relative to `cwd`). Null or absent: none.
   */
  reportFile?: string | null;
  sessionId: string | null;
}

/** home-base-eoesm.3: what `thread mod-report` asks of the report path. */
export interface ModReportRun {
  message: null | string;
  shownAt: Date;
  turn: ReportTurn;
}

/** home-base-eoesm.3: the core's exit code and what its snapshot save did. */
export interface ThreadStatusResult {
  /**
   * home-base-5igc3.54: on the mod-report path (`modReport` set), the block a
   * session would paste: Part 1 from the 🛑 line through the ♒ line, changes
   * only under `changes`. Null on every other path.
   */
  block: null | string;
  code: number;
  /** Null when no snapshot was saved (not the session's own run, or none). */
  snapshot: null | SnapshotSaveOutcome;
}

/** home-base-eoesm D5: the second line of `thread status` in mod mode. */
export const REPORT_BY_MOD_LINE = 'REPORT BY MOD: ON';

/**
 * home-base-eoesm D5: the steps `thread status` prints in mod mode, in place
 * of Part 1. Plain words for Claude; one item each.
 */
export const REPORT_BY_MOD_STEPS: readonly (readonly Piece[])[] = [
  [
    'The status-report mod shows Justin the status report after your turn ends, and sends him the report file. It puts your final message in the report under From Claude.',
  ],
  [
    'Your final message is your own part only, as markdown: Answers, Things you should know, Deviations, What I learned. Justin sees it in full as your answer.',
  ],
  [
    'Do not paste the status block. Do not run ',
    {code: 'thread status'},
    ' with ',
    {code: '--message'},
    ' or ',
    {code: '--report-file'},
    '. Do not send the report file.',
  ],
  [
    'Act on What to mark below, as always. When Justin asks for the full report in chat, ',
    {code: sdkRun('thread status --full')},
    ' prints it to paste, as before.',
  ],
];

/**
 * readMessageFile's rules on text already read: line endings normalised and
 * trailing blank lines trimmed, and a line the block's bounds read refused.
 * An empty text is `''` here (home-base-eoesm.3: an empty answer still gets
 * its report); readMessageFile refuses it.
 */
export function messageTextOf(
  raw: string,
): {ok: false; why: string} | {ok: true; text: string} {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') lines.pop();
  if (lines.length === 0) return {ok: true, text: ''};
  const text = lines.join('\n');
  const bound = lines.findIndex(
    (line) => isRuleLine(line) || isSeparatorLine(line),
  );
  if (bound !== -1) {
    return {
      ok: false,
      why: `line ${bound + 1} is a line of 🛑 or ♒ (or ─), which would end the report block early`,
    };
  }
  const om = lines.findIndex(isOmRuleLine);
  if (om !== -1) {
    return {
      ok: false,
      why: `line ${om + 1} is a line of 🕉, which would end the report block early`,
    };
  }
  return {ok: true, text};
}

/**
 * D4: why a `--message` file is refused (exit 2, nothing saved), or its text:
 * line endings normalised to `\n` and trailing blank lines trimmed, otherwise
 * as written. A line the block's bounds read (a 🛑 rule, a ♒ separator, a 🕉
 * rule) would end the pasted block early, so `thread show`, the Stop hook and
 * the `/full-report` hook would cut Claude's message out of it: refused too.
 * home-base-88y8m.3 F3: only a line MADE of 🕉 is refused (isOmRuleLine, the
 * same test the bounds use); a sentence that mentions 🕉 passes.
 */
export function readMessageFile(
  path: string,
): {ok: false; why: string} | {ok: true; text: string} {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    return {
      ok: false,
      why: `it could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const text = messageTextOf(raw);
  if (text.ok && text.text === '') return {ok: false, why: 'it is empty'};
  return text;
}

/** D4: the stderr line for a refused `--message` file. */
export function messageFileRefusedLine(path: string, why: string): string {
  return `thread status: the message file ${path} was refused: ${why}. Nothing was printed or saved.`;
}

/**
 * home-base-88y8m.8 R5: the stderr line when a readable `--message` file had no
 * report to go into, so its message was neither shown nor saved (exit 1).
 */
export function messageNotShownLine(path: string, why: string): string {
  return `thread status: the message in ${path} was not shown or saved: ${why}.`;
}

/** D1: `--changes` with `--full`, refused with exit 2. */
export const CHANGES_WITH_FULL_REFUSAL =
  'thread status: --changes and --full cannot be used together: --changes prints only what changed, --full prints every question in full.';

/**
 * One "What to mark" entry, in plain words, with the command that fixes it,
 * and (home-base-vzwbj.4.16 G2) the lines under it — `[]` for every kind but
 * `requestOpenNoBlocker`.
 */
export interface MarkView {
  code: string | null;
  sub: Piece[][];
  text: string;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * G2: what to do with an open request when the yield would be ⚠️. Plain
 * words, one request per entry: the close command when its work is done; when
 * it is not, keep working, or file the P0 that it cannot move without
 * (home-base-tg45h: never a handoff, which is not a way to stop and is said
 * once, on the verdict). `--force` appears HERE ONLY, for a request
 * whose open questions are old-shape children (br refuses to close a parent
 * with open children); a request with an open real child lists the child
 * instead of a close command.
 */
function requestOpenLines(
  item: Extract<MarkItem, {kind: 'requestOpenNoBlocker'}>,
  tracker: Tracker,
): MarkView {
  const {request} = item;
  const where =
    request.status === 'in_progress'
      ? 'is in progress'
      : `is still open (status ${request.status})`;
  const allClosed = item.childrenAllClosed
    ? ', every child bead is closed,'
    : '';
  const close = closeCommand(tracker, request.id);
  let done: Piece[];
  if (item.openChildren.length > 0) {
    const n = item.openChildren.length;
    done = [
      `work done → ${plural(n, 'child bead is', 'child beads are')} still open: ${item.openChildren.map((child) => child.id).join(', ')} — close ${n === 1 ? 'it' : 'them'} first`,
    ];
  } else if (item.oldShapeQuestions.length > 0) {
    const n = item.oldShapeQuestions.length;
    done = [
      'work done → ',
      {code: forceCloseCommand(tracker, request.id)},
      tracker === 'br'
        ? ` (--force because ${n === 1 ? 'its open question for Justin is a child bead' : `its ${n} open questions for Justin are child beads`} of the request, the old way, and br will not close a parent with open children; --force closes the request and leaves ${n === 1 ? 'the question' : 'them'} open)`
        : ` (${n === 1 ? 'its open question for Justin is a child bead' : `its ${n} open questions for Justin are child beads`} of the request, the old way; bd closes the request and leaves ${n === 1 ? 'the question' : 'them'} open)`,
    ];
  } else {
    const n = item.openQuestions.length;
    done = [
      'work done → ',
      {code: close},
      n === 0
        ? ''
        : ` (${n === 1 ? 'its open question for Justin stays open' : `its ${n} open questions for Justin stay open`}; questions never keep a request open)`,
    ];
  }
  // home-base-tg45h: there is no command that raises an ask's priority, and
  // `br update --priority 0` would leave its P1–P3 default on a P0. So a
  // question already filed is filed again at P0 and the old one closed; a
  // close reason without the answer prefix never reads as Justin's answer.
  const filed = [...item.openQuestions, ...item.oldShapeQuestions];
  const raise: Piece[] =
    filed.length === 0
      ? []
      : [
          ` (already filed as ${filed.map((question) => question.id).join(', ')}? File it again at P0, then close the old one: `,
          {
            code: closeCommand(
              tracker,
              filed.length === 1 && filed[0] != null ? filed[0].id : '<id>',
              '"raised to P0 as <new id>"',
            ),
          },
          ')',
        ];
  return {
    code: null,
    sub: [
      done,
      [
        'not done, and you can go on → keep working; act on the default of any P1–P3 question Justin has not answered',
      ],
      [
        'not done, and it cannot move without Justin → file that question as a P0: ',
        {code: sdkRun(`thread ask "…" --priority 0 --to ${request.id}`)},
        ...raise,
      ],
    ],
    text: `Request ${request.id} ("${request.title}") ${where}${allClosed} and nothing blocks it.`,
  };
}

/** How much of Justin's first message the all-closed line quotes. */
export const FIRST_MESSAGE_CUT = 300;

/** The first message as one line, cut at FIRST_MESSAGE_CUT characters. */
export function firstMessageQuote(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= FIRST_MESSAGE_CUT
    ? flat
    : `${flat.slice(0, FIRST_MESSAGE_CUT).trimEnd()}…`;
}

/** home-base-yukaf.3: every request closed — check his first message first. */
function allRequestsClosedLine(
  item: Extract<MarkItem, {kind: 'allRequestsClosed'}>,
): MarkView {
  const closed =
    item.closedCount === 1
      ? 'The one request is closed'
      : `All ${item.closedCount} requests are closed`;
  const still =
    'does not exist and is not answered in your message, it is still a request:';
  const code = sdkRun('thread request "…"');
  const first = item.firstMessage;
  if (!first.ok) {
    return {
      code,
      sub: [],
      text: `⚠️ ${closed}, but Justin's first message could not be read (${first.reason}). Read it in the transcript. If anything he asked for there, or later, ${still}`,
    };
  }
  if (first.value == null) {
    return {
      code,
      sub: [],
      text: `⚠️ ${closed}, but the message log holds no message from Justin, so his first message cannot be quoted. Read it in the transcript. If anything he asked for there, or later, ${still}`,
    };
  }
  return {
    code,
    sub: [],
    text: `${closed}. Justin's first message was: "${firstMessageQuote(first.value)}". If anything he asked for there, or later, ${still}`,
  };
}

/**
 * home-base-ys9t7.9.1: Justin's own example of a good summary (home-base-
 * ys9t7.9, 2026-10-30), quoted in the item so the session sees the shape.
 */
export const TITLE_SUMMARY_EXAMPLE =
  'Build shortcut helper app; make installable via link; iterate on inspect utility';

function titleSummaryLine(
  item: Extract<MarkItem, {kind: 'titleSummary'}>,
): MarkView {
  const n = item.since.length;
  let why: string;
  switch (item.why) {
    case 'autoTitle':
      why = `The session is still titled with the first line of Justin's first prompt ("${item.title}").`;
      break;
    case 'filedSince':
      why = `The session title ("${item.title}") was set before ${n === 1 ? 'this request was' : `these ${n} requests were`} filed: ${item.since.map((request) => `"${request.title}"`).join('; ')}.`;
      break;
    case 'unrecorded':
      why = `The session title ("${item.title}") may not cover all ${item.requestCount} of this session's requests: when it was set is not recorded.`;
      break;
  }
  const chain = item.continues != null;
  const extend = chain
    ? ` This session continues ${item.continues}: extend the summary it inherited rather than replace it.`
    : '';
  return {
    code: sdkRun('thread title "…"'),
    sub: [],
    text: `${why} Rewrite it as a short summary, under ${SESSION_NAME_LIMIT} characters, of everything this session${chain ? ' and the sessions it continues' : ''} asked for and talked about, done or open, like "${TITLE_SUMMARY_EXAMPLE}".${extend} It names the inbox entry and the cmux workspace.`,
  };
}

function quoted(requests: readonly {id: string; title: string}[]): string {
  return requests
    .map((request) => `"${request.title}" (${request.id})`)
    .join('; ');
}

/**
 * home-base-jm5kg.5 D3: is the overarching request still the whole of the
 * work? Each way out is its own line, with its command (as requestOpenLines).
 */
export function overarchingLines(
  item: Extract<MarkItem, {kind: 'overarching'}>,
): MarkView {
  const scope = item.chained
    ? 'this session and the sessions it continues'
    : 'this session';
  const fileNew = sdkRun('thread request --overarching "…"');
  const retitle = sdkRun('thread title "…"');
  const over = item.overarching;
  if (item.why === 'none' || over == null) {
    return {
      code: null,
      sub: [
        [
          'one of them describes all of it → ',
          {code: sdkRun('thread request --overarching --bead <request id>')},
        ],
        ['none of them does → file the one that does: ', {code: fileNew}],
      ],
      text: `${scope === 'this session' ? 'This session has' : 'This session and the sessions it continues have'} ${item.requests.length} requests, and none is marked as the overarching request: the one whose title describes the whole of the work, done and open. Its title becomes the session title, which names the inbox entry and the cmux workspace. The requests: ${quoted(item.requests)}.`,
    };
  }
  const confirm = sdkRun(`thread request --overarching --bead ${over.id}`);
  const name = `The overarching request ${over.id} ("${over.title}")`;
  switch (item.why) {
    case 'duplicate':
      return {
        code: confirm,
        sub: [],
        text: `${item.duplicates.length + 1} requests are marked overarching: ${over.id} (marked last, so it is the one used) and ${item.duplicates.map((issue) => issue.id).join(', ')}. Mark it again to unmark the others:`,
      };
    case 'titleDiffers':
      return {
        code: null,
        sub: [
          [
            'it still fits → set the session title from it again: ',
            {code: confirm},
          ],
          [
            'the work has grown → retitle the request and the session together: ',
            {code: retitle},
          ],
        ],
        text: `The session title ("${item.sessionTitle}") is not the title of its overarching request ${over.id} ("${over.title}"); the session title is meant to be that title.`,
      };
    case 'filedSince':
    case 'unrecorded': {
      const n = item.since.length;
      const why =
        item.why === 'filedSince'
          ? `${name} was set before ${n === 1 ? 'this request was' : `these ${n} requests were`} filed: ${quoted(item.since)}.`
          : `${name} carries no record of when it was set, so it may predate the other requests.`;
      return {
        code: null,
        sub: [
          ['it does → record that you checked: ', {code: confirm}],
          [
            'the work has grown → retitle it (the session follows): ',
            {code: retitle},
          ],
          [
            `the work has changed direction → file the new one (${over.id} stays a request): `,
            {code: fileNew},
          ],
        ],
        text: `${why} Does it still describe the whole of the work in ${scope}, done and open? A new request can reframe the work: a session that began with a question may now be a refactor.`,
      };
    }
  }
}

/** One "What to mark" entry, in plain words, with the command that fixes it. */
export function markLine(
  item: MarkItem,
  /** home-base-5igc3.97 D9: the session's tracker; br's words by default. */
  tracker: Tracker = 'br',
): MarkView {
  switch (item.kind) {
    case 'overarching':
      return overarchingLines(item);
    case 'allRequestsClosed':
      return allRequestsClosedLine(item);
    case 'requestChildrenClosed':
      return {
        code: closeCommand(tracker, item.request.id),
        sub: [],
        text: `Request ${item.request.id} ("${item.request.title}") has every child closed but is still open: close it, or say in your message what remains.`,
      };
    case 'requestOpenNoBlocker':
      return requestOpenLines(item, tracker);
    case 'shortLabel':
      return {
        code: sdkRun(
          `thread request --bead ${item.request.id} --short "<2 to 5 words>"`,
        ),
        sub: [],
        text: `Request ${item.request.id} ("${item.request.title}") has no short label, so the cmux workspace description shows its title cut. Give it one, like a compact commit message:`,
      };
    case 'unstaged': {
      // home-base-l2ejg.5 (D7): the stage is what each request's state line
      // reads its "next" from; the ladder is named so the right one is picked.
      const made = plural(item.commits, 'commit', 'commits');
      const ladder = item.ladder.join(', ');
      const [only] = item.requests;
      if (item.requests.length === 1 && only != null) {
        return {
          code: sdkRun(`thread stage ${only.id} <stage>`),
          sub: [],
          text: `Request ${only.id} ("${only.title}") has no stage, and this session made ${made}. Mark the stage it reached (${ladder}):`,
        };
      }
      return {
        code: sdkRun('thread stage <request id> <stage>'),
        sub: [],
        text: `${item.requests.length} open requests have no stage, and this session made ${made}: ${item.requests.map((request) => request.id).join(', ')}. Mark the stage each reached (${ladder}):`,
      };
    }
    case 'noRequest': {
      const what = [
        item.commits > 0
          ? `${item.commits} commit${item.commits === 1 ? '' : 's'}`
          : null,
        item.uncommitted > 0
          ? `${item.uncommitted} uncommitted path${item.uncommitted === 1 ? '' : 's'}`
          : null,
        // R3: commit evidence that matched no commit in this checkout.
        item.unmatchedCommits > 0
          ? `${item.unmatchedCommits} commit command${item.unmatchedCommits === 1 ? '' : 's'} that matched no commit here`
          : null,
      ]
        .filter((part): part is string => part != null)
        .join(' and ');
      return {
        code: sdkRun('thread request "…"'),
        sub: [],
        text: `${what} in this session, and no request filed: file one for the work Justin asked for.`,
      };
    }
    case 'adoptCandidate': {
      // home-base-vzwbj.4.19 D2.
      const n = item.under.length;
      const under =
        n === 0
          ? ''
          : ` (nor ${n === 1 ? 'is the bead' : `are the ${n} beads`} this session filed under it)`;
      return {
        code: sdkRun(`thread request --bead ${item.bead.id}`),
        sub: [],
        text: `This session created ${item.bead.id} ("${item.bead.title}", ${item.bead.status.replace(/_/g, ' ')}), which is not a request${under}. If Justin asked for this, adopt it:`,
      };
    }
    case 'createdNotFound': {
      const ids = item.missing.map((entry) => entry.id);
      const searched = [
        ...new Set(item.missing.flatMap((entry) => entry.searched)),
      ];
      return {
        code: null,
        sub: [],
        text: `⚠️ Could not check whether ${ids.join(', ')}, created by this session with br create, ${ids.length === 1 ? 'is a request' : 'are requests'} Justin asked for: ${ids.length === 1 ? 'it is' : 'they are'} not in ${searched.length > 0 ? searched.join(' or ') : 'any beads export this session names'}.`,
      };
    }
    case 'createdNotThen':
      // home-base-j8q3e.13 F6.
      return {
        code: null,
        sub: [],
        text: `ℹ️ Named in the output of a br create in this session, but not created by it then, so not listed to adopt: ${item.beads.map((bead) => `${bead.id} (${bead.why})`).join('; ')}.`,
      };
    case 'undecided':
      // home-base-vzwbj.4.19 D3.
      return {
        code: sdkRun('thread request "…"'),
        sub: [],
        text: `Every request is closed, but "${item.bead.title}" (${item.bead.id}) is still undecided. If it decides work Justin wants, that work is an open request:`,
      };
    case 'pickupNotDone':
      return {
        code: item.command,
        sub: [],
        text: pickupNotDoneWords(item.reason),
      };
    case 'pickupRunning':
      return {
        code: sdkRun('thread status'),
        sub: [],
        text: pickupRunningWords(item.pid),
      };
    case 'titleSummary':
      return titleSummaryLine(item);
    case 'autoTitle':
      return {
        code: sdkRun('thread title "…"'),
        sub: [],
        text: `The session is still titled with the first line of Justin's first prompt ("${item.title}"): give it a plain-words name.`,
      };
    case 'unchecked':
      return {
        code: null,
        sub: [],
        text: `⚠️ Could not check ${item.what}: ${item.reason}.`,
      };
    case 'defaultTimerRanOut':
      // home-base-qzftf.34 DU3. By bead id: a Q id two questions share is
      // refused, and the bead id never is.
      return {
        code: sdkRun(`thread default-used ${item.bead.id}`),
        sub: [],
        // home-base-qzftf.34.2 F2: a default that waits for him is never used.
        text: `Justin did not answer "${item.bead.title}" (${item.bead.id}) before its timer ran out at ${item.deadline}. A default that waits for his answer (it builds or changes nothing until he answers) is never used: leave the question open. If you go ahead on its default (${item.defaultText}) and it builds or changes something, mark it, so it leaves his inbox:`,
      };
  }
}

export const VERDICT_LABEL = 'If you stop now the inbox will say:';

/**
 * home-base-vzwbj.4.16 G2: what a ⚠️ yield leads to, and the way out — said on
 * the verdict line, for ⚠️ ONLY (every other verdict is a real place to stop).
 */
export const OPEN_WORK_CONSEQUENCE =
  ' — Justin will be told to resume this session.';

function pieces(parts: readonly Piece[], color: boolean): string {
  return parts
    .map((part) => {
      if (typeof part === 'string') return tildeText(part);
      if ('strong' in part) {
        const text = tildeText(part.strong);
        return color ? paint(text, ['bold'], true) : `**${text}**`;
      }
      return color ? paint(part.code, ['cyan'], true) : `\`${part.code}\``;
    })
    .join('');
}

/**
 * home-base-tg45h decision 2: what to do with each open request before
 * stopping on ⚠️, in this order. An unanswered P1–P3 question is not a reason
 * to stop: its default is the plan.
 */
export const OPEN_WORK_SETTLE: readonly Piece[] = [
  'Before you stop, settle each open request: close it if its work is done; keep working if you can, acting on the default of any P1–P3 question Justin has not answered; or, if it cannot move without his answer, file that question as a P0.',
];

/**
 * The reasons to hand off, in the words of the handoff rule's "When to hand
 * off" (templates/rules/handoff.md; home-base-qlxlp). "Its context is nearly
 * full" is gone: it was undefined, so sessions guessed, and seven of eight
 * mayor sessions handed off before their 400k wind-down notice arrived.
 */
const HANDOFF_REASONS =
  ' only when Justin tells you to, when a wind-down notice tells you to, or when you are in the last 10% of a hard limit whose size you have been told. Never hand off before a wind-down notice in anticipation of one.';

/**
 * home-base-tg45h decision 1: handing off is not a way to stop. It used to
 * sit beside "close" and "file the P0" as a peer, and on 2026-10-19 a session
 * whose only pending questions were optional handed off with its context far
 * from full.
 */
export const OPEN_WORK_HANDOFF: readonly Piece[] = [
  'Handing off is not a way to stop: run ',
  {code: SDK_HANDOFF_CALL},
  HANDOFF_REASONS,
];

/**
 * The same rule where componentConfig.thread.handoff.successor is off
 * (home-base-jm5kg.8): tg45h's guidance stays, and no handoff command is named,
 * because Justin is not ready for repos without the knob to learn it.
 */
export const OPEN_WORK_HANDOFF_UNNAMED: readonly Piece[] = [
  `Handing off is not a way to stop: hand off${HANDOFF_REASONS}`,
];

/**
 * The verdict: one line, and for ⚠️ two more saying what to do (G2;
 * home-base-tg45h): settle each open request, and hand off only for the
 * handoff rule's reasons. `handoffSuccessor` is the repo's successor knob: only
 * where it is on does the last line name the handoff call.
 */
export function verdictLines(
  status: SessionStatus,
  style: OutputStyle,
  handoffSuccessor: boolean,
): string[] {
  const words = tildeText(statusWords(status));
  const head = style.color
    ? `${pad(2)}${paint(VERDICT_LABEL, ['bold'], true)} ${words}`
    : `${VERDICT_LABEL} ${words}`;
  if (status.kind !== 'openWork') return [head];
  // On a TTY each paragraph wraps at the body indent and has an empty line
  // before it (home-base CLAUDE.md, Terminal output style); piped, it is one
  // plain line, as Claude reads it.
  const line = (parts: readonly Piece[]): string =>
    style.color
      ? `\n${wrapHanging(pieces(parts, true), {
          hang: 2,
          indent: 2,
          width: style.width,
        })}`
      : pieces(parts, false);
  return [
    `${head}${OPEN_WORK_CONSEQUENCE}`,
    line(OPEN_WORK_SETTLE),
    line(handoffSuccessor ? OPEN_WORK_HANDOFF : OPEN_WORK_HANDOFF_UNNAMED),
  ];
}

/** The view Part 1 renders from, whichever form it is rendered in. */
function statusPartOneView(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
  options: {
    /** home-base-6xvia D6 (partOneView's chainFooter), computed once per run. */
    chainFooter?: ChainFooterInput | null;
    /** home-base-5igc3.127.1 S5 (partOneView's changeCommits). */
    changeCommits?: ChangeCommits | null;
    changesOnly?: boolean;
    delta?: ReportDelta | null;
    /** home-base-zoaly D1 (partOneView's focusRoot), resolved once per run. */
    focusRoot?: FocusRoot | null;
    /** home-base-5igc3.4 D4 (partOneView's foldUnknown). */
    foldUnknown?: boolean;
    /** home-base-5igc3.4 D3 (partOneView's leftQuestions). */
    leftQuestions?: null | ReadonlyMap<string, LeftQuestionRead>;
    /** home-base-88y8m D4: `--message`'s text, shown as `## From Claude`. */
    message?: null | string;
    /** home-base-88y8m D5: the ids that text names, resolved once per run. */
    messageQuestions?: MessageQuestions | null;
    now: Date;
    questionIdProblems?: readonly string[];
    timeZone?: string;
    /** home-base-5igc3.124 TL4, looked up once per run. */
    triageLinks?: null | TriageLinksLookup;
  },
): PartOneView {
  return partOneView({
    action: load.action,
    chainFooter: options.chainFooter ?? null,
    changeCommits: options.changeCommits ?? null,
    changesOnly: options.changesOnly === true,
    codeReviews: load.codeReviews,
    counts: load.counts,
    delta: options.delta ?? null,
    focusRoot: options.focusRoot ?? null,
    foldUnknown: options.foldUnknown === true,
    jobs: load.jobHealth,
    leftQuestions: options.leftQuestions ?? null,
    marks: load.marks,
    message: options.message == null ? null : {at: null, text: options.message},
    messageQuestions: options.messageQuestions ?? null,
    model: load.model,
    now: options.now,
    optional: load.optional,
    questionIdProblems: options.questionIdProblems ?? [],
    questionsIncomplete: load.questionsIncomplete,
    requestStates: load.requestStates,
    status: load.status,
    timeZone: options.timeZone,
    triageLinks: options.triageLinks ?? null,
    vitals: load.vitals,
  });
}

/** The steps block, in the style `thread status` prints. */
export function reportByModStepsBlock(style: OutputStyle): string {
  if (style.color) {
    return [
      sectionHeader('Report by mod: your steps', {color: true, emoji: '📮'}),
      ...REPORT_BY_MOD_STEPS.map((step) =>
        wrapHanging(`${paint('-', ['dim'], true)} ${pieces(step, true)}`, {
          hang: BODY_COLUMN + 2,
          indent: BODY_COLUMN,
          width: style.width,
        }),
      ),
    ].join('\n\n');
  }
  return [
    '**Report by mod: your steps:**',
    ...REPORT_BY_MOD_STEPS.map((step) => `- ${pieces(step, false)}`),
  ].join('\n\n');
}

export function renderThreadStatus(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
  options: {
    /** home-base-6xvia D6 (partOneView's chainFooter), computed once per run. */
    chainFooter?: ChainFooterInput | null;
    /** home-base-5igc3.127.1 S5 (partOneView's changeCommits). */
    changeCommits?: ChangeCommits | null;
    /** home-base-88y8m D1: `--changes`, only what changed (needs `delta`). */
    changesOnly?: boolean;
    /**
     * home-base-1rxt0.4: the last report and the compact switch. Absent: no
     * markers, every question in full.
     */
    delta?: ReportDelta | null;
    /** home-base-zoaly D1 (partOneView's focusRoot), resolved once per run. */
    focusRoot?: FocusRoot | null;
    /** home-base-5igc3.4 D4 (partOneView's foldUnknown). */
    foldUnknown?: boolean;
    /** home-base-5igc3.4 D3 (partOneView's leftQuestions). */
    leftQuestions?: null | ReadonlyMap<string, LeftQuestionRead>;
    /** home-base-88y8m D4: `--message`'s text. */
    message?: null | string;
    /** home-base-88y8m D5: the ids the message names, resolved. */
    messageQuestions?: MessageQuestions | null;
    /**
     * home-base-eoesm.6 F8: the loud line (modModeFallbackLine) printed under
     * the first line, above Part 1, when the mod loaded in this session but is
     * not shown running. Absent or null: no line.
     */
    modFallbackLine?: null | string;
    now: Date;
    /** home-base-1rxt0.4 D4: why some questions got no id in this run. */
    questionIdProblems?: readonly string[];
    /**
     * home-base-5uu56.2.5: the open questions whose named work moved after
     * they were filed (checkQuestionMoves). Absent or null: not checked.
     */
    questionMoves?: null | QuestionMoves;
    /**
     * home-base-eoesm D5: this session is in mod mode and the run is plain
     * `thread status`. The mode line and the steps replace Part 1. Absent or
     * false: the output is what it always was.
     */
    reportByMod?: boolean;
    style: OutputStyle;
    timeZone?: string;
    /** home-base-5igc3.124 TL4, looked up once per run. */
    triageLinks?: null | TriageLinksLookup;
  },
): string {
  const {style} = options;
  const reportByMod = options.reportByMod === true;
  const view = statusPartOneView(load, options);
  // home-base-5igc3.97 D9: commands are spelled for the session's tracker.
  const tracker = trackerOfBeadsDir(load.model.beads.session?.beadsDir);
  const partOne = reportByMod
    ? reportByModStepsBlock(style)
    : renderPartOne(view, style);
  const marks = [
    ...whatToMark(load.model, load.status, load.created, {
      ...(load.overarching != null ? {overarching: load.overarching} : {}),
      // home-base-qzftf.34.2 F1: timers are judged only with the knob on;
      // without `now`, whatToMark names no defaultTimerRanOut item.
      ...(load.defaultUsedPrompt ? {now: options.now.getTime()} : {}),
      pickup: load.pickup,
      shortLabels: load.shortLabels,
      titleSummary: load.titleSummary,
    }).map((item) => markLine(item, tracker)),
    // home-base-g22jt.7: each confirmed finding with no outcome.
    ...reviewMarks(view.codeReviews),
    // home-base-5uu56.2.5 S3: each open question whose named work moved.
    ...questionMoveMarks(options.questionMoves, options.timeZone, tracker),
  ].map((mark) => ({...mark, text: tildeText(mark.text)}));
  let markBlock: string;
  if (marks.length === 0) {
    markBlock = style.color ? `${pad(2)}Nothing to mark.` : 'Nothing to mark.';
  } else if (style.color) {
    markBlock = [
      sectionHeader('What to mark', {color: true, emoji: '✏️'}),
      ...marks.map((mark) =>
        [
          wrapHanging(
            `${paint('-', ['dim'], true)} ${mark.text}${mark.code == null ? '' : ` ${paint(mark.code, ['cyan'], true)}`}`,
            {hang: BODY_COLUMN + 2, indent: BODY_COLUMN, width: style.width},
          ),
          ...mark.sub.map((line) =>
            wrapHanging(`${paint('-', ['dim'], true)} ${pieces(line, true)}`, {
              hang: BODY_COLUMN + 4,
              indent: BODY_COLUMN + 2,
              width: style.width,
            }),
          ),
        ].join('\n'),
      ),
    ].join('\n\n');
  } else {
    markBlock = [
      '**What to mark:**',
      ...marks.map((mark) =>
        [
          `- ${mark.text}${mark.code == null ? '' : ` \`${mark.code}\``}`,
          ...mark.sub.map((line) => `  - ${pieces(line, false)}`),
        ].join('\n'),
      ),
    ].join('\n\n');
  }
  // home-base-jm5kg.11.2: said only when the export does not show it, because
  // that is the one case where the rest of this output cannot.
  // home-base-npbse.1.4: a refusal is not retried and no command fixes it, so it
  // is said here and is not an item in What to mark.
  const pickupLine =
    load.pickup.kind === 'done' && load.pickup.via === 'database'
      ? PICKUP_DONE_LINE
      : load.pickup.kind === 'refused'
        ? `⚠️ ${pickupRefusedText(load.pickup.reason)}`
        : null;
  const pickupLines =
    pickupLine == null
      ? []
      : [style.color ? `${pad(2)}${pickupLine}` : pickupLine];
  const fallback = options.modFallbackLine ?? null;
  return spacedList([
    reportByMod
      ? `${SESSION_BEADS_ENABLED_LINE}\n${REPORT_BY_MOD_LINE}`
      : fallback == null
        ? SESSION_BEADS_ENABLED_LINE
        : `${SESSION_BEADS_ENABLED_LINE}\n${style.color ? paint(fallback, ['bold', 'yellow'], true) : fallback}`,
    partOne,
    markBlock,
    ...pickupLines,
    verdictLines(load.status, style, load.handoffSuccessor).join('\n'),
  ]);
}

/**
 * D2: the stderr line when `--report-file` wrote nothing. A file already at the
 * path is left as it was, and the line says it is not this run's.
 */
export function reportFileFailedLine(path: string, why: string): string {
  return `thread status: the report file was not written to ${path}: ${why}. Any file already there is from an earlier run.`;
}

/**
 * D2: write the report file. Null when written, else why it was not.
 * home-base-88y8m.8 R2: through a temporary file in the same directory and a
 * rename, as report-snapshots.ts writeSnapshots does, so a failed write never
 * leaves half a report at the path, and reportFileFailedLine stays true: any
 * file there is a whole one from an earlier run.
 */
export function writeReportFile(path: string, text: string): string | null {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${text}\n`);
    renameSync(temp, path);
    return null;
  } catch (error) {
    try {
      rmSync(temp, {force: true});
    } catch {
      // The temp file is the smaller problem; the caller reports the real one.
    }
    return error instanceof Error ? error.message : String(error);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * home-base-6xvia D5: why the Session line's number is `[#?]`, from the same
 * readers walkedSessionMarks used: an unreadable `handoff-number:` label's
 * reason, else the chain walk's. Read only when the number is unknown, so a
 * known number costs nothing. Null when no reader gives a reason. Never throws.
 */
function indexUnknownReasonOf(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
  env: EnvLike,
): null | string {
  const bead = load.model.beads.session;
  if (load.marks.handoff !== 'unknown' || bead == null) return null;
  const stamped = stampedHandoffNumber(bead.labels);
  if (stamped.kind === 'unreadable') return stamped.reason;
  try {
    const number = handoffNumberOf(
      bead,
      realHandoffNumberReaders({
        env,
        fallbackDbs: [fallbackDbOf(bead.beadsDir)],
      }),
    );
    return number.kind === 'unknown' ? number.reason : null;
  } catch (error) {
    return `reading the chain threw: ${errorText(error)}`;
  }
}

/**
 * home-base-6xvia D6: the footer's input, computed ONCE per `thread status`
 * run for the session it reports on, and passed to the printed block, the
 * saved block and the report file alike. `own` (this run's session is the one
 * running the command) turns on D7's walk shortcut, which is correct only
 * for the running session. Never throws: a failure is an UNKNOWN line.
 */
async function chainFooterOf(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
  input: {
    cwd: string;
    env: EnvLike;
    now: Date;
    own: boolean;
    read: (input: ReadChainCostInput) => Promise<ChainCostRead>;
    timeZone: string | undefined;
  },
): Promise<ChainFooterInput> {
  const bead = load.model.beads.session;
  let cost: ChainCostRead;
  if (bead == null) {
    cost = unknownChainCostRead('the session bead was not found');
  } else {
    try {
      cost = await input.read({
        beadId: bead.id,
        cwd: input.cwd,
        env: input.env,
        nowMs: input.now.getTime(),
        startIsRunningSession: input.own,
        ...(input.timeZone == null ? {} : {timeZone: input.timeZone}),
      });
    } catch (error) {
      // readChainCost never throws; a reader passed in by a caller might.
      cost = unknownChainCostRead(
        `measuring the chain's cost threw: ${errorText(error)}`,
      );
    }
  }
  return {cost, indexUnknownReason: indexUnknownReasonOf(load, input.env)};
}

/**
 * runThreadStatus's body, and (home-base-eoesm.3 item 3) the one report path
 * `thread mod-report` reuses, with `modReport` set: the report file it writes
 * is what `thread status --changes --message <file> --report-file <path>`
 * writes, from the same code.
 */
export async function threadStatusCore(
  options: ThreadStatusOptions,
): Promise<ThreadStatusResult> {
  const done = (code: number): ThreadStatusResult => ({
    block: null,
    code,
    snapshot: null,
  });
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? new Date();
  const style = options.style ?? outputStyle(process.stdout);
  const modReport = options.modReport ?? null;
  // home-base-zoaly D1: once per run, for the Pane line and every Its tab line.
  const focusRoot = options.focusRoot ?? resolveFocusRoot(cwd);
  // home-base-88y8m D1: one prints only what changed, the other every
  // question in full; refused before anything is read or written.
  if (options.changes === true && options.full === true) {
    console.error(CHANGES_WITH_FULL_REFUSAL);
    return done(2);
  }
  // home-base-88y8m D4: read before anything is loaded, printed or saved, so a
  // message that cannot be shown stops the run instead of being dropped.
  // home-base-eoesm.3: mod-report hands its answer in, already read.
  let message: null | string = modReport?.message ?? null;
  const messagePath =
    modReport != null || options.message == null
      ? null
      : resolve(cwd, options.message);
  if (messagePath != null) {
    const read = readMessageFile(messagePath);
    if (!read.ok) {
      console.error(messageFileRefusedLine(messagePath, read.why));
      return done(2);
    }
    message = read.text;
  }
  const reportPath =
    options.reportFile == null ? null : resolve(cwd, options.reportFile);
  const loadInput = {
    asIfYielded: true,
    // home-base-5igc3.97.8: in a bd store, an export bd itself wrote may lack
    // this session's beads; check them against bd once (bd-own-export.ts).
    checkBdExport: true,
    cwd,
    env,
    now,
    selector: null,
    sessionId: options.sessionId,
  };
  let load = await loadForReport(loadInput);
  // home-base-4ay2j D1: past the race, a bead the capture hook failed to file
  // is filed (or re-indexed) here, once, under the capture lock (D3). The line
  // goes to stderr: stdout is the block a session pastes.
  if (load.kind === 'noSession') {
    const own = sessionIdFrom(options.sessionId, env);
    if (own.ok) {
      const repair = await repairMissingSessionBead({
        by: 'thread status',
        cwd,
        env,
        now,
        sessionId: own.id,
      });
      if (repair.kind === 'repaired') {
        console.error(repair.line);
        load = await loadForReport(loadInput);
      } else {
        const note = repairRefusalNote(repair);
        if (note != null) load = {...load, reason: `${load.reason}. ${note}`};
      }
    }
  }
  if (load.kind === 'disabled') {
    // Exit 0: "off" is an answer the rule branches on, not a failure (D6).
    // home-base-eoesm.3: mod-report's stdout is its JSON line alone.
    (modReport == null ? console.log : console.error)(
      refusalLines('thread status', load).join('\n'),
    );
    // home-base-88y8m D2: a report file was asked for and none was written,
    // so this is a failure for that caller, said on stderr. home-base-88y8m.8
    // R5: so is a message that went into no report.
    let failed = false;
    if (messagePath != null) {
      console.error(
        messageNotShownLine(messagePath, 'session beads are off here'),
      );
      failed = true;
    }
    if (reportPath != null) {
      console.error(
        reportFileFailedLine(reportPath, 'session beads are off here'),
      );
      failed = true;
    }
    return done(failed ? 1 : 0);
  }
  if (load.kind !== 'loaded') {
    console.error(refusalLines('thread status', load).join('\n'));
    if (messagePath != null) {
      console.error(
        messageNotShownLine(messagePath, 'there is no report to put it in'),
      );
    }
    if (reportPath != null) {
      console.error(
        reportFileFailedLine(reportPath, 'there is no report to write'),
      );
    }
    return done(1);
  }
  // home-base-7761p.23 D2: BEFORE anything is printed, because sessions pipe
  // this through `| head` and a closed pipe must not lose the save. Always the
  // markdown form, which is what a session sees and pastes, even when this run
  // prints ANSI. Only the session running the command: a run of `--session
  // <other>` saves nothing, because a session on an old SDK saves nothing itself
  // and would be held to a block its own paste can never match.
  // home-base-eoesm.3: mod-report runs for the session it names, which is the
  // session whose turn just ended, so its run is that session's own.
  const own =
    modReport != null || env.CLAUDE_CODE_SESSION_ID === load.model.sessionId;
  // home-base-eoesm.3 (conductor addition): mod mode for this session, read
  // once, before anything is written, because F5 below changes what is.
  // home-base-eoesm.6 F8: it needs evidence that the mod ran at the end of the
  // previous turn; this run is inside a turn, which has written no turn_duration
  // yet, so the transcript's two newest are the previous turn's end and the one
  // before it. Not read in mod-report's own run: that runs after its turn's
  // record, and nothing it does depends on the mode (it prints no stdout and
  // writes no pending.json).
  const {transcript} = load.model;
  const modMode =
    load.reportByMod && modReport == null
      ? reportByModMode({
          env,
          knob: true,
          sessionId: load.model.sessionId,
          turnEnds: () =>
            transcript.path == null
              ? {
                  kind: 'failed',
                  reason: transcript.lastRecordAt.ok
                    ? 'the transcript path is not known'
                    : transcript.lastRecordAt.reason,
                }
              : readTurnEnds(transcript.path, {beforeMs: null, count: 2}),
        })
      : null;
  const inModMode = modMode?.on === true;
  // F8: the mod loaded here but is not shown running: one loud line above
  // Part 1, and the paste path.
  const fallbackLine = modMode == null ? null : modModeFallbackLine(modMode);
  // home-base-eoesm.6 F5: in mod mode the mod makes the report, so the
  // session's own run with --message or --report-file is a plain run: the
  // steps printed, no report file, pending.json still written, exit 0.
  // Otherwise a session acting on habit pastes the block and sends the file,
  // and the mod reports the same turn again. A `--session <other>` run and
  // mod-report's own run keep every flag, as does any run outside mod mode.
  // The message file was still read and checked above, before the load: an
  // unreadable one is exit 2 in every mode.
  const asPlain =
    inModMode &&
    own &&
    modReport == null &&
    (messagePath != null || reportPath != null);
  if (asPlain) message = null;
  const reportTo = asPlain ? null : reportPath;
  const fullAsked = options.full === true && !asPlain;
  // home-base-1rxt0.4 D4, home-base-4wfoz D2: an open question with no id
  // from the machine-wide counter (filed before it existed, even one holding
  // an old per-chain id, or when no number could be handed out) gets one now,
  // once. In the session's own run only, like the saves below, and before
  // anything is rendered, so the block printed and the block saved hold the
  // same ids. It never throws: a failure is a line in the block.
  let questionIdProblems: string[] = [];
  const sessionBead = load.model.beads.session;
  if (own && sessionBead != null) {
    const ids = assignMissingQuestionIds({
      beadsDir: sessionBead.beadsDir,
      env,
      questions: openQuestions(load.model),
      // home-base-5igc3.97 D10(a): never into another repo's store when private.
      writer: {cwd, sessionId: load.model.sessionId},
    });
    questionIdProblems = ids.problems;
    const added = new Map(ids.assigned.map((entry) => [entry.id, entry.label]));
    if (added.size > 0) {
      const {model} = load;
      load = {
        ...load,
        model: {
          ...model,
          beads: {
            ...model.beads,
            questions: model.beads.questions.map((question) => {
              const label = added.get(question.id);
              return label == null
                ? question
                : {...question, labels: [...question.labels, label]};
            }),
          },
        },
      };
    }
  }
  // home-base-1rxt0.4 D6: ONE delta for the save and the print, so the block
  // the trim guard holds is the block printed. The last report is read before
  // this run's own snapshot is saved, though the order does not matter: this
  // run is after the previous turn ended, so its snapshot is never chosen.
  const delta: ReportDelta = {
    baseline: reportBaselineFor({
      // home-base-5igc3.4 D1: a session that has shown no report of its own
      // and continues another compares with the last report Justin saw from
      // its chain. The readers are made only when its bead says `continues:`.
      chain: {
        bead:
          sessionBead == null
            ? null
            : {id: sessionBead.id, labels: sessionBead.labels},
        limit: CHAIN_WALK_LIMIT,
        readers: () => realChainWalkReaders({cwd, env}),
      },
      env,
      sessionId: load.model.sessionId,
      transcript:
        load.model.transcript.path != null
          ? {ok: true, path: load.model.transcript.path}
          : {
              ok: false,
              reason: load.model.transcript.lastRecordAt.ok
                ? 'the transcript path is not known'
                : load.model.transcript.lastRecordAt.reason,
            },
    }),
    compact: load.compactQuestions && !fullAsked,
  };
  const changesOnly = options.changes === true && !asPlain;
  // home-base-6xvia D6: the footer's chain index and chain cost, read ONCE
  // and shown in the report file, the saved block and the printed block alike.
  const chainFooter = await chainFooterOf(load, {
    cwd,
    env,
    now,
    own,
    read: options.readChainCost ?? readChainCost,
    timeZone: options.timeZone,
  });
  // home-base-88y8m D5: the question ids the message names, looked up ONCE
  // (the lookup reads every export the sessions index knows) and shown in the
  // printed block, the saved block and the report file alike.
  const messageQuestions =
    message == null
      ? null
      : resolveMessageQuestions({
          env,
          firstDirs: [
            ...new Set(load.model.sightings.map((entry) => entry.beadsDir)),
          ],
          open: openQuestions(load.model),
          text: message,
        });
  // home-base-5igc3.124 TL4, TL5: looked up ONCE, for a report that goes to
  // him. Plain `thread status` opens every turn, and in mod mode it prints
  // steps, so neither pays for a load of the inbox.
  const triageLinks =
    changesOnly || fullAsked || message != null || reportTo != null
      ? await triageLinksOf(options, {
          cwd,
          env,
          messageQuestions,
          model: load.model,
        })
      : null;
  // home-base-5igc3.4 D3: against a report from the handoff chain, what a
  // read shows of each question that left the open list, read ONCE here.
  const leftQuestions =
    changesOnly &&
    delta.baseline.kind === 'found' &&
    delta.baseline.source.kind === 'chain' &&
    // As changesOf: with beads unread or the export behind, no question is
    // said to have left at all.
    load.model.beads.problems.length === 0 &&
    load.model.exportBehind == null
      ? leftQuestionReads({
          env,
          firstDirs: [
            ...new Set(load.model.sightings.map((entry) => entry.beadsDir)),
          ],
          ids: questionsLeftSince(
            delta.baseline,
            new Set(openQuestions(load.model).map((question) => question.id)),
          ),
        })
      : null;
  // home-base-88y8m D2: the full report for Justin, from the same load and the
  // same last report: every item, the markers, every question whole (no
  // one-line fold), and nothing after the ♒ line. Written before stdout, like
  // the saves below, so a closed pipe cannot lose it; a failure is said after
  // stdout, which the session still needs. home-base-5igc3.4 D4: written
  // before the chat block is built, because that block folds questions only
  // when this file holds them in full.
  let reportFileError: string | null = null;
  // home-base-5igc3.127.1 S5: read once, for the file and the block.
  const changeCommits = changeCommitsOf(
    [
      ...openQuestions(load.model),
      ...(messageQuestions?.items ?? []).flatMap((item) =>
        'issue' in item ? [item.issue] : [],
      ),
    ],
    {
      env,
      ...(options.timeZone == null ? {} : {timeZone: options.timeZone}),
    },
  );
  if (reportTo != null) {
    const fileView = statusPartOneView(load, {
      chainFooter,
      changeCommits,
      delta: {...delta, compact: false},
      focusRoot,
      message,
      messageQuestions,
      now,
      questionIdProblems,
      timeZone: options.timeZone,
      triageLinks,
    });
    reportFileError = writeReportFile(
      reportTo,
      renderPartOne(fileView, PLAIN_STYLE),
    );
  }
  const foldUnknown = reportTo != null && reportFileError == null;
  const view = statusPartOneView(load, {
    chainFooter,
    changeCommits,
    changesOnly,
    delta,
    focusRoot,
    foldUnknown,
    leftQuestions,
    message,
    messageQuestions,
    now,
    questionIdProblems,
    timeZone: options.timeZone,
    triageLinks,
  });
  // The markdown block a session sees and pastes: the trim guard's saved text,
  // and (home-base-sg9q9.11 F1) what the Stop hook looks for in the final
  // message to mark this snapshot shown. Under --changes (home-base-88y8m D1)
  // it is the changes-only block, because that is the one pasted; the
  // snapshot's items below are still every item (view.snapshot).
  const blockText = renderPartOne(view, PLAIN_STYLE);
  // Only the session's own run saves, like the block below: a `--session
  // <other>` run must not become another session's last report.
  let snapshot: null | SnapshotSaveOutcome = null;
  if (own) {
    snapshot = saveReportSnapshot({
      at: now,
      block: snapshotBlockOf(blockText),
      env,
      items: view.snapshot,
      message,
      // home-base-eoesm.3: shown when saved, and counted by its turn.
      modReport:
        modReport == null
          ? null
          : {shownAt: modReport.shownAt, turn: modReport.turn},
      sessionId: load.model.sessionId,
    });
    if (snapshot.kind === 'failed') {
      console.error(
        `thread status: could not save what this report shows at ${snapshot.path}, so this report can never count as one Justin saw: the next turn's report compares with an earlier report he saw, or, with none, prints every question in full: ${snapshot.error}`,
      );
    }
  }
  // home-base-eoesm.3 (conductor addition): the session's own run in mod
  // mode, any flags, writes pending.json, which the runner mod gates its
  // `thread mod-report` process on. Before stdout, like the saves above; a
  // failure is a stderr line.
  if (inModMode && own && modReport == null) {
    const pendingError = writeModPending({
      at: now,
      // home-base-eoesm.8: the runner runs mod-report from here.
      cwd,
      env,
      sessionId: load.model.sessionId,
    });
    if (pendingError != null) {
      console.error(
        `thread status: could not write pending.json for the status-report mod, so it may show no report this turn: ${pendingError}`,
      );
    }
  }
  // home-base-eoesm.3: the file is mod-report's whole product. Nothing pastes
  // this report, so no trim guard block, and stdout is its JSON line.
  if (modReport != null) {
    if (reportTo != null && reportFileError != null) {
      console.error(reportFileFailedLine(reportTo, reportFileError));
      return {block: blockText, code: 1, snapshot};
    }
    return {block: blockText, code: 0, snapshot};
  }
  if (load.trimGuard && own) {
    const saved = saveStatusBlock({
      at: now,
      env,
      sessionId: load.model.sessionId,
      text: blockText,
    });
    if (saved.kind === 'failed') {
      console.error(
        `thread status: could not save this block for the Stop hook's trim guard at ${saved.path}: ${saved.error}`,
      );
    }
  }
  // home-base-5uu56.2.5: thread status only (thread show and the inbox never
  // pay for it), this session's open questions only, one br read per DB (S5).
  const questionMoves = checkQuestionMoves({
    ownDirs: [...new Set(load.model.sightings.map((entry) => entry.beadsDir))],
    questions: openQuestions(load.model),
    readers: options.questionMoveReaders ?? realQuestionMoveReaders(env),
    sessionBeadId: load.model.sessionBeadId,
  });
  // home-base-eoesm D5: plain `thread status` in a session in mod mode prints
  // the steps for that mode in place of Part 1. --changes or --full alone
  // prints what it always did; the session's own run with --message or
  // --report-file is a plain run (home-base-eoesm.6 F5, asPlain above).
  const reportByMod =
    asPlain ||
    (inModMode &&
      options.changes !== true &&
      options.full !== true &&
      messagePath == null &&
      reportPath == null);
  await writeStdout(
    `${renderThreadStatus(load, {chainFooter, changeCommits, changesOnly, delta, focusRoot, foldUnknown, leftQuestions, message, messageQuestions, modFallbackLine: fallbackLine, now, questionIdProblems, questionMoves, reportByMod, style, timeZone: options.timeZone, triageLinks})}\n`,
  );
  if (reportTo != null && reportFileError != null) {
    console.error(reportFileFailedLine(reportTo, reportFileError));
    return {block: null, code: 1, snapshot};
  }
  return {block: null, code: 0, snapshot};
}

/** `thread status`: print, return the exit code. */
export async function runThreadStatus(
  options: ThreadStatusOptions,
): Promise<number> {
  return (await threadStatusCore(options)).code;
}

// ---------------------------------------------------------------------------
// thread show (v4)
// ---------------------------------------------------------------------------

export interface SessionShowOptions extends CommonOptions {
  /** `--full`: Justin's messages uncut. */
  full: boolean;
  /** A session bead id, a session id, or a request/question id. */
  selector: string | null;
  sessionId: string | null;
}

/** One of Justin's messages, cut at USER_MESSAGE_CUT unless `full`. */
export function cutMessage(text: string, full: boolean): string {
  const trimmed = text.trim();
  if (full || trimmed.length <= USER_MESSAGE_CUT) return trimmed;
  const rest = trimmed.length - USER_MESSAGE_CUT;
  return `${trimmed.slice(0, USER_MESSAGE_CUT).trimEnd()}… (${rest} more character${rest === 1 ? '' : 's'}; --full shows them)`;
}

function messageStamp(
  line: MessageLine,
  now: Date,
  timeZone?: string,
): string | null {
  const ms = parseInstant(line.at);
  return ms == null ? null : whenWords(new Date(ms), now, timeZone);
}

/**
 * The epics this session's requests and created beads sit under
 * (home-base-y1hg0.7), read from the same exports as its tree. Read here and
 * not in `loadForReport`, so `thread status` and the inbox never pay for it.
 */
export function relatedEpicsOf(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
): RelatedEpics {
  return findRelatedEpics({
    created: load.created,
    sessionDirs: [
      ...new Set(load.model.sightings.map((entry) => entry.beadsDir)),
    ],
    tree: load.model.beads,
  });
}

/**
 * home-base-mbnjv.3 (D9, C9): the "Handoff chain" section's lines, or null
 * when the session bead carries no handoff label (no section is printed, so a
 * session that never handed off prints exactly what it did before). The
 * chain runs both ways from this session; the unattended count is the chain
 * walk's (walkUnattendedChain) from the newest session, the one the gate
 * would count from on the next handoff.
 */
export function handoffSectionLines(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
  readers: {chain: ChainReaders; view: ChainViewReaders},
): string[] | null {
  const session = load.model.beads.session;
  if (session == null) return null;
  if (!hasHandoffRecord(session.labels)) return null;
  const chain = readHandoffChain(load.model.sessionBeadId, readers.view);
  if ('kind' in chain) {
    return [`⚠️ The handoff chain could not be read: ${chain.reason}`];
  }
  const newest = chain.nodes.at(-1)?.beadId ?? null;
  // A walk that stopped before the newest end does not know the newest
  // session, so it does not claim a count for it (rule 7).
  const forwardStopped = chain.problems.length > 0;
  let unattended: UnattendedCountView;
  if (newest == null || forwardStopped) {
    unattended = {
      kind: 'unknown',
      newest: null,
      reason: 'the chain could not be read to its end (below)',
    };
  } else {
    const walked = walkUnattendedChain(newest, readers.chain);
    unattended =
      walked.kind === 'counted'
        ? {count: walked.unattendedHandoffs, kind: 'counted', newest}
        : {kind: 'unknown', newest, reason: walked.reason};
  }
  return chainLines(chain, unattended);
}

/**
 * The real readers of the "Handoff chain" section. The beads are read fresh
 * through br, as before; the reverse search for a half-written link
 * (home-base-lasun.1 F1) is walkChain's own, over the beads exports the
 * sessions index names. Like walkChain's, it misses a `continues:` label that
 * is in a database and not yet in its export.
 */
export function realHandoffSectionReaders(input: {cwd: string; env: EnvLike}): {
  chain: ChainReaders;
  view: ChainViewReaders;
} {
  const walkReaders = realChainWalkReaders(input);
  return {
    chain: realChainReaders(input),
    view: {
      ...realChainViewReaders(input),
      findContinuing: (beadId) => walkReaders.findContinuing(beadId, null),
    },
  };
}

/**
 * home-base-en116 D6: the "Model" section's line. The model and effort of
 * the session's newest reply, or that it is not known and why (never a
 * guessed name).
 */
export function sessionModelLine(read: SessionModelRead): string {
  if (read.kind === 'unknown') return `⚠️ Not known: ${read.reason}.`;
  const effort =
    read.effort == null
      ? 'effort not recorded in its transcript'
      : `effort ${read.effort}`;
  return `${read.model}, ${effort} (its newest reply${read.at == null ? '' : `, ${read.at}`})`;
}

/** home-base-en116 D6: the session's model, from its transcript path. */
export function sessionModelOfLoad(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
): SessionModelRead {
  const path = load.model.transcript.path;
  return path == null
    ? {kind: 'unknown', reason: 'its transcript was not found'}
    : readSessionModelAt(path);
}

export function renderSessionShow(
  load: Extract<ReportLoad, {kind: 'loaded'}>,
  options: {
    /** home-base-5igc3.127.1 S5 (partOneView's changeCommits). */
    changeCommits?: ChangeCommits | null;
    /** home-base-zoaly D1 (partOneView's focusRoot), resolved once per run. */
    focusRoot?: FocusRoot | null;
    full: boolean;
    /** The "Handoff chain" section (`handoffSectionLines`); null = none. */
    handoff?: string[] | null;
    /**
     * home-base-88y8m D4: the newest shown report's message (`storedMessageOf`),
     * shown in Part 1 as `## From Claude` with its time. Null or absent: none.
     */
    message?: ClaudeMessageInput | null;
    /**
     * home-base-88y8m.8 R4: the printed block of the report that message was
     * stored with (`storedMessageOf`). The From Claude line says the message
     * is in Part 1 above only when Claude's last message holds this block.
     * Null or absent: it is not said.
     */
    messageBlock?: SnapshotBlock | null;
    /** home-base-88y8m D5: the ids that message names, resolved. */
    messageQuestions?: MessageQuestions | null;
    /**
     * home-base-en116 D6: the session's model and effort from its transcript
     * (`readSessionModelAt`), shown as the "Model" section. Absent or null:
     * no section.
     */
    model?: null | SessionModelRead;
    now: Date;
    /** The "Related epics" section's content (`relatedEpicsOf`). */
    related: RelatedEpics;
    style: OutputStyle;
    timeZone?: string;
    /** home-base-5igc3.124 TL4, looked up once per run. */
    triageLinks?: null | TriageLinksLookup;
  },
): string {
  const {now, style, timeZone} = options;
  const {model} = load;
  const related = renderRelatedEpics(options.related, style);
  const handoff = options.handoff ?? null;
  const message = options.message ?? null;
  const modelLine =
    options.model == null ? null : sessionModelLine(options.model);
  const partOne = renderPartOne(
    partOneView({
      action: load.action,
      changeCommits: options.changeCommits ?? null,
      codeReviews: load.codeReviews,
      counts: load.counts,
      focusRoot: options.focusRoot ?? null,
      jobs: load.jobHealth,
      marks: load.marks,
      message,
      messageQuestions: options.messageQuestions ?? null,
      model,
      now,
      optional: load.optional,
      questionsIncomplete: load.questionsIncomplete,
      requestStates: load.requestStates,
      status: load.status,
      timeZone,
      triageLinks: options.triageLinks ?? null,
      vitals: load.vitals,
    }),
    style,
  );

  // ---- From Claude ----
  const last = lastAssistantLine(model.log);
  let claude: string;
  if (!last.ok) claude = `⚠️ Unknown: ${last.reason}.`;
  else if (last.value == null)
    claude = '(Claude has not yielded in this session yet.)';
  else {
    const stripped = stripPastedPartOne(last.value.text);
    // home-base-88y8m D4: with a stored message, the pasted block WAS Claude's
    // message, and Part 1 above shows it. home-base-88y8m.8 R4: only when the
    // block pasted last is the one that message was stored with; a later
    // block that was never marked shown is another report.
    const messageBlock = options.messageBlock ?? null;
    claude =
      stripped !== ''
        ? stripped
        : message != null &&
            'text' in message &&
            messageBlock != null &&
            blockShownIn(messageBlock, normalizeText(last.value.text))
          ? '(Claude’s last message was the report; its message is in Part 1 above, under From Claude.)'
          : '(Claude’s last message was only a pasted Part 1.)';
  }

  // ---- Your messages ----
  const users = userLines(model.log);
  let mine: string[];
  if (!users.ok) mine = [`⚠️ Unknown: ${users.reason}.`];
  else if (users.value.length === 0) mine = ['(None captured.)'];
  else {
    mine = users.value.map((line, index) => {
      const marker = `${index + 1}. `;
      const stamp = messageStamp(line, now, timeZone);
      const text = cutMessage(line.text, options.full);
      const body = stamp == null ? text : `(${stamp}) ${text}`;
      const [head = '', ...rest] = body.split('\n');
      return [
        `${marker}${head}`,
        ...rest.map((entry) =>
          entry === '' ? '' : `${pad(marker.length)}${entry}`,
        ),
      ].join('\n');
    });
  }

  if (!style.color) {
    return spacedList([
      partOne,
      ...related,
      ...(modelLine == null ? [] : ['**Model:**', modelLine]),
      ...(handoff == null ? [] : ['**Handoff chain:**', ...handoff]),
      '**From Claude:**',
      claude,
      '**Your messages:**',
      ...mine,
    ]);
  }
  const indent = (text: string): string =>
    text
      .split('\n')
      .map((entry) =>
        entry === ''
          ? ''
          : wrapHanging(entry, {
              hang: BODY_COLUMN,
              indent: BODY_COLUMN,
              width: style.width,
            }),
      )
      .join('\n');
  return spacedList([
    partOne,
    ...related,
    ...(modelLine == null
      ? []
      : [
          sectionHeader('Model', {color: true, emoji: '🧠'}),
          indent(modelLine),
        ]),
    ...(handoff == null
      ? []
      : [
          sectionHeader('Handoff chain', {color: true, emoji: '🔗'}),
          ...handoff.map(indent),
        ]),
    sectionHeader('From Claude', {color: true, emoji: '💬'}),
    indent(claude),
    sectionHeader('Your messages', {color: true, emoji: '🗣️'}),
    ...mine.map(indent),
  ]);
}

/**
 * home-base-88y8m D4: what `thread show` shows as `## From Claude`: the newest
 * shown report's message with its time, why it could not be read, or null
 * (none stored: the session never used `--message`, or its last shown report
 * had none). home-base-88y8m.8 R4: with that report's printed block, or null
 * when there is none to compare.
 */
export function storedMessageOf(
  sessionId: string,
  env: EnvLike,
): {block: SnapshotBlock | null; message: ClaudeMessageInput} | null {
  const read = newestShownMessage(sessionId, env);
  switch (read.kind) {
    case 'none':
      return null;
    case 'unknown':
      return {
        block: null,
        message: {
          problem: `Claude's message from the last report you saw could not be read: ${read.reason}`,
        },
      };
    case 'found': {
      const ms = parseInstant(read.at);
      return {
        block: read.block,
        message: {at: ms == null ? null : new Date(ms), text: read.message},
      };
    }
  }
}

/** `thread show` with the knob on: print, return the exit code. */
export async function runSessionShow(
  options: SessionShowOptions,
): Promise<number> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? new Date();
  const style = options.style ?? outputStyle(process.stdout);
  const load = await loadForReport({
    asIfYielded: false,
    cwd,
    env,
    now,
    selector: options.selector,
    sessionId: options.sessionId,
  });
  if (load.kind !== 'loaded') {
    const lines = refusalLines('thread show', load);
    console.error(lines.join('\n'));
    return 1;
  }
  const stored = storedMessageOf(load.model.sessionId, env);
  const message = stored?.message ?? null;
  // D5: the same resolution `thread status --message` ran, over the stored
  // message, so the dashboard's detail view shows those questions too.
  const messageQuestions =
    message != null && 'text' in message
      ? resolveMessageQuestions({
          env,
          firstDirs: [
            ...new Set(load.model.sightings.map((entry) => entry.beadsDir)),
          ],
          open: openQuestions(load.model),
          text: message.text,
        })
      : null;
  await writeStdout(
    `${renderSessionShow(load, {
      changeCommits: changeCommitsOf(
        [
          ...openQuestions(load.model),
          ...(messageQuestions?.items ?? []).flatMap((item) =>
            'issue' in item ? [item.issue] : [],
          ),
        ],
        {
          env,
          ...(options.timeZone == null ? {} : {timeZone: options.timeZone}),
        },
      ),
      // home-base-zoaly D1: resolved once, for the Pane line and Its tab lines.
      focusRoot: options.focusRoot ?? resolveFocusRoot(cwd),
      full: options.full,
      handoff: handoffSectionLines(load, realHandoffSectionReaders({cwd, env})),
      message,
      messageBlock: stored?.block ?? null,
      messageQuestions,
      model: sessionModelOfLoad(load),
      now,
      related: relatedEpicsOf(load),
      style,
      timeZone: options.timeZone,
      triageLinks: await triageLinksOf(options, {
        cwd,
        env,
        messageQuestions,
        model: load.model,
      }),
    })}\n`,
  );
  return 0;
}

/** For tests and the inbox: the loaded report without printing. */
export async function loadSessionReport(input: {
  asIfYielded: boolean;
  cwd: string;
  env: EnvLike;
  /** How the session is read; default `loadSession` (home-base-5erbf tests). */
  loadSession?: typeof loadSession;
  now: Date;
  selector: string | null;
  sessionId: string | null;
}): Promise<ReportLoad> {
  return await loadForReport(input);
}
