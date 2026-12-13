/**
 * `thread continue-request` (home-base-qzftf.42.1; design sections 3 and 5 of
 * home-base-qzftf.42): after Justin submits answers in the Triage app, write
 * a request that the continue-on-answers mod, loaded in that session's tab,
 * turns into a turn of the session with an automated message saying what he
 * answered (continue-message.ts).
 *
 * It refuses, writing nothing, when the switch
 * componentConfig.thread.continueOnAnswers is not on in the USER config, when
 * the session's mod heartbeat is missing or older than HEARTBEAT_MAX_AGE_MS,
 * when the session's questions cannot be read (B5: unknown is never "nothing
 * blocking", critical rule 7), and when a named question is not a question of
 * the session closed as answered. Since home-base-5igc3.75 S3 the questions
 * are the WHOLE chain's (`unitReadOf`, through `blockingUnits`): every member
 * session's, a question left on an earlier one marked so in the message, and
 * a list that is not whole (W1 to W5) refuses. A still-open blocking question does NOT
 * refuse (Q581, default a): the message lists it and tells the session not to
 * go past it.
 *
 * The blocking rule, B1 to B4, is written once in blocking-units.ts
 * (`blockingOf`, moved there by home-base-5igc3.75 S1).
 *
 * The request is `<threads state dir>/continue-requests/<session id>.json`,
 * written atomically (a temp file in the same folder, then a rename), and
 * expires REQUEST_TTL_MS after it was written. The mod claims it by renaming
 * it; the app (dispatch 2) cancels it by renaming it to `.cancelled.json`;
 * whichever rename succeeds wins.
 */

import type {BeadLabelsRead, IndexedSessionBead} from './chain-members';
import type {EnvLike} from './paths';
import type {InboxRow} from './session-inbox';
import type {SessionIndexRead} from './session-index';
import type {TreeIssue} from './session-tree';

import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'fs';
import {join} from 'path';

import {answerFrom, isAnswered} from './answer-store';
import {ARCHIVED_LABEL, ARCHIVED_PREFIX, parseAsk} from './ask-format';
import {
  type Blocking,
  blockingOf,
  blockingUnits,
  type ChainQuestion,
  chainQuestionOfInput,
  type IndexRead,
  questionStateOf,
  type UnitSessionInput,
} from './blocking-units';
import {buildContinueMessage, type ListedQuestion} from './continue-message';
import {probeErrorMessage, threadsStateDir} from './paths';
import {parseShortId, questionIdOf, shortIdText} from './question-ids';

export const CONTINUE_REQUEST_VERSION = 1;

/** How long a request may wait for the mod before it is stale (2 minutes). */
export const REQUEST_TTL_MS = 2 * 60_000;

/** A heartbeat older than this means the mod is not running in that tab (3 minutes). */
export const HEARTBEAT_MAX_AGE_MS = 3 * 60_000;

/** The refusal when the heartbeat is missing or old. */
export const NO_MOD_REASON =
  "the session's tab has not loaded the Continue mod; start it again";

/** A session id is a file name here: letters, digits, `-` and `_` only. */
const SESSION_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function continueRequestsDir(env: EnvLike): string {
  return join(threadsStateDir(env), 'continue-requests');
}

export function continueRequestPath(env: EnvLike, sessionId: string): string {
  return join(continueRequestsDir(env), `${sessionId}.json`);
}

export function continueHeartbeatPath(env: EnvLike, sessionId: string): string {
  return join(continueRequestsDir(env), 'mod', `${sessionId}.json`);
}

// ---------------------------------------------------------------------------
// Reading the session's questions
// ---------------------------------------------------------------------------

/** A question of the unit, and whether it sits on an earlier session of the chain (J3 a). */
export type UnitChainQuestion = ChainQuestion & {
  leftOnEarlierSession?: boolean;
};

/**
 * home-base-5igc3.87: which read gave the questions, so a slow run can be
 * explained: `chain` loaded only the named session's chain, `whole` read the
 * whole inbox, and `wholeBecause` says why.
 */
export interface QuestionsReadWith {
  read: 'chain' | 'whole';
  /** Sessions the inbox read loaded; null when it failed. */
  sessionsLoaded: null | number;
  /** Why the whole inbox was read; null for the chain read. */
  wholeBecause: null | string;
}

