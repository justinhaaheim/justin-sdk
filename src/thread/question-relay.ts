/**
 * `thread answer --ask <Q n | bead id> --relay "<answer>"` (home-base-l2ejg.6;
 * D8 in home-base-l2ejg.3): answer a question of ANY session, in ANY repo, at
 * its source. The mayor links to other projects' questions instead of copying
 * them into home-base, so an answer has to reach the one copy that exists.
 *
 * WHERE THE QUESTION IS
 * - `Q<n>`, or the older `BD<n>` (home-base-88y8m D6): every export the
 *   sessions index knows is read for the label `qid:<n>` (locateQuestionId,
 *   which the D2 refusal uses too). Only D2's form counts: an old per-chain id
 *   names different questions in different chains, so it is never relayed.
 *   Exactly one question must hold it, and every export must have been read:
 *   an export that could not be read may hold a second. A `Q<n>` at or below
 *   99 could be a list position: refused with a question back (D6).
 * - A bead id, and the one bead a `Q<n>` named: its SOURCE database is looked
 *   for in three steps, and the first step that holds it decides.
 *     1. `session`: the database of the session it was filed under (a question
 *        is a dot-child of its session bead; the index records that bead's
 *        `.beads/`). Measured 2026-11-14: each of the 244 recorded sessions
 *        resolves to exactly one database.
 *     2. `repo`: the PRIMARY checkout's database of every repo whose session
 *        beads share its prefix (`home-base-` for `home-base-l2ejg.6`).
 *     3. `worktree`: that repo's worktree databases. Measured 2026-11-14: the
 *        `home-base` prefix resolves to 7 databases, the primary and 6 worktree
 *        copies, which is why the primary is asked first.
 *   A step that finds the bead in two databases, or cannot read one of its
 *   databases, refuses: the bead could be in either, and a guess could put the
 *   answer where no session reads it.
 *
 * BEFORE THE WRITE the question is read again at its source, last thing, and
 * refused when it is closed (answered elsewhere since, or by Claude), gone, not
 * a question, or no longer holds the id that was typed. The dashboard's `i`
 * does the same (src/threads-dash/answer.ts recordAnswer).
 *
 * THE WRITE is `brClose` on that database, which runs through callBr: br runs
 * with its working directory at that checkout, so mise picks the br THAT repo
 * pins, and a database on a schema newer than that br writes is refused. A
 * close that fails is `failed` ("NOT recorded") only when br exited on its own
 * or never ran; a br stopped first (deadline, signal, output limit) may have
 * written, so that relay is `unknown` (home-base-1cyif C2).
 *
 * A DRY RUN (`dryRun`, home-base-qx61b.1) runs every step above, the fresh
 * read last, with every refusal unchanged, and then returns `wouldRelay` in
 * place of calling `brClose`: no br write of any kind. It stops short of
 * brClose's own checks (the export-ahead import, br's own refusals), because
 * the first of those can write; a real relay can still fail there.
 *
 * Every refusal writes nothing and says why (critical rule 7: a read that
 * failed is never "not there"), and carries what was established before it
 * (`known`, for `--json`). Nothing here throws on a br failure.
 */

import type {BrIssue} from '../beads/br';
import type {EnvLike} from './paths';

import {statSync} from 'fs';
import {dirname} from 'path';

import {
  brClose,
  brFailureMayHaveWritten,
  brShow,
  describeBrFailed,
  resolveRecordedBeadsDb,
} from '../beads/br';
import {
  answerAfterDefaultFor,
  closedByDefaultUsed,
  writeAnswerAfterDefault,
} from './answer-after-default';
import {QUESTION_BEAD_TYPE} from './ask-format';
import {crossStoreWrite, crossStoreWriter} from './cross-store';
import {
  EXPORT_MAY_TRAIL,
  locatedWords,
  locateQuestionId,
  repoOfBeadsDir,
} from './question-id-locate';
import {
  listPositionRefusal,
  parseShortId,
  questionIdOf,
  type ShortIdRead,
  shortIdText,
} from './question-ids';
import {readSessionIndex} from './session-index';

