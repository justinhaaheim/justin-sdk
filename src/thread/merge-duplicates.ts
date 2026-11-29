/**
 * `thread merge-duplicates <sessionId>` — the one way to resolve a session that
 * has two or more thread beads (home-base-zati3.2; the contract is D3 and D4 on
 * home-base-zati3).
 *
 * WHY IT EXISTS. On 2026-11-21 a slow capture child and the hourly backfill each
 * created a thread bead for session 2394c401 (th-sa8a from capture, th-7o8y from
 * backfill). From then on every backfill run exited 1 and every capture of that
 * session failed at lookup. The threads repo may be written only by the thread
 * tool, so the fix has to be a thread command, not a hand edit.
 *
 * DRY RUN BY DEFAULT. Without `--yes` it reads, prints what it would do and the
 * exact `--yes` command, and writes nothing.
 *
 * THE KEEPER, BY PROOF, NEVER BY GUESS (D3). Each record is classified with
 * `backfillOwnership`. Only a record that is `owned` (backfill wrote it and
 * nobody reported onto it) may be merged away:
 *   - exactly one record is not owned: it is the keeper;
 *   - every record is owned: the earliest `created_at` is the keeper;
 *   - two or more are not owned, or any record's ownership is unproven: REFUSE;
 *   - a loser with any child bead, in any status: REFUSE.
 *
 * WHY DETACH, AND NOT ONLY CLOSE. `findThreadBySession` ignores closed beads,
 * but `planBackfill` counts them (a closed thread is still a session's one
 * bead) and fails on two. So a merge must leave exactly ONE bead carrying the
 * sessionId, in any status. Each loser is closed, then its `sessionId` is set
 * to null, with `mergedInto`, `mergedSessionId` and `mergedAt` beside it.
 * planBackfill is not loosened. Measured 2026-11-28 on real bd 1.1.0 in a
 * throwaway workspace: after `bd update <loser> --metadata @file` with
 * `"sessionId": null`, `bd list -t thread --metadata-field sessionId=<id> --all
 * --json` returned only the keeper, and `bd show` and `bd export` both kept the
 * null.
 *
 * NEVER `bd delete`: it leaves records in the JSONL that Dolt no longer has and
 * wedges every later auto-export (see `closeAsk` in bd.ts).
 *
 * ORDER OF WRITES, with `--yes`: every loser's full `bd show` record is saved to
 * `<threads state dir>/merged-duplicates/` FIRST; if any save fails, nothing is
 * written to bd. Then, per loser, close (skipped when already closed) and
 * detach. A failure stops there and says what was and was not written; running
 * the command again is safe, because a closed loser that still carries the
 * sessionId is planned exactly as before, minus the close.
 */

import type {BackfillOwnership} from './backfill-ownership';
import type {BdContext, BdIssue} from './bd';
import type {EnvLike} from './paths';
import type {WriteOwner} from './privacy';

import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';

import {
  BODY_COLUMN,
  fieldLines,
  type OutputStyle,
  outputStyle,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {backfillOwnership} from './backfill-ownership';
import {
  bdContext,
  closeIssue,
  describeBdFailure,
  EXPORT_UNSTAGED_WARNING,
  listChildren,
  listThreads,
  mergeDuplicatesCommand,
  mergeMetadata,
  showIssue,
} from './bd';
import {commitThreadsRepo, describeCommit} from './commit';
import {threadsStateDir} from './paths';
import {
  ownerOf,
  ownerOfMetadata,
  readPrivateRepos,
  readSessionMark,
  sessionPrivacy,
} from './privacy';

/** The directory, under the threads state dir, that holds the saved losers. */
export const MERGED_DUPLICATES_DIRNAME = 'merged-duplicates';

/** The exit codes `--help` lists. */
export const MERGE_EXIT = {
  badArguments: 2,
  failed: 1,
  ok: 0,
  refused: 3,
} as const;

/** The shape privacy.ts accepts as a session id (its SAFE_SESSION_ID). */
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** A bead id that is safe as part of a file name. */
const SAFE_BEAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface MergeDuplicatesOptions {
  /** Overrides the resolved `autoCommit` knob. Tests pin it. */
  autoCommit?: boolean;
  /** Overrides the resolved `autoPush` knob. Tests pin it. */
  autoPush?: boolean;
  env?: EnvLike;
  now?: Date;
  sessionId: string | null | undefined;
  /** Write. Without it the command is a dry run. */
  yes?: boolean;
}

export function mergedDuplicatesDir(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), MERGED_DUPLICATES_DIRNAME);
}