/** The unit's questions, every member's, or why they cannot be known (B5, W1 to W5). */
export type ChainRead = (
  | {kind: 'read'; questions: UnitChainQuestion[]}
  | {kind: 'unreadable'; reason: string}
) & {
  /** Which read gave them; absent from a read built by hand (the seam). */
  readWith?: QuestionsReadWith;
};

/**
 * home-base-5igc3.75 S3: the questions of the WHOLE unit the named session
 * heads, through `blockingUnits` (design section 3), not only the head's.
 * Every member's questions, each bead once (the head's copy first); a
 * listed-state question another unit placed is left to that unit. When the
 * unit's list is not whole (any of W1 to W5 failed), unreadable with every
 * failing check's reasons: the session is never told a list that may be
 * short. A session that heads no unit (handed off, Done, Archived, not in the
 * load) is unreadable too.
 */
export function unitReadOf(input: {
  index: IndexRead;
  sessionId: string;
  sessions: readonly UnitSessionInput[];
}): ChainRead {
  const wanted = input.sessionId.toLowerCase();
  const units = blockingUnits({
    chainKeyOf: () => null,
    index: input.index,
    sessions: input.sessions,
  });
  const unit = units.units.find(
    (candidate) => candidate.head.sessionId.toLowerCase() === wanted,
  );
  if (unit == null) {
    const known = input.sessions.some(
      (session) => session.sessionId.toLowerCase() === wanted,
    );
    return {
      kind: 'unreadable',
      reason: known
        ? `session ${input.sessionId} is not the newest session of an unfinished piece of work in this load (it handed off, or is marked Done or Archived), so which questions block its work is not known`
        : `session ${input.sessionId} is not in the sessions index, so its questions are not known`,
    };
  }
  if (!unit.whole) {
    const failing = unit.checks
      .filter((check) => !check.ok)
      .map((check) => `${check.id}: ${check.reasons.join('; ')}`);
    return {
      kind: 'unreadable',
      reason: `the list of questions blocking this work may be incomplete, so the session is not told: ${failing.join('; ')}`,
    };
  }
  const leftOf = new Map(
    unit.questions.map((question) => [
      question.beadId,
      question.leftOnEarlierSession,
    ]),
  );
  const byId = new Map(
    input.sessions.map((session) => [session.sessionId, session]),
  );
  const seen = new Set<string>();
  const questions: UnitChainQuestion[] = [];
  for (const memberId of unit.memberSessionIds) {
    const member = byId.get(memberId);
    for (const question of member?.model?.questions ?? []) {
      if (seen.has(question.id)) continue;
      const state = questionStateOf(question);
      const listedState = state === 'open' || state === 'archivedUnanswered';
      // A listed-state question placed in another unit is that unit's.
      if (listedState && !leftOf.has(question.id)) continue;
      seen.add(question.id);
      questions.push({
        ...chainQuestionOfInput(question),
        leftOnEarlierSession: listedState
          ? leftOf.get(question.id) === true
          : memberId !== unit.head.sessionId,
      });
    }
  }
  return {kind: 'read', questions};
}

/** One inbox row as `blockingUnits` reads it (the triage CLI's `unitSessionOf`, from the SDK's own row). */
export function unitSessionOfRow(row: InboxRow): UnitSessionInput {
  const model = row.loaded?.model ?? null;
  const bead = model?.beads.session ?? null;
  const incomplete = row.card.questionsIncomplete;
  return {
    beadId: row.sessionBeadId,
    createdAt: bead?.createdAt ?? null,
    labels: bead?.labels ?? [],
    lastActivityAt: row.lastActivityAt,
    model:
      model == null
        ? null
        : {
            beadsProblems: model.beads.problems,
            exportBehind: model.exportBehind != null,
            questions: model.beads.questions.map((question) => ({
              closeReason: question.closeReason,
              description: question.description,
              id: question.id,
              labels: question.labels,
              priority: question.priority,
              status: question.status,
              title: question.title,
            })),
            sessionBeadFound: bead != null,
            sessionMissing: model.beads.sessionMissing,
          },
    pickup:
      incomplete === undefined
        ? {
            kind: 'unknown',
            reason:
              'the inbox card does not carry questionsIncomplete, so whether its handoff pickup is done is not known',
          }
        : {kind: 'read', words: incomplete},
    section: row.section,
    sessionId: row.sessionId,
    tracked: row.tracked,
    unreadable: row.unreadable,
  };
}

