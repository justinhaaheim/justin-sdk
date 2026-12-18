/**
 * The prompt-time context line (status report v4, epic home-base-vzwbj.4 D3;
 * built by home-base-vzwbj.4.1).
 *
 * When `componentConfig.thread.sessionBeads` is on, the capture hook's
 * SYNCHRONOUS UserPromptSubmit path injects ONE line into Claude's context on
 * every prompt, so the session's bead stays in Claude's head without a form:
 *
 *   [thread] session <bead id> "<title>" · requests: <n> open, <m> done · new work → bun run justin-sdk thread request "…" · before you yield: bun run justin-sdk thread status · rules: .claude/rules/justin-sdk/status-report-format.md
 *
 * The last two clauses are home-base-yukaf.26's D-REMINDERS; `rules:` appears
 * only in a repo where the thread-rules component installed that file.
 *
 * IT NEVER ASKS br FOR BEADS. Measured 2026-10-11: one `br list` costs ~270 ms
 * against home-base's 11 MB beads DB (the binary itself, mise shim or not),
 * against a hook budget of ~60 ms. (The one br it may run is `br --version`,
 * ~15-20 ms, and only where the br version decides which DB a worktree uses:
 * see `beadsWorkspaceNear` and `recordedBeadsJsonl`, home-base-dj5m9.1.2.)
 * So the line is read from files: the sessions index
 * (which DB holds this session) and that DB's own `issues.jsonl` export, which
 * br rewrites after every write (verified for `--db` writes too). Scanning
 * home-base's 6.7 MB export for one label costs ~4 ms. "That DB" is the one br
 * uses for the recorded directory (`recordedBeadsJsonl`, home-base-dj5m9.1.2):
 * an old worktree entry whose DB is gone, under a br that shares the primary
 * checkout's DB, reads the primary's export. A recorded directory that still
 * holds its DB, which is every entry a current session writes, costs one
 * directory listing more and no process.
 *
 * The export can lag the DB when a writer passed `--no-auto-flush`; the line is
 * a reminder for Claude, never a decision input, so a stale count is a smaller
 * harm than a 300 ms prompt. An export that cannot be read is said
 * (`requests: unknown (…)`), never counted as zero (rule 7).
 *
 * THE ONE EXCEPTION IS A bd STORE (home-base-5igc3.97.8). There an export bd
 * itself wrote (Justin's own `bd`, life's daily loop) can replace the SDK's and
 * lack this session's request until the next export, and the line then said
 * "requests: none yet" and led the session to file it again (measured). So in
 * a bd store the line first compares the export's identity with its stamp
 * (`../beads/bd-export-stamp.ts`: one stat and two small reads, no process).
 * Only an export the SDK neither wrote nor checked (bd itself replaced it) is
 * checked against bd, once, with a 2.5 s limit (`bd-own-export.ts`, mode
 * `prompt`: about 0.8 s at life's size). An export lacking a bead of this
 * session makes the counts unknown, and `thread status` writes it again; the
 * line never writes it. A br store runs no process for it.
 *
 * DISPATCH 2 extends the line with Justin's answers: `composeSessionLine`
 * takes `extras`, so that is an added part, not a rewrite.
 */

import type {ThreadSessionLineForm} from './defaults';
import type {EnvLike} from './paths';
import type {HandoffLabelState} from './session-bead';

import {existsSync, readFileSync} from 'fs';
import {dirname, join} from 'path';

import {
  brSharesWorktreeDb,
  brVersionIn,
  findBeadsDb,
  trackerOfDb,
} from '../beads/br';
import {recordedBeadsJsonl} from '../beads/jsonl';
import {sdkRun} from '../sdk-invocation';
import {THREAD_RULES_POINTER_PATH} from '../thread-rules';
import {
  answerFrom,
  isAnswered,
  isUndelivered,
  markAnswersDelivered,
  readDeliveredAnswers,
} from './answer-store';
import {ownBeadsExportChecks} from './bd-own-export';
// Already in the hook's import graph: capture.ts imports config.ts itself.
import {primaryCheckoutOf, resolveThreadConfig} from './config';
import {readBeadFromDb} from './export-behind';
import {
  pickupNotDoneText,
  pickupRefusedText,
  pickupState,
  pickupUncheckedText,
} from './handoff-auto-pickup';
import {probeErrorMessage} from './paths';
// Already in the hook's import graph: capture.ts imports session-bead itself.
import {handoffLabelState, REQUEST_LABEL, sidLabel} from './session-bead';
import {
  corruptSightingsNote,
  readSessionSightings,
  sessionBeadSighting,
} from './session-index';