function metaOf(issue: BdIssue): Record<string, unknown> {
  return issue.metadata ?? {};
}

/** The same test `planBackfill` buckets by: a non-empty string. */
function sessionIdOf(issue: BdIssue): string | null {
  const value = metaOf(issue).sessionId;
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Every thread bead carrying `sessionId`, closed included, oldest first. The
 * filter is planBackfill's own, so "one bead left" here means one bead there.
 */
export function threadsOfSession(
  threads: readonly BdIssue[],
  sessionId: string,
): BdIssue[] {
  return threads
    .filter((thread) => sessionIdOf(thread) === sessionId)
    .sort((a, b) => {
      const byCreated = (a.created_at ?? '').localeCompare(b.created_at ?? '');
      return byCreated !== 0 ? byCreated : a.id.localeCompare(b.id);
    });
}

function sourceOf(issue: BdIssue): string {
  const source = metaOf(issue).source;
  return typeof source === 'string' && source !== '' ? source : 'none';
}

/** What one record's ownership verdict means for the merge, in one phrase. */
export function describeVerdict(
  thread: BdIssue,
  ownership: BackfillOwnership,
): string {
  switch (ownership.kind) {
    case 'notBackfill':
      return `not written by backfill (source ${sourceOf(thread)}), so it cannot be merged away`;
    case 'owned':
      return 'backfill-owned: backfill wrote it and nobody reported onto it, so it may be merged away';
    case 'reported':
      return `labelled backfill, but a report was written onto it (${ownership.evidence}), so it cannot be merged away`;
    case 'unproven':
      return `labelled backfill, but its ownership cannot be proven (${ownership.why})`;
  }
}

/** A created_at that parses, or null. Never a guessed order. */
function createdMs(thread: BdIssue): number | null {
  const raw = thread.created_at;
  if (typeof raw !== 'string' || raw === '') return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

export type KeeperDecision =
  | {keeper: BdIssue; kind: 'keeper'; losers: BdIssue[]; why: string}
  | {kind: 'refused'; why: string};

/**
 * The keeper rule (D3). Pure, so the negative control can break it in one
 * place. `records` are every thread bead of one session, two or more.
 */
export function decideKeeper(records: readonly BdIssue[]): KeeperDecision {
  const verdicts = records.map((thread) => ({
    ownership: backfillOwnership(thread),
    thread,
  }));

  const unproven = verdicts.filter(
    (verdict) => verdict.ownership.kind === 'unproven',
  );
  if (unproven.length > 0) {
    return {
      kind: 'refused',
      why: `the ownership of ${unproven
        .map((verdict) => verdict.thread.id)
        .join(
          ', ',
        )} cannot be proven, so which bead holds the session's real data cannot be told. Nothing is merged on a guess.`,
    };
  }

  const notOwned = verdicts.filter(
    (verdict) => verdict.ownership.kind !== 'owned',
  );
  if (notOwned.length >= 2) {
    return {
      kind: 'refused',
      why: `${notOwned
        .map((verdict) => verdict.thread.id)
        .join(
          ', ',
        )} are each not backfill-owned, so each may hold real data. Merging would discard one of them.`,
    };
  }

  const only = notOwned[0];
  if (only != null) {
    return {
      keeper: only.thread,
      kind: 'keeper',
      losers: records.filter((thread) => thread.id !== only.thread.id),
      why: `it is the only one that is not backfill-owned: ${describeVerdict(only.thread, only.ownership)}. Every other one is backfill-owned.`,
    };
  }

  // Every record is backfill-owned: the earliest created is the keeper. An
  // unreadable or tied stamp is refused rather than ordered by guesswork.
  const dated = records.map((thread) => ({ms: createdMs(thread), thread}));
  const undated = dated.filter((entry) => entry.ms == null);
  if (undated.length > 0) {
    return {
      kind: 'refused',
      why: `every bead is backfill-owned, so the earliest created would be kept, but ${undated
        .map((entry) => entry.thread.id)
        .join(', ')} carries no readable created_at.`,
    };
  }
  const sorted = [...dated].sort((a, b) => (a.ms ?? 0) - (b.ms ?? 0));
  const first = sorted[0];
  const second = sorted[1];
  if (first == null) {
    return {kind: 'refused', why: 'there is no bead to keep.'};
  }
  if (second?.ms === first.ms) {
    return {
      kind: 'refused',
      why: `every bead is backfill-owned, so the earliest created would be kept, but ${first.thread.id} and ${second.thread.id} were created at the same moment (${first.thread.created_at ?? ''}).`,
    };
  }
  return {
    keeper: first.thread,
    kind: 'keeper',
    losers: records.filter((thread) => thread.id !== first.thread.id),
    why: `every bead is backfill-owned, and it was created first (${first.thread.created_at ?? ''}).`,
  };
}

/** The close reason written onto each loser. */
export function closeReasonFor(keeperId: string, sessionId: string): string {
  return `duplicate of ${keeperId} for session ${sessionId}, merged by thread merge-duplicates`;
}

/** The metadata merged into each loser: the detach (D3). */
export function detachMetadataFor(
  keeperId: string,
  sessionId: string,
  now: Date,
): Record<string, unknown> {
  return {
    mergedAt: now.toISOString(),
    mergedInto: keeperId,
    mergedSessionId: sessionId,
    sessionId: null,
  };
}

/** `20261128T222000Z`: UTC, sortable, safe in a file name. */
export function utcStamp(now: Date): string {
  return now
    .toISOString()
    .replaceAll(/[-:]/gu, '')
    .replace(/\.\d{3}Z$/u, 'Z');
}

type SaveOutcome =
  | {error: string; ok: false; path: string}
  | {ok: true; path: string};

/** How many numbered names a save tries after `<id>-<stamp>.json` is taken. */
const SAVE_NAME_ATTEMPTS = 20;

function errorCode(error: unknown): string | null {
  if (error == null || typeof error !== 'object' || !('code' in error)) {
    return null;
  }
  const code = (error as {code: unknown}).code;
  return typeof code === 'string' ? code : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Save one loser's full record, NEVER overwriting an earlier save: an
 * exclusive create, and when two runs land in the same second (a re-run after
 * a partial failure can), the next free `<id>-<stamp>-<n>.json`.
 */
function saveRecord(dir: string, record: BdIssue, now: Date): SaveOutcome {
  const stem = join(dir, `${record.id}-${utcStamp(now)}`);
  const first = `${stem}.json`;
  if (!SAFE_BEAD_ID.test(record.id)) {
    return {
      error: `the bead id ${JSON.stringify(record.id)} is not a safe file name`,
      ok: false,
      path: first,
    };
  }
  const text = `${JSON.stringify(record, null, 2)}\n`;
  try {
    mkdirSync(dir, {recursive: true});
  } catch (error) {
    return {error: errorText(error), ok: false, path: first};
  }
  for (let attempt = 1; attempt <= SAVE_NAME_ATTEMPTS; attempt += 1) {
    const path = attempt === 1 ? first : `${stem}-${attempt}.json`;
    try {
      writeFileSync(path, text, {flag: 'wx'});
      return {ok: true, path};
    } catch (error) {
      if (errorCode(error) === 'EEXIST') continue;
      return {error: errorText(error), ok: false, path};
    }
  }
  return {
    error: `${first} and ${SAVE_NAME_ATTEMPTS - 1} numbered names after it already exist`,
    ok: false,
    path: first,
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

const RECORD_INDENT = stepColumn(1);

function wrapBody(text: string, style: OutputStyle): string {
  return wrapHanging(text, {
    hang: BODY_COLUMN,
    indent: BODY_COLUMN,
    width: style.width,
  });
}

function recordBlock(thread: BdIssue, style: OutputStyle): string {
  return [
    wrapBody(paint(thread.id, ['bold'], style.color), style),
    fieldLines(
      [
        {label: 'status', value: thread.status ?? 'UNKNOWN'},
        {label: 'source', value: sourceOf(thread)},
        {label: 'created', value: thread.created_at ?? 'UNKNOWN'},
        {label: 'title', value: thread.title ?? '(none)'},
        {
          label: 'ownership',
          value: describeVerdict(thread, backfillOwnership(thread)),
        },
      ],
      {color: style.color, indent: RECORD_INDENT, width: style.width},
    ),
  ].join('\n');
}

function recordsSection(
  sessionId: string,
  records: readonly BdIssue[],
  dryRun: boolean,
  style: OutputStyle,
): string {
  const title = dryRun
    ? `merge-duplicates — ${paint('DRY RUN, nothing was written', ['yellow'], style.color)}`
    : 'merge-duplicates';
  return spacedList([
    sectionHeader(title, {color: style.color, emoji: '🧵'}),
    wrapBody(`session: ${sessionId}`, style),
    wrapBody(
      `thread beads carrying it, closed included: ${records.length}`,
      style,
    ),
    ...records.map((thread) => recordBlock(thread, style)),
  ]);
}

function loserPlanBlock(
  loser: BdIssue,
  keeperId: string,
  sessionId: string,
  now: Date,
  saveDir: string,
  dryRun: boolean,
  style: OutputStyle,
): string {
  const verb = dryRun ? 'would write to' : 'writes to';
  const alreadyClosed = loser.status === 'closed';
  return spacedList([
    sectionHeader(`${verb} ${loser.id}`, {color: style.color, emoji: '✂️'}),
    fieldLines(
      [
        {
          label: 'save',
          value: `${join(saveDir, `${loser.id}-<UTC stamp>.json`)} (its full bd show record, before any bd write)`,
        },
        {
          label: 'close',
          value: alreadyClosed
            ? 'skipped: it is already closed'
            : `reason "${closeReasonFor(keeperId, sessionId)}"`,
        },
        {
          label: 'detach',
          value: `metadata ${JSON.stringify(detachMetadataFor(keeperId, sessionId, now))}`,
        },
      ],
      {color: style.color, indent: BODY_COLUMN, width: style.width},
    ),
  ]);
}

function commandBlock(command: string, style: OutputStyle): string {
  return spacedList([
    sectionHeader('to merge, run', {color: style.color, emoji: '▶️'}),
    wrapBody(paint(command, ['cyan'], style.color), style),
  ]);
}

function printOut(text: string): void {
  console.log('');
  console.log(text);
}

function printErr(text: string): void {
  console.error('');
  console.error(text);
}

function problemBlock(
  title: string,
  lines: readonly string[],
  style: OutputStyle,
): string {
  return spacedList([
    sectionHeader(title, {color: style.color, emoji: '⚠️'}),
    ...lines.map((line) => wrapBody(line, style)),
  ]);
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

interface WriteInput {
  ctx: BdContext;
  env: EnvLike;
  keeper: BdIssue;
  losers: readonly BdIssue[];
  now: Date;
  options: MergeDuplicatesOptions;
  owner: WriteOwner;
  saveDir: string;
  sessionId: string;
  style: {err: OutputStyle; out: OutputStyle};
}

/** The `--yes` half: save every loser, then close and detach each one. */
async function writeMerge(input: WriteInput): Promise<number> {
  const {ctx, env, keeper, losers, now, owner, saveDir, sessionId, style} =
    input;

  // 1. Save every loser's full record. Any failure: nothing goes to bd.
  const saved: string[] = [];
  for (const loser of losers) {
    const shown = await showIssue(ctx, loser.id);
    if (!shown.ok || shown.value == null) {
      printErr(
        problemBlock(
          'NOT MERGED: a record could not be read for saving',
          [
            `${loser.id}: ${shown.ok ? 'bd show returned no record' : describeBdFailure(shown.failure)}.`,
            `Nothing was written to bd.${saved.length === 0 ? '' : ` Already saved (harmless): ${saved.join(', ')}.`}`,
          ],
          style.err,
        ),
      );
      return MERGE_EXIT.failed;
    }
    const outcome = saveRecord(saveDir, shown.value, now);
    if (!outcome.ok) {
      printErr(
        problemBlock(
          'NOT MERGED: a record could not be saved',
          [
            `${loser.id} could not be saved to ${outcome.path}: ${outcome.error}.`,
            `Nothing was written to bd.${saved.length === 0 ? '' : ` Already saved (harmless): ${saved.join(', ')}.`}`,
          ],
          style.err,
        ),
      );
      return MERGE_EXIT.failed;
    }
    saved.push(outcome.path);
  }

  // 2. Per loser: close (unless already closed), then detach.
  const written: string[] = [];
  let failure: string | null = null;
  for (const loser of losers) {
    if (loser.status !== 'closed') {
      const closed = await closeIssue(
        ctx,
        owner,
        loser.id,
        closeReasonFor(keeper.id, sessionId),
      );
      if (!closed.ok) {
        failure = `closing ${loser.id} failed: ${describeBdFailure(closed.failure)}`;
        break;
      }
      written.push(`closed ${loser.id}`);
    }
    const detached = await mergeMetadata(
      ctx,
      owner,
      loser.id,
      detachMetadataFor(keeper.id, sessionId, now),
    );
    if (!detached.ok) {
      failure = `detaching ${loser.id} from the session failed: ${describeBdFailure(detached.failure)}`;
      break;
    }
    written.push(
      `detached ${loser.id} (sessionId null, mergedInto ${keeper.id})`,
    );
  }

  // 3. One commit, with the configured push, when anything reached bd.
  if (written.length > 0) {
    const commitLine = describeCommit(
      commitThreadsRepo(
        `thread merge-duplicates: session ${sessionId}, kept ${keeper.id}, merged ${losers
          .map((loser) => loser.id)
          .join(', ')}`,
        {
          autoCommit: input.options.autoCommit,
          autoPush: input.options.autoPush,
          dir: ctx.repoDir,
          env,
          exportUnstaged: ctx.exportUnstaged,
        },
      ),
      'the threads repo',
    );
    if (commitLine != null) console.error(commitLine);
  }
  if (ctx.exportUnstaged) console.error(EXPORT_UNSTAGED_WARNING);

  if (failure != null) {
    printErr(
      problemBlock(
        'NOT FINISHED',
        [
          `${failure}.`,
          `Saved: ${saved.join(', ')}.`,
          `Written to bd: ${written.length === 0 ? 'nothing' : written.join('; ')}.`,
          `Running the same command again is safe: ${mergeDuplicatesCommand(sessionId)} --yes. A closed bead that still carries the session is planned as before, minus the close.`,
        ],
        style.err,
      ),
    );
    return MERGE_EXIT.failed;
  }

  // 4. Prove the outcome: exactly one bead carries the session now.
  const after = await listThreads(ctx, {includeClosed: true});
  if (!after.ok) {
    printErr(
      problemBlock(
        'merged, but NOT VERIFIED',
        [
          `Written to bd: ${written.join('; ')}.`,
          `The check read failed: ${describeBdFailure(after.failure)}. Run ${mergeDuplicatesCommand(sessionId)} to see the state.`,
        ],
        style.err,
      ),
    );
    return MERGE_EXIT.failed;
  }
  const remaining = threadsOfSession(after.value, sessionId);
  if (remaining.length !== 1 || remaining[0]?.id !== keeper.id) {
    printErr(
      problemBlock(
        'merged, but the check FAILED',
        [
          `Written to bd: ${written.join('; ')}.`,
          `Session ${sessionId} should now have exactly one thread bead, ${keeper.id}, but these carry it: ${remaining.length === 0 ? 'none' : remaining.map((thread) => thread.id).join(', ')}.`,
        ],
        style.err,
      ),
    );
    return MERGE_EXIT.failed;
  }

  printOut(
    spacedList([
      sectionHeader(`merged into ${keeper.id}`, {
        color: style.out.color,
        emoji: '✅',
      }),
      fieldLines(
        [
          {label: 'saved', value: saved.join('\n')},
          {label: 'written', value: written.join('\n')},
          {
            label: 'checked',
            value: `exactly one thread bead carries session ${sessionId} now: ${keeper.id}`,
          },
        ],
        {color: style.out.color, indent: BODY_COLUMN, width: style.out.width},
      ),
    ]),
  );
  return MERGE_EXIT.ok;
}

/**
 * Run the command. Prints, and returns the exit code (MERGE_EXIT).
 */
export async function runMergeDuplicates(
  options: MergeDuplicatesOptions,
): Promise<number> {
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const dryRun = options.yes !== true;
  const out = outputStyle(process.stdout, env);
  const err = outputStyle(process.stderr, env);

  // -- Arguments --------------------------------------------------------------
  const sessionId = options.sessionId?.trim() ?? '';
  if (sessionId === '') {
    printErr(
      problemBlock(
        'no session id given',
        [
          `Give the session whose thread beads to merge: ${mergeDuplicatesCommand('<sessionId>')}. Nothing was read or written.`,
        ],
        err,
      ),
    );
    return MERGE_EXIT.badArguments;
  }
  if (!SAFE_SESSION_ID.test(sessionId)) {
    printErr(
      problemBlock(
        'not a session id',
        [
          `${JSON.stringify(sessionId)} is not a Claude Code session id (letters, digits, - and _ only). Nothing was read or written.`,
        ],
        err,
      ),
    );
    return MERGE_EXIT.badArguments;
  }

  // -- Privacy, before any bd call (home-base-bj5xm) ---------------------------
  // The mark and the private-repos config are checked here; the working
  // directories are known only from the beads, so they are checked once the
  // beads are read and before anything is written.
  const mark = readSessionMark(sessionId, env);
  if (mark.kind !== 'unmarked') {
    printErr(
      problemBlock(
        'refused: the session is private',
        [
          mark.kind === 'marked'
            ? `session ${sessionId} was marked private (${mark.path}). Nothing was read or written.`
            : `${mark.reason}, so the session counts as private. Nothing was read or written.`,
        ],
        err,
      ),
    );
    return MERGE_EXIT.refused;
  }
  const repos = readPrivateRepos(env);
  if (repos.kind === 'unreadable') {
    printErr(
      problemBlock(
        'refused: privacy cannot be checked',
        [`${repos.reason}. Nothing was read or written.`],
        err,
      ),
    );
    return MERGE_EXIT.refused;
  }

  // -- Read ---------------------------------------------------------------
  const ctx: BdContext = bdContext(env);
  const listed = await listThreads(ctx, {includeClosed: true});
  if (!listed.ok) {
    printErr(
      problemBlock(
        'could not list the thread beads',
        [`${describeBdFailure(listed.failure)}. Nothing was written.`],
        err,
      ),
    );
    return MERGE_EXIT.failed;
  }
  const records = threadsOfSession(listed.value, sessionId);
  if (records.length < 2) {
    printOut(
      spacedList([
        sectionHeader('merge-duplicates — nothing to merge', {
          color: out.color,
          emoji: '🧵',
        }),
        wrapBody(
          records.length === 0
            ? `No thread bead carries session ${sessionId}. Nothing was written.`
            : `Session ${sessionId} has one thread bead (${records[0]?.id ?? ''}), as it should. Nothing was written.`,
          out,
        ),
      ]),
    );
    return MERGE_EXIT.ok;
  }

  printOut(recordsSection(sessionId, records, dryRun, out));

  const owner: WriteOwner = ownerOf(
    sessionId,
    records.flatMap((thread) => ownerOfMetadata(metaOf(thread)).cwds),
  );
  const privacy = sessionPrivacy(owner, env);
  if (privacy.kind === 'private') {
    printErr(
      problemBlock(
        'refused: the session is private',
        [`${privacy.reason}. Nothing was written.`],
        err,
      ),
    );
    return MERGE_EXIT.refused;
  }

  const decision = decideKeeper(records);
  if (decision.kind === 'refused') {
    printErr(
      problemBlock(
        'refused: no keeper can be proven',
        [
          decision.why,
          'Each bead is listed above with why. Nothing was written. Look at them by hand; this command does not guess.',
        ],
        err,
      ),
    );
    return MERGE_EXIT.refused;
  }
  const {keeper, losers} = decision;

  for (const loser of losers) {
    const children = await listChildren(ctx, loser.id);
    if (!children.ok) {
      printErr(
        problemBlock(
          'could not list the children of a bead to merge away',
          [
            `${loser.id}: ${describeBdFailure(children.failure)}. Nothing was written.`,
          ],
          err,
        ),
      );
      return MERGE_EXIT.failed;
    }
    if (children.value.length > 0) {
      printErr(
        problemBlock(
          'refused: a bead to merge away has children',
          [
            `${loser.id} has ${children.value.length} child bead${children.value.length === 1 ? '' : 's'}: ${children.value
              .map(
                (child) =>
                  `${child.id} (${child.issue_type ?? 'UNKNOWN type'}, ${child.status ?? 'UNKNOWN status'})`,
              )
              .join(
                ', ',
              )}. Merging it away would strand them. Nothing was written.`,
          ],
          err,
        ),
      );
      return MERGE_EXIT.refused;
    }
  }

  const saveDir = mergedDuplicatesDir(env);
  printOut(
    spacedList([
      sectionHeader(`keeps ${keeper.id}`, {color: out.color, emoji: '🔑'}),
      wrapBody(`why: ${decision.why}`, out),
    ]),
  );
  for (const loser of losers) {
    printOut(
      loserPlanBlock(loser, keeper.id, sessionId, now, saveDir, dryRun, out),
    );
  }

  const yesCommand = `${mergeDuplicatesCommand(sessionId)} --yes`;
  if (dryRun) {
    printOut(commandBlock(yesCommand, out));
    return MERGE_EXIT.ok;
  }

  return await writeMerge({
    ctx,
    env,
    keeper,
    losers,
    now,
    options,
    owner,
    saveDir,
    sessionId,
    style: {err, out},
  });
}