/** One question bead as a ChainQuestion. */
export function chainQuestionOf(issue: TreeIssue): ChainQuestion {
  const idRead = questionIdOf(issue.labels);
  const parsed = parseAsk(issue.description);
  const answered = isAnswered({
    closeReason: issue.closeReason,
    closedAt: issue.closedAt,
    id: issue.id,
    issueType: issue.issueType,
    labels: issue.labels,
    status: issue.status,
  });
  const archived =
    issue.labels.includes(ARCHIVED_LABEL) ||
    (issue.closeReason ?? '').startsWith(ARCHIVED_PREFIX);
  const state: ChainQuestion['state'] =
    issue.status !== 'closed'
      ? 'open'
      : answered
        ? 'answered'
        : archived
          ? 'archivedUnanswered'
          : 'closedOther';
  return {
    answer: answered ? answerFrom(issue.closeReason) : null,
    beadId: issue.id,
    defaultKind: parsed.ok ? parsed.ask.default.kind : null,
    form: parsed.ok ? parsed.ask.form : null,
    id: idRead.kind === 'one' ? shortIdText(idRead.number) : issue.id,
    labels: issue.labels,
    priority: issue.priority,
    state,
    title: issue.title,
  };
}

/**
 * The seams of `readSessionQuestions` (home-base-5igc3.87), so tests read no
 * real state: the sessions index, a session bead's labels from its exports,
 * and the inbox read as `unitReadOf` takes it. Each absent one is the real
 * reader.
 */
export interface SessionQuestionsReaders {
  readIndex?: (env: EnvLike) => SessionIndexRead;
  readLabels?: (bead: IndexedSessionBead) => BeadLabelsRead;
  readSessions?: typeof readUnitSessions;
}

/** The inbox read as `unitReadOf` takes it: the index facts (W1) and every loaded session. */
export type UnitSessionsRead =
  | {index: IndexRead; kind: 'read'; sessions: UnitSessionInput[]}
  | {kind: 'failed'; reason: string};

/**
 * The real inbox read for `readSessionQuestions`: no pane lookup, so no cmux
 * call; a window of 3650 days, so no member is hidden by age. `sessionIds`
 * null reads every session; a set reads only those (home-base-kwand.22). The
 * index is read before that filter, so W1's facts are the same either way.
 */
export async function readUnitSessions(input: {
  cwd: string;
  env: EnvLike;
  now: Date;
  sessionIds: null | ReadonlySet<string>;
}): Promise<UnitSessionsRead> {
  const {readInbox} = await import('./session-inbox');
  const read = await readInbox({
    beforeRestart: null,
    chainNamer: null,
    cwd: input.cwd,
    days: 3650,
    env: input.env,
    now: input.now,
    repo: null,
    sessionIds: input.sessionIds,
  });
  if (read.kind === 'failed') return read;
  return {
    index: {
      corruptLines: read.read.corrupt.length,
      kind: 'read',
      missing: read.read.missing,
    },
    kind: 'read',
    sessions: read.read.rows.map(unitSessionOfRow),
  };
}

/**
 * The real read: the inbox, once (no pane lookup, so no cmux call; a window
 * of 3650 days, so no member is hidden by age), then `unitReadOf` for the
 * unit the session heads (home-base-5igc3.75 S3). Every member of its chain
 * is read, not only the session, because a question left on an earlier
 * member blocks the work too (G1, G10 of the design). Every way the list may
 * be incomplete refuses (B5; W1 to W5).
 *
 * home-base-5igc3.87: the inbox read loads only the session's chain (the
 * component of the link graph by the fold's either-half rule,
 * chain-members.ts), not every session: the whole read took 9 to 18 s
 * (`thread inbox --days 3650`, 2026-12-11), and Submit and Continue runs this
 * after every Submit. Every way that component may be short (the index
 * unreadable, no session bead for the session, any indexed session bead
 * unreadable from its export) reads the whole inbox instead, and
 * `readWith` says which read ran and why.
 */