export const SESSION_LINE_PREFIX = '[thread]';

/** What the hint tells Claude to run for new work. */
export const REQUEST_HINT = `new work → ${sdkRun('thread request "…"')}`;

/**
 * The reminder that ends every line (home-base-yukaf.26, D-REMINDERS). A
 * non-blocking Stop hook can speak only to Justin, never to the model, so the
 * prompt-time line is where Claude is reminded, once per prompt.
 */
export const YIELD_HINT = `before you yield: ${sdkRun('thread status')}`;

/**
 * The clause naming the installed rules file, added only when the repo has it.
 * The PATH, never the text: hook output is capped at 10,000 characters, and
 * the file is already autoloaded.
 */
export const RULES_CLAUSE = `rules: ${THREAD_RULES_POINTER_PATH}`;

/** What the line says after its parts, in order. */
function lineTail(options: LineOptions): string[] {
  return [
    REQUEST_HINT,
    YIELD_HINT,
    // The short form never names the rules file (home-base-jj6lf.6).
    ...(options.rulesInstalled === true && options.form !== 'short'
      ? [RULES_CLAUSE]
      : []),
  ];
}

/**
 * Facts about the repo, not the session, that change how the line ends, and
 * which form the line takes.
 */
export interface LineOptions {
  /**
   * `componentConfig.thread.sessionLine` (home-base-jj6lf.6, epic
   * home-base-jj6lf D2, D4). `full`, the default, is the line as it was before
   * the knob, byte for byte. `short` drops the session bead id, the title (or
   * its "title unknown" note) and the rules clause, and keeps everything else:
   * the request counts, both commands, the answers, every extra part and the
   * handoff warning line. The short line still opens with `[thread] session`,
   * because home-base context-audit recognises the line by that prefix
   * (classify.ts, filing.ts) and the request-filing measure must count both
   * forms.
   */
  form?: ThreadSessionLineForm;
  /** `.claude/rules/justin-sdk/status-report-format.md` exists in the repo. */
  rulesInstalled?: boolean;
}

export type RequestCounts =
  | {done: number; kind: 'counted'; open: number}
  | {kind: 'unknown'; reason: string};

/** One answer Claude has not been shown yet (R1), restated for Claude. */
export interface LineAnswer {
  answer: string;
  id: string;
  question: string;
}

/** Everything the line says, before it is spelled. */
export type SessionLineParts =
  | {
      /**
       * Answers Claude has not been shown yet (home-base-vzwbj.4.2; delivery,
       * not yield time, since 4.9 R1). Non-empty adds
       * ` · new answers from Justin: <n>` to the line and one bullet per
       * answer under it, so Claude acts on them without running a command.
       */
      answers?: LineAnswer[];
      /** A problem reading the answers (rule 7): said, never read as none. */
      answersProblem?: string | null;
      beadId: string;
      /** Parts later dispatches append (answers). Each is one ` · `-joined part. */
      extras?: string[];
      /**
       * home-base-5uu56.2: this session already has a successor, or ran its
       * handoff. When set, the context OPENS with this warning on a line of its
       * own, so neither Claude nor Justin (who sees the hook's mirror) can read
       * past it. Null for a session that was never handed off.
       */
      handedOff?: HandedOffNotice | null;
      kind: 'session';
      requests: RequestCounts;
      /** null when the bead's record could not be found in the export. */
      title: string | null;
      titleProblem: string | null;
    }
  | {extras?: string[]; kind: 'notFiledYet'}
  | {kind: 'indexUnreadable'; reason: string}
  /**
   * No session bead yet, and whether this checkout has a beads workspace
   * could not be told (`beadsWorkspaceNear` failed): said, never read as
   * "no workspace" (home-base-dj5m9.1.2).
   */
  | {kind: 'workspaceUnknown'; reason: string};

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * What the session bead's own labels say about a handoff (home-base-5uu56.2;
 * `noSuccessor` since home-base-dfilh.6 R2). The reading itself is
 * session-bead.ts handoffLabelState, which the derived status shares
 * (home-base-dfilh.9 D1). `noSuccessor` is never worded as if a second
 * session might exist: on 2026-12-01 the `awaiting` words, after a refusal,
 * sent Justin looking for a session that was never opened.
 */
export type HandedOffNotice = HandoffLabelState;

