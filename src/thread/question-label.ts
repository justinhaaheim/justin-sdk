/**
 * `thread label add|remove <question id> <label> [--dry-run] [--json]`
 * (home-base-qzftf.4, the SDK half of Justin's answer A4 on epic
 * home-base-qzftf: "it should be kept in the beads db"): one of Justin's
 * labels on a QUESTION bead, at its source, in any repo.
 *
 * WHERE THE QUESTION IS. `findQuestionAtSource` below: a `Q<n>` (or the older
 * `BD<n>`) is looked up by its `qid:` label in every known export, as
 * `thread answer --relay` does; a bead id, and the bead a `Q<n>` named, is
 * found in its source database by the relay's own lookup, `locateRelaySource`
 * (question-relay.ts, imported unchanged). The question is then read again at
 * its source, last thing before the write. `thread item archive` (item-archive.ts)
 * uses the same lookup.
 *
 * THE LABEL is stored the way stars are stored on session beads:
 * `mark:<code points>` (session-flags.ts `encodeFlag`, reused, not copied). So
 * a label is ONE emoji: br takes only letters, digits, `-`, `_` and `:` in a
 * label, and `encodeFlag` refuses anything that is not one emoji. 📋 and 📋️
 * are one label, `mark:1f4cb`.
 *
 * THE WRITE is `brUpdate --add-label` / `--remove-label` on that database,
 * with br run from that checkout, so mise picks the br that repo pins. A label
 * that is already there (add) or already absent (remove) is a success that
 * writes nothing and says so. A dry run does every read above and stops before
 * the write: no br write of any kind.
 *
 * Exit: 0 written, nothing to change, or a clean dry run · 1 refused or not
 * written (why is printed) · 2 usage (a label that is not one emoji).
 */

import type {BrIssue} from '../beads/br';
import type {EnvLike} from './paths';

import {brShow, brUpdate, describeBrFailed} from '../beads/br';
import {writeStdout} from '../write-stdout';
import {QUESTION_BEAD_TYPE} from './ask-format';
import {
  EXPORT_MAY_TRAIL,
  locatedWords,
  locateQuestionId,
} from './question-id-locate';
import {
  listPositionRefusal,
  parseShortId,
  questionIdOf,
  shortIdText,
} from './question-ids';
import {locateRelaySource} from './question-relay';
import {decodeFlagLabel, encodeFlag} from './session-flags';

// ---------------------------------------------------------------------------
// The lookup, shared with item-archive.ts
// ---------------------------------------------------------------------------

/** What a lookup established before it stopped; null is "not established". */
export interface QuestionKnown {
  database: null | string;
  questionBead: null | string;
  repo: null | string;
  shownId: null | string;
  title: null | string;
}

export type QuestionAtSource =
  | {
      /** The source database. */
      database: string;
      /** The fresh read at the source, the last read before any write. */
      issue: BrIssue;
      kind: 'found';
      known: QuestionKnown;
      repo: string;
    }
  | {exitCode: 1 | 2; kind: 'refused'; known: QuestionKnown; reason: string};

function shownIdOf(labels: readonly string[]): null | string {
  const read = questionIdOf(labels);
  return read.kind === 'one' ? shortIdText(read.number) : null;
}

/**
 * The one question bead `typed` (a `Q<n>`, a `BD<n>` or a bead id) names, read
 * fresh at its source database, or why not. Refuses a list position (`Q7`), a
 * `Q<n>` that no question or two questions hold, a bead the relay lookup
 * cannot place, a bead that is not a question, a deleted one, and one that no
 * longer holds the `Q<n>` that was typed. Writes nothing; never throws on a br
 * failure (critical rule 7: a read that failed is never "not there").
 */
export function findQuestionAtSource(
  typed: string,
  env: EnvLike,
): QuestionAtSource {
  const known: QuestionKnown = {
    database: null,
    questionBead: null,
    repo: null,
    shownId: null,
    title: null,
  };
  const refused = (reason: string, exitCode: 1 | 2 = 1): QuestionAtSource => ({
    exitCode,
    kind: 'refused',
    known: {...known},
    reason,
  });
  const text = typed.trim();
  if (text === '') return refused('name a question: its Q id or bead id', 2);
  const short = parseShortId(text);
  if (short?.kind === 'listPosition') {
    return refused(listPositionRefusal(short.text));
  }
  let id = text;
  if (short != null) {
    // The relay's own rule (question-relay.ts beadOfShortId): only the D2
    // form counts, exactly one question must hold it, and every export must
    // have been read.
    let located: ReturnType<typeof locateQuestionId>;
    try {
      located = locateQuestionId({env, number: short.number});
    } catch (error) {
      return refused(
        `where ${short.text} lives could not be looked up: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (located.problems.length > 0) {
      return refused(
        `${short.text} could not be looked up in every repo, so a second question may hold it: ${located.problems.join('; ')}. Name it by its bead id`,
      );
    }
    const machine = located.found.filter((entry) => entry.form === 'machine');
    const [only] = machine;
    if (only == null || machine.length > 1) {
      return refused(
        machine.length > 1
          ? `${short.text} is held by ${machine.length} questions: ${machine.map(locatedWords).join('; ')}. Name it by its bead id`
          : `no question in any known repo's export holds ${short.text}. ${EXPORT_MAY_TRAIL} Name it by its bead id`,
      );
    }
    id = only.id;
  }
  known.questionBead = id;
  const source = locateRelaySource(id, env);
  if (source.kind === 'refused') return refused(source.reason);
  known.database = source.candidate.db;
  known.repo = source.candidate.repo;
  const fresh = brShow({db: source.candidate.db, env}, id);
  if (fresh.kind === 'failed') {
    return refused(
      `${id} could not be read again in ${source.candidate.db}: ${describeBrFailed(fresh)}`,
    );
  }
  if (fresh.kind === 'notFound') {
    return refused(`${id} is no longer in ${source.candidate.db}`);
  }
  const {issue} = fresh;
  known.shownId = shownIdOf(issue.labels);
  known.title = issue.title;
  if (issue.issueType !== QUESTION_BEAD_TYPE) {
    return refused(`${id} is a ${issue.issueType}, not a question`);
  }
  if (issue.status === 'tombstone') {
    return refused(`${id} is deleted at its source (tombstone)`);
  }
  if (short != null && known.shownId !== shortIdText(short.number)) {
    return refused(
      `${id} no longer holds ${short.text} in ${source.candidate.db}, though its export did`,
    );
  }
  return {
    database: source.candidate.db,
    issue,
    kind: 'found',
    known: {...known},
    repo: source.candidate.repo,
  };
}