/** Which step of the lookup found the source (see the header). */
export type RelayStep = 'repo' | 'session' | 'worktree';

/** A database that may hold the bead, and the repo it belongs to. */
interface Candidate {
  db: string;
  repo: string;
}

/** The write a relay makes, or on a dry run would make. */
interface RelayWrite {
  /** The source database written (or, on a dry run, that would be). */
  db: string;
  id: string;
  /** The close reason written (or that would be), exactly. */
  reason: string;
  repo: string;
  /** The bead it was filed under, or null for a bead not under one. */
  session: {id: string; title: null | string} | null;
  /** Its `Q<n>`, or null when it has no D2 id. */
  shortId: null | string;
  /** The session ids its `sid:` labels name. */
  sids: string[];
  step: RelayStep;
  title: string;
}

/**
 * What a relay that stopped had established before it stopped (for
 * `thread answer --relay --json`); null is "not established", never "none".
 */
export interface RelayKnown {
  /** The source database, once the lookup settled on one. */
  db: null | string;
  /** The question bead, once a lookup found it. */
  id: null | string;
  repo: null | string;
  /** The bead it is filed under, once the source was found. */
  session: null | string;
  /** Its `Q<n>`, from the fresh read's labels. */
  shortId: null | string;
  /** Its title, from the fresh read. */
  title: null | string;
}

export type RelayOutcome =
  | (RelayWrite & {kind: 'relayed'})
  /** A dry run: everything checked, nothing written (home-base-qx61b.1). */
  | (RelayWrite & {kind: 'wouldRelay'})
  /** The close failed and br wrote nothing: it exited on its own, or never ran. */
  | {kind: 'failed'; known: RelayKnown; reason: string}
  | {kind: 'refused'; known: RelayKnown; reason: string}
  /**
   * The close was stopped before br exited on its own (home-base-1cyif C2):
   * killed at its deadline, killed by a signal, or stopped at the output
   * limit. br may already have written, so it may or may not be recorded;
   * never reported as not recorded.
   */
  | {kind: 'unknown'; known: RelayKnown; reason: string};

/** The last words of an `unknown` relay (home-base-1cyif C2). */
export const RELAY_UNKNOWN_ADVICE =
  'Read the question at its source before answering it again.';

const SID_PREFIX = 'sid:';

/** `home-base` for `home-base-l2ejg.6`; null when the id has no prefix. */
export function beadIdPrefix(id: string): null | string {
  const at = id.lastIndexOf('-');
  return at <= 0 ? null : id.slice(0, at);
}

/** The bead `id` is a dot-child of, or null: `t-abc` for `t-abc.3`. */
function parentOf(id: string): null | string {
  const at = id.lastIndexOf('.');
  return at <= 0 ? null : id.slice(0, at);
}