export function handedOffNotice(
  labels: readonly string[],
): HandedOffNotice | null {
  return handoffLabelState(labels);
}

/** The warning line itself. Claude reads it; the hook mirrors it to Justin. */
export function handedOffWarning(notice: HandedOffNotice): string {
  if (notice.kind === 'noSuccessor') {
    return `⚠️ HANDOFF ${notice.why.toUpperCase()}: this session ran thread handoff, the handoff was ${notice.why}, and no new session started. No other session continues this one: this session is still the live one. Before doing any work, tell Justin so, since he may think a new session took over.`;
  }
  const before =
    'Before doing any work, tell Justin and ask whether to go on here or there: work done here does not reach the other session, and he may be talking to the wrong one.';
  if (notice.kind === 'awaiting') {
    return `⚠️ HANDED OFF: this session already ran thread handoff, and no successor has linked yet. ${before}`;
  }
  const {successors} = notice;
  const shows = successors
    .map((id) => `\`${sdkRun(`thread show ${id}`)}\``)
    .join(', ');
  const who =
    successors.length === 1
      ? `session ${successors[0]} continues this one`
      : `sessions ${successors.join(' and ')} continue this one`;
  return `⚠️ HANDED OFF: ${who} (see ${shows}). ${before}`;
}

function describeCounts(counts: RequestCounts): string {
  if (counts.kind === 'unknown') return `unknown (${oneLine(counts.reason)})`;
  if (counts.open === 0 && counts.done === 0) return 'none yet';
  return `${counts.open} open, ${counts.done} done`;
}

/** Spell the line. One line, always. */
export function composeSessionLine(
  parts: SessionLineParts,
  options: LineOptions = {},
): string {
  const tail = lineTail(options);
  if (parts.kind === 'indexUnreadable') {
    return [
      `${SESSION_LINE_PREFIX} session bead: unknown (sessions index unreadable: ${oneLine(parts.reason)})`,
      ...tail,
    ].join(' · ');
  }
  if (parts.kind === 'workspaceUnknown') {
    return [
      `${SESSION_LINE_PREFIX} session bead: not filed, and whether this checkout has a beads workspace is unknown (${oneLine(parts.reason)})`,
      ...tail,
    ].join(' · ');
  }
  const extras = parts.extras ?? [];
  if (parts.kind === 'notFiledYet') {
    return [
      `${SESSION_LINE_PREFIX} session bead: not filed yet (the capture hook files it in the background after this prompt)`,
      'requests: none yet',
      ...extras,
      ...tail,
    ].join(' · ');
  }
  const title =
    parts.title != null
      ? `"${oneLine(parts.title)}"`
      : `(title unknown: ${oneLine(parts.titleProblem ?? 'not in the beads export')})`;
  const answers = parts.answers ?? [];
  const answerParts =
    answers.length > 0 ? [`new answers from Justin: ${answers.length}`] : [];
  if (parts.answersProblem != null) {
    answerParts.push(`answers: unknown (${oneLine(parts.answersProblem)})`);
  }
  const head =
    options.form === 'short'
      ? [
          `${SESSION_LINE_PREFIX} session requests: ${describeCounts(parts.requests)}`,
        ]
      : [
          `${SESSION_LINE_PREFIX} session ${parts.beadId} ${title}`,
          `requests: ${describeCounts(parts.requests)}`,
        ];
  return [...head, ...answerParts, ...extras, ...tail].join(' · ');
}

/**
 * The whole injected context: the one line, then — only when Justin answered
 * something Claude has not been shown yet — one bullet per answer, the question and
 * his answer verbatim (epic D3: "any answers Justin recorded since Claude last
 * yielded (verbatim, since they are actionable)").
 */
export function composeSessionContext(
  parts: SessionLineParts,
  options: LineOptions = {},
): string {
  const line = composeSessionLine(parts, options);
  const answers = parts.kind === 'session' ? (parts.answers ?? []) : [];
  const handedOff = parts.kind === 'session' ? (parts.handedOff ?? null) : null;
  const lead = handedOff == null ? [] : [handedOffWarning(handedOff)];
  if (answers.length === 0) return [...lead, line].join('\n');
  return [
    ...lead,
    line,
    ...answers.map(
      (entry) =>
        `- ${oneLine(entry.question)} (${entry.id}) → Justin: ${entry.answer}`,
    ),
  ].join('\n');
}

/**
 * The first directory at or above `cwd` holding `.git` (a directory, or a
 * worktree's file), or null. FILES ONLY: no git subprocess on the hook path.
 */