// ---------------------------------------------------------------------------
// thread label
// ---------------------------------------------------------------------------

export type LabelOp = 'add' | 'remove';

export interface LabelOptions {
  dryRun: boolean;
  env: EnvLike;
  label: string;
  op: LabelOp;
  question: string;
}

/** `thread label --json`: always these keys; null is "not established". */
export interface LabelJson {
  database: null | string;
  /** The stored label (`mark:1f4cb`); null when the label was refused. */
  label: null | string;
  /** The question's labels after the write, or as they are (dry run, no-op, refusal). */
  labels: null | string[];
  questionBead: null | string;
  /** Why nothing was written: a refusal, or a label already there / absent. Null otherwise. */
  reason: null | string;
  refused: boolean;
  repo: null | string;
  shownId: null | string;
  title: null | string;
  written: boolean;
}

export interface LabelOutcome {
  exitCode: 0 | 1 | 2;
  json: LabelJson;
  lines: string[];
}

function sorted(labels: readonly string[]): string[] {
  return [...labels].sort();
}

/** One `thread label` run. Writes only when it says `written`. */
export function labelQuestion(options: LabelOptions): LabelOutcome {
  const {dryRun, env, op} = options;
  const encoded = encodeFlag(options.label);
  const base: LabelJson = {
    database: null,
    label: null,
    labels: null,
    questionBead: null,
    reason: null,
    refused: false,
    repo: null,
    shownId: null,
    title: null,
    written: false,
  };
  if (encoded.kind === 'refused') {
    const reason = `${encoded.reason}: a label on a question is one emoji, stored as mark:<code points>. Nothing was written.`;
    return {
      exitCode: 2,
      json: {...base, reason, refused: true},
      lines: [`thread label: ${reason}`],
    };
  }
  const label = encoded.label;
  const found = findQuestionAtSource(options.question, env);
  if (found.kind === 'refused') {
    const reason = `${found.reason}. Nothing was written.`;
    return {
      exitCode: found.exitCode,
      json: {...base, ...found.known, label, reason, refused: true},
      lines: [`thread label: ${reason}`],
    };
  }
  const {issue} = found;
  const has = issue.labels.includes(label);
  const emoji = decodeFlagLabel(label);
  const shown = emoji.kind === 'flag' ? emoji.emoji : label;
  const who = `${issue.id}${found.known.shownId == null ? '' : ` [${found.known.shownId}]`}`;
  const json: LabelJson = {
    ...base,
    ...found.known,
    label,
    labels: sorted(issue.labels),
  };
  if ((op === 'add') === has) {
    const reason = `${who} ${has ? 'already carries' : 'does not carry'} ${shown} (${label}); nothing was written`;
    return {exitCode: 0, json: {...json, reason}, lines: [`${reason}.`]};
  }
  const where = [
    `  Question: ${who} ${issue.title}`,
    `  Repo:     ${found.repo} (${found.database})`,
  ];
  if (dryRun) {
    return {
      exitCode: 0,
      json,
      lines: [
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
        `  ${op === 'add' ? 'Add' : 'Remove'}:      ${shown} (${label})`,
        ...where,
      ],
    };
  }
  const written = brUpdate(
    {db: found.database, env},
    issue.id,
    op === 'add' ? {addLabels: [label]} : {removeLabels: [label]},
  );
  if (written.kind === 'failed') {
    const reason = `${issue.id} was NOT labelled in ${found.repo} (${found.database}): ${describeBrFailed(written)}`;
    return {
      exitCode: 1,
      json: {...json, reason, refused: true},
      lines: [`thread label: ${reason}`],
    };
  }
  // br exited 0 on exactly this one change, so the labels now are the fresh
  // read's with it applied.
  const after =
    op === 'add'
      ? [...issue.labels, label]
      : issue.labels.filter((each) => each !== label);
  return {
    exitCode: 0,
    json: {...json, labels: sorted(after), written: true},
    lines: [
      `✓ ${op === 'add' ? 'Labelled' : 'Unlabelled'} ${shown} (${label}) at its source`,
      ...where,
    ],
  };
}

/** The CLI half: print the lines (or one JSON object) and return the exit code. */
export async function runThreadLabel(
  options: LabelOptions & {json: boolean},
): Promise<number> {
  const outcome = labelQuestion(options);
  if (options.json) {
    await writeStdout(`${JSON.stringify(outcome.json, null, 2)}\n`);
  } else if (outcome.json.refused) {
    console.error(outcome.lines.join('\n'));
  } else {
    await writeStdout(`${outcome.lines.join('\n')}\n`);
  }
  return outcome.exitCode;
}