export async function readSessionQuestions(input: {
  cwd: string;
  env: EnvLike;
  now: Date;
  readers?: SessionQuestionsReaders;
  sessionId: string;
}): Promise<ChainRead> {
  const readers = input.readers ?? {};
  const {chainSessionsPlan, readBeadLabels} = await import('./chain-members');
  const readIndex =
    readers.readIndex ?? (await import('./session-index')).readSessionIndex;
  const {readExportIndex} = await import('./session-tree');
  const readLabels =
    readers.readLabels ??
    ((bead: IndexedSessionBead) =>
      readBeadLabels({
        beadId: bead.beadId,
        beadsDirs: bead.beadsDirs,
        readIndex: readExportIndex,
      }));
  const plan = chainSessionsPlan({
    index: readIndex(input.env),
    readLabels,
    sessionId: input.sessionId,
  });
  const read = await (readers.readSessions ?? readUnitSessions)({
    cwd: input.cwd,
    env: input.env,
    now: input.now,
    sessionIds: plan.kind === 'chain' ? new Set(plan.sessionIds) : null,
  });
  const readWith: QuestionsReadWith = {
    read: plan.kind,
    sessionsLoaded: read.kind === 'read' ? read.sessions.length : null,
    wholeBecause: plan.kind === 'whole' ? plan.because : null,
  };
  if (read.kind === 'failed') {
    return {
      kind: 'unreadable',
      readWith,
      reason: `the inbox could not be read: ${read.reason}`,
    };
  }
  return {
    ...unitReadOf({
      index: read.index,
      sessionId: input.sessionId,
      sessions: read.sessions,
    }),
    readWith,
  };
}

// ---------------------------------------------------------------------------
// The heartbeat
// ---------------------------------------------------------------------------

export type HeartbeatRead =
  | {at: string; kind: 'fresh'}
  | {kind: 'refused'; reason: string};