function checkoutRootNear(cwd: string): string | null {
  let dir = cwd;
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Whether `cwd`'s checkout has a br workspace: `failed` when that could not be
 * told, which is never read as `none` (critical rule 7).
 */
export type WorkspaceNear =
  | {kind: 'failed'; reason: string}
  | {kind: 'found'}
  | {kind: 'none'};

/**
 * Is there a br workspace for `cwd`'s checkout? It decides only whether the
 * line says "not filed yet" before the session's bead exists, never whether a
 * bead is created; the capture child decides that with `findBeadsWorkspace`.
 *
 * FILES FIRST (the hook's synchronous budget is ~50 ms): walk up to the first
 * directory holding `.git` (a directory, or a worktree's file) and look for
 * `.beads/*.db` there, as the capture child's `git rev-parse --show-toplevel`
 * would; in an ordinary checkout or worktree the two agree.
 *
 * A linked worktree with no DB of its own uses its PRIMARY checkout's from br
 * 0.4.1 on (home-base-dj5m9.1.1), and the capture child files the bead there.
 * The primary is found from files too (`primaryCheckoutOf`: the
 * `.claude/worktrees/` path, else the worktree's `.git` file). Only when it
 * has a DB does the answer depend on the br version, and only then is a
 * process spawned: `br --version` in the worktree (`brVersionIn`, ~15-20 ms),
 * so a repo on br before 0.4.1 still gets `none` there, as before
 * (home-base-dj5m9.1.2). Once the session's bead is filed this is never asked
 * again for that session.
 */
export function beadsWorkspaceNear(cwd: string): WorkspaceNear {
  const root = checkoutRootNear(cwd);
  if (root == null) return {kind: 'none'};
  const own = findBeadsDb(join(root, '.beads'));
  if (own.kind === 'found') {
    // home-base-5igc3.97 D13, as findBeadsWorkspace: a linked worktree with a
    // bd store of its own was not measured, so it is not called found.
    if (trackerOfDb(own.db) === 'bd' && primaryCheckoutOf(root) !== root) {
      return {
        kind: 'failed',
        reason: `${root} is a linked worktree holding a bd store of its own (${own.db}); which store bd uses there is not known`,
      };
    }
    return {kind: 'found'};
  }
  if (own.kind === 'failed') return own;
  const primary = primaryCheckoutOf(root);
  if (primary === root) return {kind: 'none'};
  const shared = findBeadsDb(join(primary, '.beads'));
  if (shared.kind === 'none') return {kind: 'none'};
  if (shared.kind === 'failed') return shared;
  // bd in a linked worktree uses the primary's store whatever its version
  // (D13, measured on bd 1.1.0): no br is asked.
  if (trackerOfDb(shared.db) === 'bd') return {kind: 'found'};
  const version = brVersionIn(root);
  if (version.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `${root} has no beads DB of its own, and whether br uses its primary checkout's instead depends on the br version, which could not be read: ${version.reason}`,
    };
  }
  return brSharesWorktreeDb(version) ? {kind: 'found'} : {kind: 'none'};
}

/**
 * Does `cwd`'s checkout carry the installed status-report rule (D-REMINDERS)?
 * One `existsSync`, so the prompt pays nothing measurable. False when there is
 * no checkout at all: the clause is a pointer, and a pointer to a file that is
 * not there would send Claude looking for nothing.
 */
export function threadRulesInstalledNear(cwd: string | null): boolean {
  if (cwd == null) return false;
  const root = checkoutRootNear(cwd);
  return root != null && existsSync(join(root, THREAD_RULES_POINTER_PATH));
}

interface ExportedIssue {
  /** `close_reason` — an answer is `answer: <text>`. */
  closeReason: string | null;
  /** `closed_at` (home-base-vzwbj.4.2: answers since the last yield). */
  closedAt: string | null;
  id: string;
  issueType: string | null;
  labels: string[];
  status: string | null;
  title: string | null;
}

/**
 * The records in one `.beads/issues.jsonl` that carry `sid:<sessionId>`.
 * Only lines containing the label text are parsed. A line that mentions the
 * label but does not parse is a failure, not a skip.
 */