/** Is `checkout` a primary checkout (its `.git` is a directory)? */
function primaryCheckout(checkout: string): boolean | {reason: string} {
  try {
    return statSync(`${checkout}/.git`).isDirectory();
  } catch (error) {
    const code =
      error != null && typeof error === 'object' && 'code' in error
        ? String((error as {code: unknown}).code)
        : null;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    return {
      reason: `whether ${checkout} is a primary checkout could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** The databases of each step, and the dirs that could not be resolved. */
interface Steps {
  repo: {candidates: Candidate[]; unresolved: string[]};
  session: {candidates: Candidate[]; unresolved: string[]};
  worktree: {candidates: Candidate[]; unresolved: string[]};
}

type StepsRead =
  | {kind: 'read'; steps: Steps}
  | {kind: 'refused'; reason: string};

function addCandidate(list: Candidate[], candidate: Candidate): void {
  if (!list.some((known) => known.db === candidate.db)) list.push(candidate);
}

/** Every database the sessions index can name for `id`, by step. */
function stepsFor(id: string, env: EnvLike): StepsRead {
  const index = readSessionIndex(env);
  if (index.kind === 'failed') {
    return {
      kind: 'refused',
      reason: `the sessions index ${index.path} could not be read, so where ${id} lives is unknown: ${index.error}`,
    };
  }
  const steps: Steps = {
    repo: {candidates: [], unresolved: []},
    session: {candidates: [], unresolved: []},
    worktree: {candidates: [], unresolved: []},
  };
  if (index.kind === 'missing') return {kind: 'read', steps};
  const prefix = beadIdPrefix(id);
  for (const session of index.sessions) {
    for (const sighting of session.sightings) {
      const ownSession =
        id === sighting.beadId || id.startsWith(`${sighting.beadId}.`);
      const samePrefix =
        prefix != null && beadIdPrefix(sighting.beadId) === prefix;
      if (!ownSession && !samePrefix) continue;
      const resolved = resolveRecordedBeadsDb(sighting.beadsDir);
      // A recorded dir with no database now (a gone worktree): it holds
      // nothing, the measured absence holders.ts and the counter skip too.
      if (resolved.kind === 'none') continue;
      const step: keyof Steps = ownSession ? 'session' : 'repo';
      if (resolved.kind === 'failed') {
        steps[step].unresolved.push(`${sighting.beadsDir}: ${resolved.reason}`);
        continue;
      }
      const candidate: Candidate = {
        db: resolved.db,
        repo: repoOfBeadsDir(resolved.beadsDir, sighting.repo),
      };
      if (ownSession) {
        addCandidate(steps.session.candidates, candidate);
        continue;
      }
      const primary = primaryCheckout(dirname(dirname(resolved.db)));
      if (primary === true) addCandidate(steps.repo.candidates, candidate);
      else if (primary === false) {
        addCandidate(steps.worktree.candidates, candidate);
      } else steps.repo.unresolved.push(primary.reason);
    }
  }
  // A database already asked in an earlier step is not asked again.
  const asked = new Set(steps.session.candidates.map((c) => c.db));
  steps.repo.candidates = steps.repo.candidates.filter((c) => !asked.has(c.db));
  for (const c of steps.repo.candidates) asked.add(c.db);
  steps.worktree.candidates = steps.worktree.candidates.filter(
    (c) => !asked.has(c.db),
  );
  return {kind: 'read', steps};
}

/** Each step's databases, in words. */
const WHERE: Record<RelayStep, string> = {
  repo: 'the primary checkouts of the repos that use its prefix',
  session: 'the database of the session it was filed under',
  worktree: 'the worktrees of the repos that use its prefix',
};

type StepLookup =
  | {candidate: Candidate; issue: BrIssue; kind: 'one'}
  | {kind: 'none'; searched: string[]}
  | {kind: 'refused'; reason: string};

/** Ask every database of one step for `id`. */
function lookInStep(
  id: string,
  step: RelayStep,
  databases: Steps[RelayStep],
  env: EnvLike,
): StepLookup {
  const hits: {candidate: Candidate; issue: BrIssue}[] = [];
  const failures = [...databases.unresolved];
  for (const candidate of databases.candidates) {
    const shown = brShow({db: candidate.db, env}, id);
    if (shown.kind === 'ok') hits.push({candidate, issue: shown.issue});
    else if (shown.kind === 'failed') {
      failures.push(`${candidate.db}: ${describeBrFailed(shown)}`);
    }
  }
  const where = WHERE[step];
  if (failures.length > 0) {
    return {
      kind: 'refused',
      reason: `${id} was looked for in ${where}, and ${failures.length === 1 ? 'one database' : `${failures.length} databases`} could not be read, so it may be there${hits.length > 0 ? ` as well as in ${hits.map((hit) => hit.candidate.db).join(', ')}` : ''}: ${failures.join('; ')}`,
    };
  }
  const [only] = hits;
  if (only != null && hits.length === 1) {
    return {candidate: only.candidate, issue: only.issue, kind: 'one'};
  }
  if (hits.length > 1) {
    return {
      kind: 'refused',
      reason: `${id} is in ${hits.length} databases of ${where}, so which one is its source cannot be told: ${hits.map((hit) => `${hit.candidate.db} (${hit.candidate.repo}, ${hit.issue.status})`).join('; ')}`,
    };
  }
  return {
    kind: 'none',
    searched: databases.candidates.map((candidate) => candidate.db),
  };
}

type SourceLookup =
  | {candidate: Candidate; issue: BrIssue; kind: 'found'; step: RelayStep}
  | {kind: 'refused'; reason: string};

/** The one database that is `id`'s source, by the steps of the header. */
export function locateRelaySource(id: string, env: EnvLike): SourceLookup {
  const read = stepsFor(id, env);
  if (read.kind === 'refused') return read;
  const searched: string[] = [];
  for (const step of ['session', 'repo', 'worktree'] as const) {
    const looked = lookInStep(id, step, read.steps[step], env);
    if (looked.kind === 'refused') return looked;
    if (looked.kind === 'one') {
      return {
        candidate: looked.candidate,
        issue: looked.issue,
        kind: 'found',
        step,
      };
    }
    searched.push(...looked.searched);
  }
  const prefix = beadIdPrefix(id);
  return {
    kind: 'refused',
    reason:
      searched.length === 0
        ? `no known repo holds ${id}: no session the index records was filed under it${prefix == null ? '' : `, and no repo with a recorded session uses the prefix ${prefix}-`}`
        : `${id} is not in any database that could hold it (${searched.join(', ')})`,
  };
}

/** A typed id that names a number to look up (D6: not a list position). */
type TypedShortId = Extract<ShortIdRead, {kind: 'id'}>;

/** The one bead `Q<n>` (or `BD<n>`) names, in every known export, or why not. */
function beadOfShortId(
  short: TypedShortId,
  env: EnvLike,
): {id: string; kind: 'one'} | {kind: 'refused'; reason: string} {
  // As he typed it (D6): `BD7` must not come back as `Q7`.
  const {number, text} = short;
  let located: ReturnType<typeof locateQuestionId>;
  try {
    located = locateQuestionId({env, number});
  } catch (error) {
    return {
      kind: 'refused',
      reason: `where ${text} lives could not be looked up: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (located.problems.length > 0) {
    return {
      kind: 'refused',
      reason: `${text} could not be looked up in every repo, so a second question may hold it: ${located.problems.join('; ')}. Answer it by its bead id`,
    };
  }
  const machine = located.found.filter((entry) => entry.form === 'machine');
  const old = located.found.filter((entry) => entry.form === 'chain');
  const [only] = machine;
  if (only != null && machine.length === 1) return {id: only.id, kind: 'one'};
  if (machine.length > 1) {
    return {
      kind: 'refused',
      reason: `${text} is held by ${machine.length} questions: ${machine.map(locatedWords).join('; ')}. Which one did you mean? Answer it by its bead id`,
    };
  }
  const oldWords =
    old.length === 0
      ? ''
      : ` ${old.length === 1 ? 'One question holds' : `${old.length} questions hold`} it as an old per-chain id, which names different questions in different chains and is never relayed: ${old.map(locatedWords).join('; ')}.`;
  return {
    kind: 'refused',
    reason: `no question in any known repo's export holds ${text}.${oldWords} ${EXPORT_MAY_TRAIL} Which question did you mean? Answer it by its bead id`,
  };
}

/** Why the fresh read must not be answered, or null when it may be. */
function freshRefusal(
  issue: BrIssue,
  short: null | TypedShortId,
  db: string,
  afterDefault: boolean,
): null | string {
  if (issue.issueType !== QUESTION_BEAD_TYPE) {
    return `${issue.id} is a ${issue.issueType}, not a question`;
  }
  // home-base-qzftf.34 DU5: closed as default used, it still takes an answer.
  if (issue.status === 'closed' && !afterDefault) {
    return `${issue.id} is already closed at its source (${issue.closeReason ?? 'no reason recorded'})`;
  }
  if (issue.status === 'tombstone') {
    return `${issue.id} is deleted at its source (tombstone)`;
  }
  if (short != null) {
    const read = questionIdOf(issue.labels);
    if (read.kind !== 'one' || read.number !== short.number) {
      return `${issue.id} no longer holds ${short.text} in ${db} (${read.kind === 'one' ? `it holds ${shortIdText(read.number)}` : read.kind === 'bad' ? read.reason : 'it has no id'}), though its export did`;
    }
  }
  return null;
}

/** Its `Q<n>` as its labels hold it, or null when it has no D2 id. */
function shortIdOfLabels(labels: readonly string[]): null | string {
  const read = questionIdOf(labels);
  return read.kind === 'one' ? shortIdText(read.number) : null;
}

/**
 * Answer `ask` (a `Q<n>`, a `BD<n>` or a bead id) at its source with the close
 * reason `reason`. The whole relay; refusals write nothing. With `dryRun`,
 * nothing at all is written: `wouldRelay` says what would have been.
 */
export function relayAnswer(input: {
  ask: string;
  /**
   * The working directory of the command (home-base-5igc3.97 D10(a)): with
   * no session, what decides whether it may write into another repo.
   */
  cwd?: null | string;
  dryRun?: boolean;
  env: EnvLike;
  reason: string;
  /** The writing session; absent, CLAUDE_CODE_SESSION_ID (cross-store.ts). */
  sessionId?: null | string;
  /**
   * His answer's text (home-base-qzftf.34 DU5): with it, a question closed as
   * default used takes the answer; without it, it is refused as closed.
   */
  text?: string;
}): RelayOutcome {
  const {env, reason} = input;
  // Filled in as each step settles it; a refusal carries what is set so far.
  const known: RelayKnown = {
    db: null,
    id: null,
    repo: null,
    session: null,
    shortId: null,
    title: null,
  };
  const refused = (why: string): RelayOutcome => ({
    kind: 'refused',
    known: {...known},
    reason: why,
  });
  const ask = input.ask.trim();
  const parsed = parseShortId(ask);
  if (parsed?.kind === 'listPosition') {
    // D6: `Q7` could be the seventh question of a list. Ask back.
    return refused(listPositionRefusal(parsed.text));
  }
  const short = parsed;
  let id = ask;
  if (short != null) {
    const named = beadOfShortId(short, env);
    if (named.kind === 'refused') {
      return refused(`${named.reason}. Nothing was recorded.`);
    }
    id = named.id;
    known.id = id;
  }
  const source = locateRelaySource(id, env);
  if (source.kind === 'refused') {
    return refused(`${source.reason}. Nothing was recorded.`);
  }
  const {candidate, step} = source;
  const target = {db: candidate.db, env};
  known.id = id;
  known.db = candidate.db;
  known.repo = candidate.repo;

  // The session it was filed under, for the reader; read before the fresh
  // read so that one is the last thing before the write.
  const parentId = parentOf(id);
  let session: {id: string; title: null | string} | null = null;
  if (parentId != null) {
    const parent = brShow(target, parentId);
    session = {
      id: parentId,
      title: parent.kind === 'ok' ? parent.issue.title : null,
    };
    known.session = parentId;
  }

  // The fresh read at the source, right before the write.
  const fresh = brShow(target, id);
  if (fresh.kind === 'failed') {
    return refused(
      `${id} could not be read again in ${candidate.db} just before writing: ${describeBrFailed(fresh)}. Nothing was recorded.`,
    );
  }
  if (fresh.kind === 'notFound') {
    return refused(
      `${id} is no longer in ${candidate.db}. Nothing was recorded.`,
    );
  }
  known.shortId = shortIdOfLabels(fresh.issue.labels);
  known.title = fresh.issue.title;
  // home-base-qzftf.34 DU5: his answer to a question whose default a session
  // used. Only with the answer's own text: the reason is built from it.
  const afterDefault =
    input.text != null && closedByDefaultUsed(fresh.issue) ? input.text : null;
  const refusal = freshRefusal(
    fresh.issue,
    short,
    candidate.db,
    afterDefault != null,
  );
  if (refusal != null) return refused(`${refusal}. Nothing was recorded.`);
  // home-base-5igc3.97 D10(a): a private session never writes an answer into
  // another repo's store. Checked before the dry run returns, so a dry run
  // that passes is one the real relay passes too.
  const gate = crossStoreWrite({
    ...crossStoreWriter({
      cwd: input.cwd ?? null,
      env,
      sessionId: input.sessionId,
    }),
    env,
    targetDb: candidate.db,
    what: `the answer to ${id}`,
  });
  if (gate.kind === 'skipped') {
    return refused(`${gate.reason}. Nothing was recorded.`);
  }
  const write: RelayWrite = {
    db: candidate.db,
    id,
    reason:
      afterDefault == null
        ? reason
        : answerAfterDefaultFor(fresh.issue, afterDefault),
    repo: candidate.repo,
    session,
    shortId: known.shortId,
    sids: fresh.issue.labels
      .filter((label) => label.startsWith(SID_PREFIX))
      .map((label) => label.slice(SID_PREFIX.length)),
    step,
    title: fresh.issue.title,
  };
  // home-base-qx61b.1: a dry run stops here, after every check and before
  // the write, so brClose and everything it does are never reached.
  if (input.dryRun === true) return {...write, kind: 'wouldRelay'};
  if (afterDefault != null) {
    const after = writeAnswerAfterDefault(target, fresh.issue, afterDefault);
    if (after.kind === 'written') return {...write, kind: 'relayed'};
    const may =
      after.closeFailure != null && brFailureMayHaveWritten(after.closeFailure);
    return {
      kind: may ? 'unknown' : 'failed',
      known: {...known},
      reason: may
        ? `${after.reason}. ${RELAY_UNKNOWN_ADVICE}`
        : `${after.reason} (${candidate.repo}, ${candidate.db})`,
    };
  }
  const closed = brClose(target, id, reason);
  if (closed.kind === 'failed' && brFailureMayHaveWritten(closed)) {
    // home-base-1cyif C2: br was stopped before it exited on its own, and may
    // have written first. Critical rule 7: never "NOT recorded" here.
    return {
      kind: 'unknown',
      known: {...known},
      reason: [
        `${id} may or may not be recorded in ${candidate.repo} (${candidate.db}): ${closed.reason}. ${RELAY_UNKNOWN_ADVICE}`,
        ...closed.detail,
      ].join('\n  '),
    };
  }
  if (closed.kind === 'failed') {
    return {
      kind: 'failed',
      known: {...known},
      reason: `${id} was NOT recorded in ${candidate.repo} (${candidate.db}): ${describeBrFailed(closed)}`,
    };
  }
  return {...write, kind: 'relayed'};
}

/** Where a relayed question was filed, in words. */
function sessionWords(write: RelayWrite): string {
  if (write.session == null) {
    return write.sids.length > 0
      ? `not filed under a session bead; its session${write.sids.length === 1 ? '' : 's'}: ${write.sids.join(', ')}`
      : 'not filed under a session bead, and no session recorded on it';
  }
  return `${write.session.id} ${write.session.title == null ? '(its title could not be read)' : `"${write.session.title}"`}`;
}

/** The lines a relay prints. */
export function relayedLines(
  outcome: Extract<RelayOutcome, {kind: 'relayed'}>,
): string[] {
  return [
    `✓ ${outcome.id}${outcome.shortId == null ? '' : ` [${outcome.shortId}]`} recorded at its source: ${outcome.reason}`,
    `  Question: ${outcome.title}`,
    `  Repo:     ${outcome.repo} (${outcome.db})`,
    `  Session:  ${sessionWords(outcome)}`,
  ];
}

/**
 * The lines a dry run prints (home-base-qx61b.1): first that nothing was
 * written, then where and what the write would have been.
 */
export function wouldRelayLines(
  outcome: Extract<RelayOutcome, {kind: 'wouldRelay'}>,
): string[] {
  return [
    'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
    `  Database:     ${outcome.db}`,
    `  Repo:         ${outcome.repo}`,
    `  Question:     ${outcome.id}${outcome.shortId == null ? '' : ` [${outcome.shortId}]`} ${outcome.title}`,
    `  Session:      ${sessionWords(outcome)}`,
    `  Close reason: ${outcome.reason}`,
  ];
}