/** Whether the mod's heartbeat for this session is fresh, from the file's text. */
export function judgeHeartbeat(input: {
  now: Date;
  path: string;
  sessionId: string;
  text: null | string;
}): HeartbeatRead {
  if (input.text == null) {
    return {
      kind: 'refused',
      reason: `${NO_MOD_REASON} (no heartbeat at ${input.path})`,
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(input.text);
  } catch (error) {
    return {
      kind: 'refused',
      reason: `the heartbeat ${input.path} is not JSON (${probeErrorMessage(error)}), so whether the Continue mod runs in that tab is not known`,
    };
  }
  const record =
    value != null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const at = typeof record?.at === 'string' ? record.at : null;
  const ms = at == null ? Number.NaN : Date.parse(at);
  if (
    record?.version !== CONTINUE_REQUEST_VERSION ||
    record.sessionId !== input.sessionId ||
    at == null ||
    Number.isNaN(ms)
  ) {
    return {
      kind: 'refused',
      reason: `the heartbeat ${input.path} is not one the Continue mod writes for this session, so whether the mod runs in that tab is not known`,
    };
  }
  const age = input.now.getTime() - ms;
  if (age > HEARTBEAT_MAX_AGE_MS) {
    return {
      kind: 'refused',
      reason: `${NO_MOD_REASON} (its last heartbeat was at ${at}, more than ${HEARTBEAT_MAX_AGE_MS / 60_000} minutes ago)`,
    };
  }
  if (age < -60_000) {
    return {
      kind: 'refused',
      reason: `the heartbeat ${input.path} is dated in the future (${at}), so whether the Continue mod runs in that tab is not known`,
    };
  }
  return {at, kind: 'fresh'};
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

/** The request file the mod reads. */
export interface ContinueRequestFile {
  by: 'triage-app';
  expiresAt: string;
  questionIds: string[];
  requestedAt: string;
  sessionId: string;
  text: string;
  version: typeof CONTINUE_REQUEST_VERSION;
}

export interface ContinueRequestResult {
  /** Each still-blocking question with its rule, for the caller to show. */
  blocking: (ListedQuestion & Blocking)[];
  outcome: 'dryRun' | 'failed' | 'refused' | 'written';
  path: null | string;
  /**
   * home-base-5igc3.87: which read gave the questions and why; null when no
   * read ran (refused before it) or the reader did not say.
   */
  questionsRead: null | QuestionsReadWith;
  reason: null | string;
  /** The file's content (dryRun and written), else null. */
  request: ContinueRequestFile | null;
  text: null | string;
  version: typeof CONTINUE_REQUEST_VERSION;
}

export interface ContinueRequestOptions {
  answered: readonly string[];
  cwd: string;
  dryRun: boolean;
  env: EnvLike;
  now: Date;
  /** The seam: absent is readSessionQuestions. */
  readQuestions?: typeof readSessionQuestions;
  sessionId: null | string;
}

function refused(
  reason: string,
  path: null | string = null,
  questionsRead: null | QuestionsReadWith = null,
): ContinueRequestResult {
  return {
    blocking: [],
    outcome: 'refused',
    path,
    questionsRead,
    reason,
    request: null,
    text: null,
    version: CONTINUE_REQUEST_VERSION,
  };
}

function readTextOrNull(path: string): {text: null | string} | {error: string} {
  try {
    return {text: readFileSync(path, 'utf8')};
  } catch (error) {
    if (
      error != null &&
      typeof error === 'object' &&
      'code' in error &&
      (error as {code: unknown}).code === 'ENOENT'
    ) {
      return {text: null};
    }
    return {error: probeErrorMessage(error)};
  }
}

/** The named question among the session's, or why it is not one. */
function findNamed(
  name: string,
  questions: readonly ChainQuestion[],
): {question: ChainQuestion} | {reason: string} {
  const short = parseShortId(name);
  if (short?.kind === 'listPosition') {
    return {
      reason: `${short.text} could be a place in a list, not a question id; name the question by its id (above Q99) or bead id`,
    };
  }
  const matches =
    short?.kind === 'id'
      ? questions.filter((question) => {
          const read = questionIdOf(question.labels);
          return read.kind === 'one' && read.number === short.number;
        })
      : questions.filter((question) => question.beadId === name.trim());
  const [only] = matches;
  if (only == null) {
    return {reason: `${name} is not a question of this session`};
  }
  if (matches.length > 1) {
    return {
      reason: `${name} names ${matches.length} questions of this session (${matches.map((question) => question.beadId).join(', ')})`,
    };
  }
  return {question: only};
}

function listed(question: UnitChainQuestion): ListedQuestion {
  return {
    id: question.id,
    ...(question.leftOnEarlierSession === true
      ? {leftOnEarlierSession: true}
      : {}),
    priority: question.priority,
    title: question.title,
  };
}

/** Decide, and write unless refused or a dry run. Never throws for a refusal. */
export async function continueRequest(
  options: ContinueRequestOptions,
): Promise<ContinueRequestResult> {
  const {env, now} = options;
  const sessionId = options.sessionId?.trim() ?? '';
  if (sessionId === '') {
    return refused('no session was named: pass --session <session id>');
  }
  if (!SESSION_ID_SHAPE.test(sessionId)) {
    return refused(
      `${JSON.stringify(sessionId)} is not a session id (letters, digits, - and _ only)`,
    );
  }
  if (options.answered.length === 0) {
    return refused(
      'no answered question was named: pass --answered <Q id or bead id>',
    );
  }
  const path = continueRequestPath(env, sessionId);

  // The switch, from the user config only; anything else is off (fail closed).
  const {resolveThreadConfig} = await import('./config');
  const config = resolveThreadConfig({cwd: options.cwd, env});
  if (!config.continueOnAnswers.enabled) {
    const problems =
      config.problems.length > 0
        ? ` Config problems: ${config.problems.join(' ')}`
        : '';
    return refused(
      `componentConfig.thread.continueOnAnswers is off (decided by the ${config.continueOnAnswers.enabledSource} config; only true in the user config turns it on).${problems}`,
      path,
    );
  }

  // The mod's heartbeat: without it nothing would read the request.
  const heartbeatPath = continueHeartbeatPath(env, sessionId);
  const heartbeatText = readTextOrNull(heartbeatPath);
  if ('error' in heartbeatText) {
    return refused(
      `the heartbeat ${heartbeatPath} could not be read (${heartbeatText.error}), so whether the Continue mod runs in that tab is not known`,
      path,
    );
  }
  const heartbeat = judgeHeartbeat({
    now,
    path: heartbeatPath,
    sessionId,
    text: heartbeatText.text,
  });
  if (heartbeat.kind === 'refused') return refused(heartbeat.reason, path);

  // The session's questions, read once (B5 when they cannot be known).
  const read = await (options.readQuestions ?? readSessionQuestions)({
    cwd: options.cwd,
    env,
    now,
    sessionId,
  });
  const questionsRead = read.readWith ?? null;
  if (read.kind === 'unreadable') {
    return refused(read.reason, path, questionsRead);
  }

  const answered: ChainQuestion[] = [];
  for (const name of options.answered) {
    const found = findNamed(name, read.questions);
    if ('reason' in found) return refused(found.reason, path, questionsRead);
    const {question} = found;
    if (question.state !== 'answered' || question.answer == null) {
      return refused(
        `${question.id} (${question.beadId}) is not closed as answered, so it is not his answer to send`,
        path,
        questionsRead,
      );
    }
    if (!answered.some((entry) => entry.beadId === question.beadId)) {
      answered.push(question);
    }
  }

  const blocking: (ListedQuestion & Blocking)[] = [];
  const otherOpen: ListedQuestion[] = [];
  for (const question of read.questions) {
    const verdict = blockingOf(question);
    if (verdict != null) {
      blocking.push({...listed(question), ...verdict});
    } else if (question.state === 'open') {
      otherOpen.push(listed(question));
    }
  }

  const text = buildContinueMessage({
    answered: answered.map((question) => ({
      answer: question.answer ?? '',
      id: question.id,
      title: question.title,
    })),
    otherOpen,
    stillBlocking: blocking.map(
      ({id, leftOnEarlierSession, priority, title}) => ({
        id,
        ...(leftOnEarlierSession === true ? {leftOnEarlierSession} : {}),
        priority,
        title,
      }),
    ),
  });
  const request: ContinueRequestFile = {
    by: 'triage-app',
    expiresAt: new Date(now.getTime() + REQUEST_TTL_MS).toISOString(),
    questionIds: answered.map((question) => question.id),
    requestedAt: now.toISOString(),
    sessionId,
    text,
    version: CONTINUE_REQUEST_VERSION,
  };
  const result: ContinueRequestResult = {
    blocking,
    outcome: options.dryRun ? 'dryRun' : 'written',
    path,
    questionsRead,
    reason: null,
    request,
    text,
    version: CONTINUE_REQUEST_VERSION,
  };
  if (options.dryRun) return result;

  // Atomic: a temp file in the same folder, then a rename over the name.
  const temp = `${path}.${process.pid}.${now.getTime()}.tmp`;
  try {
    mkdirSync(continueRequestsDir(env), {recursive: true});
    writeFileSync(temp, `${JSON.stringify(request, null, 2)}\n`, {
      flag: 'wx',
    });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, {force: true});
    return {
      ...result,
      outcome: 'failed',
      reason: `the request could not be written to ${path}: ${probeErrorMessage(error)}`,
      request: null,
    };
  }
  return result;
}

/** Exit codes: 0 written or dry run · 1 failed to write · 2 refused. */
export function continueRequestExitCode(result: ContinueRequestResult): number {
  if (result.outcome === 'refused') return 2;
  if (result.outcome === 'failed') return 1;
  return 0;
}

/** The CLI half: prints the result, returns the exit code. */
export async function runContinueRequest(
  options: ContinueRequestOptions & {json: boolean},
): Promise<number> {
  const result = await continueRequest(options);
  const {writeStdout} = await import('../write-stdout');
  if (options.json) {
    await writeStdout(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const lines = [
      `outcome: ${result.outcome}`,
      ...(result.reason == null ? [] : [`reason:  ${result.reason}`]),
      ...(result.path == null ? [] : [`path:    ${result.path}`]),
      ...(result.text == null ? [] : ['', result.text]),
    ];
    await writeStdout(`${lines.join('\n')}\n`);
  }
  return continueRequestExitCode(result);
}