export function readExportedSessionIssues(
  beadsDir: string,
  sessionId: string,
):
  | {issues: ExportedIssue[]; ok: true; path: string}
  | {ok: false; reason: string} {
  // The export br writes for this DB (home-base-dj5m9.1.2): for an old
  // worktree entry under a br that shares the primary's DB, the primary's.
  const located = recordedBeadsJsonl(beadsDir);
  if (located.kind === 'failed') return {ok: false, reason: located.reason};
  const {path} = located;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return {
      ok: false,
      reason: `could not read ${path}: ${probeErrorMessage(error)}`,
    };
  }
  const label = sidLabel(sessionId);
  const needle = JSON.stringify(label);
  const issues: ExportedIssue[] = [];
  if (!text.includes(needle)) return {issues, ok: true, path};
  for (const raw of text.split('\n')) {
    if (!raw.includes(needle)) continue;
    let record: unknown;
    try {
      record = JSON.parse(raw);
    } catch (error) {
      return {
        ok: false,
        reason: `a line of ${path} carrying ${needle} is not JSON: ${probeErrorMessage(error)}`,
      };
    }
    if (record == null || typeof record !== 'object') {
      return {
        ok: false,
        reason: `a line of ${path} carrying ${needle} is not an object`,
      };
    }
    const value = record as Record<string, unknown>;
    if (typeof value.id !== 'string') {
      return {
        ok: false,
        reason: `a line of ${path} carrying ${needle} has no id`,
      };
    }
    const labels = Array.isArray(value.labels)
      ? value.labels.filter(
          (entry): entry is string => typeof entry === 'string',
        )
      : [];
    // The substring scan is a prefilter; the LABEL decides. Text that merely
    // contains the label (a description quoting it) is not this session's.
    if (!labels.includes(label)) continue;
    issues.push({
      closeReason:
        typeof value.close_reason === 'string' ? value.close_reason : null,
      closedAt: typeof value.closed_at === 'string' ? value.closed_at : null,
      id: value.id,
      issueType: typeof value.issue_type === 'string' ? value.issue_type : null,
      labels,
      status: typeof value.status === 'string' ? value.status : null,
      title: typeof value.title === 'string' ? value.title : null,
    });
  }
  return {issues, ok: true, path};
}

/**
 * The line's facts for `sessionId`, or null when there is nothing to say: no
 * session bead is recorded AND the cwd's checkout has no br workspace (so none
 * will be filed).
 */
export function sessionLineParts(input: {
  cwd: string | null;
  env: EnvLike;
  sessionId: string;
}): SessionLineParts | null {
  const read = readSessionSightings(input.sessionId, input.env);
  if (read.kind === 'failed') {
    return {kind: 'indexUnreadable', reason: `${read.path}: ${read.error}`};
  }
  const sightings = read.kind === 'read' ? read.sightings : [];
  const sessionSighting = sessionBeadSighting(sightings);
  // R9 (home-base-vzwbj.4.9): a corrupt index line that mentions this session
  // (a half-written `created` line) is said, never read as "not filed yet".
  const corruptNote = corruptSightingsNote(read);
  const corruptParts = corruptNote != null ? [`⚠️ ${corruptNote}`] : [];
  if (sessionSighting == null) {
    if (corruptNote == null) {
      const near: WorkspaceNear =
        input.cwd == null ? {kind: 'none'} : beadsWorkspaceNear(input.cwd);
      if (near.kind === 'none') return null;
      if (near.kind === 'failed') {
        return {kind: 'workspaceUnknown', reason: near.reason};
      }
    }
    return {extras: corruptParts, kind: 'notFiledYet'};
  }

  // Union every DB the index names for this session (requests adopted with
  // `thread request --bead` can live in a second checkout's DB).
  const byId = new Map<string, ExportedIssue>();
  const problems: string[] = [];
  /** Which export each directory's beads were read from. */
  const readFrom = new Map<string, string>();
  const dirs = [...new Set(sightings.map((entry) => entry.beadsDir))];
  // home-base-5igc3.97.8: a bd store's export can lack this session's beads
  // (see the header); its stamp, or else bd, is asked before the read. A check
  // that could not be made, or an export behind the store, makes the counts
  // unknown, never zero. br: no process.
  const checks = ownBeadsExportChecks({
    beadsDirs: dirs,
    env: input.env,
    mode: 'prompt',
    sessionId: input.sessionId,
  });
  let exportBehind = false;
  for (const checked of checks) {
    if (checked.kind === 'failed') problems.push(checked.reason);
    if (checked.kind === 'behind') {
      problems.push(checked.reason);
      exportBehind = true;
    }
  }
  for (const dir of dirs) {
    const exported = readExportedSessionIssues(dir, input.sessionId);
    if (!exported.ok) {
      problems.push(exported.reason);
      continue;
    }
    readFrom.set(dir, exported.path);
    for (const issue of exported.issues) byId.set(issue.id, issue);
  }

  const bead = byId.get(sessionSighting.beadId) ?? null;
  // home-base-npbse.1.2 item 5, home-base-jm5kg.11.2. From the export and two
  // small files; one br read only for a marked session whose export does not
  // show the label yet.
  const pickup = pickupState({
    autoPickup: resolveThreadConfig({
      cwd: input.cwd ?? undefined,
      env: input.env,
    }).handoff.autoPickup,
    env: input.env,
    exportLabels: bead?.labels ?? null,
    ownSession: true,
    readLabels: () =>
      readBeadFromDb({
        beadId: sessionSighting.beadId,
        beadsDir: sessionSighting.beadsDir,
        env: input.env,
      }),
    sessionId: input.sessionId,
  });
  const pickupParts =
    pickup.kind === 'notDone'
      ? [`⚠️ ${pickupNotDoneText(pickup)}`]
      : pickup.kind === 'refused'
        ? [`⚠️ ${pickupRefusedText(oneLine(pickup.reason))}`]
        : pickup.kind === 'couldNotCheck'
          ? [`⚠️ ${pickupUncheckedText(oneLine(pickup.reason))}`]
          : [];
  const requests = [...byId.values()].filter(
    (issue) =>
      issue.labels.includes(REQUEST_LABEL) && issue.status !== 'tombstone',
  );
  const done = requests.filter((issue) => issue.status === 'closed').length;

  // Answers Claude has not been shown yet (R1): closed questions whose close
  // reason is an answer and whose id is not in the delivered marker. Only read
  // when the session has an answered question at all, so the common prompt
  // pays nothing.
  const answeredEver = [...byId.values()].filter(isAnswered);
  let answers: LineAnswer[] = [];
  let answersProblem: string | null = null;
  if (answeredEver.length > 0) {
    const delivered = readDeliveredAnswers(input.sessionId, input.env);
    if (delivered.kind === 'failed') {
      answersProblem = `${delivered.reason}; every answer is listed`;
    }
    answers = answeredEver
      .filter((issue) => isUndelivered(issue, delivered))
      .map((issue) => ({
        answer: answerFrom(issue.closeReason) ?? '',
        id: issue.id,
        question: issue.title ?? '(question title unknown)',
      }));
  }
  // Only a behind export, every other read fine: say that, not "unreadable".
  const exportProblem =
    exportBehind &&
    checks.every((checked) => checked.kind !== 'failed') &&
    readFrom.size === dirs.length
      ? 'beads export behind the bd store'
      : 'beads export unreadable';
  if (problems.length > 0) {
    answersProblem = exportProblem;
  }
  return {
    answers,
    answersProblem,
    beadId: sessionSighting.beadId,
    extras: [...corruptParts, ...pickupParts],
    handedOff: bead == null ? null : handedOffNotice(bead.labels),
    kind: 'session',
    requests:
      problems.length > 0
        ? {kind: 'unknown', reason: problems.join('; ')}
        : {done, kind: 'counted', open: requests.length - done},
    title: bead?.title ?? null,
    titleProblem:
      bead == null
        ? problems.length > 0
          ? exportProblem
          : `${sessionSighting.beadId} is not in ${readFrom.get(sessionSighting.beadsDir) ?? sessionSighting.beadsDir} yet`
        : null,
  };
}

/** The line itself, or null when there is nothing to say. */
export function sessionContextLine(input: {
  cwd: string | null;
  env: EnvLike;
  /**
   * `componentConfig.thread.sessionLine`, which the capture hook has already
   * resolved (home-base-jj6lf.6): passed in, so the knob costs no new read on
   * the prompt path. Absent: `full`.
   */
  form?: ThreadSessionLineForm;
  sessionId: string;
}): string | null {
  const parts = sessionLineParts(input);
  if (parts == null) return null;
  const context = composeSessionContext(parts, {
    form: input.form ?? 'full',
    rulesInstalled: threadRulesInstalledNear(input.cwd),
  });
  // R1: the answers in this context are now delivered to Claude. A marker that
  // cannot be written only means they show again on the next prompt.
  const shown = parts.kind === 'session' ? (parts.answers ?? []) : [];
  if (shown.length > 0) {
    markAnswersDelivered(
      input.sessionId,
      shown.map((entry) => entry.id),
      input.env,
    );
  }
  return context;
}
