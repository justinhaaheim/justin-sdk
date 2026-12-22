/**
 * Does a question ask Justin to approve a change that already exists and can be
 * read (home-base-5igc3.127.3)? Then it must name the change, so that he can
 * look at it before he answers.
 *
 * `thread ask` calls this for every priority where
 * `componentConfig.thread.changeCheck.enabled` is on (ask.ts), and sends the
 * question back when it answers with a kind and `carriesChange` is false.
 * home-base `scripts/replay-change-check.ts` runs it over every question
 * already filed.
 *
 * PRECISION OVER RECALL (N2). A question it misses costs what it cost before;
 * one it sends back wrongly costs that session a retry. So it matches what the
 * question line ASKS TO DO (N1), never the flag `--approve` and never words
 * that merely appear, and every doubt answers null:
 *
 *   1. The asked verb must come right after a request for permission ("May I",
 *      "Should I", "OK to", "Approve") or open the sentence as a bare
 *      imperative. ask-permission-check.ts reads a question the same way, and
 *      its parts are used here.
 *   2. What is asked must be one of four things:
 *      - `merge`: merge or land a branch, a fix, a pull request, commits;
 *      - `wording`: put a rule, a skill or other text live, or approve one that
 *        is drafted;
 *      - `asDrafted`: ship or apply something "as drafted" or "as proposed";
 *      - `addText`: add lines that are written already to a file.
 *   3. Work that does not exist yet has nothing to show, so building, starting
 *      or running something never matches, whatever else the line says.
 *   4. A permission for every time ("without asking", "from now on"), a change
 *      that is not finished, a second choice ("or …") and "Which …" are null.
 *
 * The context lines can only make it null (N2).
 *
 * Pure: no I/O, no config, no throw.
 */

import type {AskForm} from './ask-format';

import {askChangesOf} from './ask-changes';
import {
  ADVERBS,
  askSentences,
  clauseStarts,
  LEAD_IN,
  offersAnotherChoice,
  TO_MAIN,
  WH_QUESTION,
} from './ask-permission-check';

/** What the question asks him to let through. */
export type ChangeAsk = 'addText' | 'asDrafted' | 'merge' | 'wording';

export interface ChangeCheckInput {
  /** The context lines, one bullet each. They can only make it answer null. */
  context: readonly string[];
  form: AskForm;
  /** The validated question line. */
  question: string;
}

/**
 * Whether a question names what he is to approve (N3): a change or a document
 * line in its context, or the one exact command of `--run`.
 */
export function carriesChange(ask: {
  context: readonly string[];
  run?: null | string;
}): boolean {
  return ask.run != null || askChangesOf(ask.context).entries.length > 0;
}

// ---------------------------------------------------------------------------
// 1. The words the four kinds are made of
// ---------------------------------------------------------------------------

/** One that exists: "the", "these", "today's". Never "a" or "some". */
const DEFINITE = String.raw`(?:the|this|these|that|those|my|our|your|its|both|all|[\w-]+['’]s)`;

/** Text that is written out, so that it can be read. */
const TEXT = String.raw`(?:wording|text|lines?|sentences?|paragraphs?|sections?|bullets?|rules?|skills?|instructions?|templates?|edits?|cuts?|claude\.md|readme|docs?|guides?)`;

/** Says that the text exists already. "new" says so only of the word "text". */
const WRITTEN = String.raw`(?:proposed|drafted|draft|suggested|attached|reworded|rewritten|revised|new (?=(?:[\w.-]+ )?(?:wording|text)\b))`;

/** Up to six words inside a noun phrase, on this side of any punctuation. */
const FEW = String.raw`(?:[\w'’./-]+ ){0,6}?`;

/** The way to what is asked: "leave this worktree to merge …". */
const ON_THE_WAY = String.raw`(?:leav(?:e|ing) (?:[\w'’-]+ ){0,3}worktree,? (?:to|and) )?`;

/**
 * A clause that asks for it: a request for permission or, where `imperative`
 * allows it, the bare verb. `verbs` is what may follow.
 */
function asked(verbs: string): {bare: RegExp; lead: RegExp} {
  const verb = `(?:the )?(?:${verbs})\\b(?<rest>.*)$`;
  return {
    bare: new RegExp(`^${verb}`, 'iu'),
    lead: new RegExp(`^(?:${LEAD_IN}) ${ADVERBS}${ON_THE_WAY}${verb}`, 'iu'),
  };
}

function restOf(
  verbs: {bare: RegExp; lead: RegExp},
  clause: string,
  imperative: boolean,
): null | string {
  const found =
    verbs.lead.exec(clause) ?? (imperative ? verbs.bare.exec(clause) : null);
  return found?.groups?.rest ?? null;
}

// ---------------------------------------------------------------------------
// 2. The four kinds
// ---------------------------------------------------------------------------

const MERGE = asked('merg(?:e|ing)|land(?:ing)?');

/** A bare "Merge …?" needs its object at once: "Merge conflict in …" is none. */
const OBJECT = new RegExp(
  String.raw`^ (?:of )?(?:${DEFINITE}|branch|step|[\w.]*[-/][\w./-]*)(?![\w-])`,
  'iu',
);

const CODE_CHANGE =
  /\b(?:branch(?:es)?|worktree|changes?(?! ?log)|fix(?:es)?|commits?|patch(?:es)?|diff|pull requests?|prs?)\b/iu;

/** "merge main into the branch": bringing main in, so nothing to approve. */
const MAIN_IN = /\b(?:main|master) (?:in|into)\b/iu;

/** "land it on a new branch": nothing reaches main. */
const OWN_BRANCH =
  /\b(?:in|on|onto|to|into|as) (?:an?|its own|another|separate) (?:[\w-]+ )?(?:branch|worktree|pull request|pr)\b/iu;

/** "merge finished branches": a kind of change, not one that can be shown. */
const ANY_CHANGE = new RegExp(
  String.raw`^ (?:(?!(?:${DEFINITE}|\d+|two|three|four|five) )[\w-]+ ){0,3}(?:branches|changes|fixes|commits|work|edits)\b`,
  'iu',
);

function asksToMerge(rest: string, bare: boolean): boolean {
  if (bare && !OBJECT.test(rest)) return false;
  if (MAIN_IN.test(rest) || OWN_BRANCH.test(rest) || ANY_CHANGE.test(rest)) {
    return false;
  }
  return TO_MAIN.test(rest) || CODE_CHANGE.test(rest);
}

/** "Can the lantern branch be merged?", "Is this fix ready to land?" */
const SUBJECT_FIRST = new RegExp(
  String.raw`^(?:can|may|is|are) (?<what>${DEFINITE} .*?) (?:(?:now |then )?(?:be (?:merged|landed|applied|put live)|land|go live|go into (?:main|master))|(?:ready|ok|okay|good|safe|clear) to (?:be merged|merge|land|go live))\b(?<rest>.*)$`,
  'iu',
);

/** "live" as the end of "put … live", never "the live site". */
const LIVE = String.raw`\blive(?=\s*(?:$|[?.,;:)])| (?:now|today|in|on|for|with|and|at|across|everywhere|to|from|before|after|as|so)\b)`;

const PUT = asked('put(?:ting)?|mak(?:e|ing)|tak(?:e|ing)|bring(?:ing)?');
const TEXT_LIVE = new RegExp(
  String.raw`^ ${DEFINITE} ${FEW}${TEXT}\b.*?${LIVE}`,
  'iu',
);

/** Text that is drafted, let into use. */
const USE = asked(
  'us(?:e|ing)|adopt(?:ing)?|apply(?:ing)?|publish(?:ing)?|ship(?:ping)?|commit(?:ting)?|install(?:ing)?|roll(?:ing)? out|merg(?:e|ing)|land(?:ing)?',
);
const DRAFTED_TEXT = new RegExp(
  String.raw`^ ${DEFINITE} ${FEW}${WRITTEN} ?${FEW}${TEXT}\b`,
  'iu',
);

/** "Approve the drafted wording?", "Approve this pull request?" */
const APPROVE = new RegExp(
  String.raw`^(?:(?:do|can|will) you )?(?:approve|accept|sign off on)(?: of)?(?<rest> .*)$`,
  'iu',
);
const SHOWN = new RegExp(
  String.raw`^ ${DEFINITE} ${FEW}(?:diff|patch|pull request|pr|edits)\b`,
  'iu',
);

const SHIP = asked(
  'ship(?:ping)?|apply(?:ing)?|land(?:ing)?|merg(?:e|ing)|publish(?:ing)?|commit(?:ting)?|adopt(?:ing)?|put(?:ting)?|install(?:ing)?|add(?:ing)?',
);
/** An edit is written out only when it is "drafted"; "proposed" may be an idea. */
const EDIT = asked(
  'chang(?:e|ing)|updat(?:e|ing)|edit(?:ing)?|replac(?:e|ing)|reword(?:ing)?|rewrit(?:e|ing)|trim(?:ming)?|cut(?:ting)?',
);
const AS_DRAFTED = /\bas (?:it is )?(?:drafted|written|attached)\b/iu;
const AS_PROPOSED = /\bas (?:proposed|suggested|shown)\b/iu;

const ADD = asked(
  'add(?:ing)?|insert(?:ing)?|append(?:ing)?|put(?:ting)?|writ(?:e|ing)',
);
const THESE_LINES = new RegExp(
  String.raw`^ (?:these|those|this) ${FEW}${TEXT}\b.* (?:to|in|into|under)\b`,
  'iu',
);

function changeOfClause(clause: string, imperative: boolean): ChangeAsk | null {
  const settled = (rest: null | string): rest is string =>
    rest != null && !offersAnotherChoice(rest);

  const merge = MERGE.lead.exec(clause)?.groups?.rest;
  const bareMerge = imperative
    ? MERGE.bare.exec(clause)?.groups?.rest
    : undefined;
  const toMerge = merge ?? bareMerge ?? null;
  if (settled(toMerge) && asksToMerge(toMerge, merge == null)) return 'merge';

  const first = SUBJECT_FIRST.exec(clause)?.groups;
  if (first?.what != null && settled(first.rest ?? '')) {
    if (CODE_CHANGE.test(first.what)) return 'merge';
    if (new RegExp(String.raw`\b${TEXT}$`, 'iu').test(first.what)) {
      return 'wording';
    }
  }

  const put = restOf(PUT, clause, imperative);
  if (settled(put) && TEXT_LIVE.test(put)) return 'wording';

  const add = restOf(ADD, clause, imperative);
  if (settled(add) && (DRAFTED_TEXT.test(add) || THESE_LINES.test(add))) {
    return 'addText';
  }

  const ship = restOf(SHIP, clause, imperative);
  if (settled(ship) && (AS_DRAFTED.test(ship) || AS_PROPOSED.test(ship))) {
    return 'asDrafted';
  }
  const edit = restOf(EDIT, clause, imperative);
  if (settled(edit) && AS_DRAFTED.test(edit)) return 'asDrafted';

  const use = restOf(USE, clause, imperative);
  if (settled(use) && DRAFTED_TEXT.test(use)) return 'wording';

  const approve = APPROVE.exec(clause)?.groups?.rest ?? null;
  if (settled(approve) && (DRAFTED_TEXT.test(approve) || SHOWN.test(approve))) {
    return 'wording';
  }
  return null;
}

// ---------------------------------------------------------------------------
// 4. What has nothing to show
// ---------------------------------------------------------------------------

/** In the question line: a permission for every time, not for one change. */
const EVERY_TIME =
  /\b(?:without asking|each time|every time|from now on|whenever|always|automatically|in (?:the )?future)\b/iu;

/** In any line: the change is not there yet, so nothing can be shown. */
const NOT_THERE_YET: readonly RegExp[] = [
  /\b(?:not|isn['’]t|aren['’]t|hasn['’]t|haven['’]t|nothing (?:is|has been)) (?:yet |been |fully )*(?:built|written|drafted|started|finished|made)\b/iu,
  /\b(?:once|when|after|as soon as) (?:it|they|that|this|i|the [\w-]+)(?: \w+)? (?:built|written|drafted|finished|done|ready|exists?|build|write|finish)\b/iu,
  /\b(?:no|nothing) (?:diff|text|code)?\s?(?:to show|exists?)\b/iu,
];

/**
 * What the question asks Justin to let through, or null when it asks anything
 * else, or when there is any doubt.
 */
export function changeAskedFor(input: ChangeCheckInput): ChangeAsk | null {
  // `do` is his own hands: he makes the change, so there is none to approve.
  if (input.form === 'do') return null;
  const {question} = input;
  if (EVERY_TIME.test(question)) return null;
  if (
    [question, ...input.context].some((line) =>
      NOT_THERE_YET.some((stop) => stop.test(line)),
    )
  ) {
    return null;
  }
  for (const sentence of askSentences(question)) {
    if (WH_QUESTION.test(sentence)) continue;
    for (const {at, imperative} of clauseStarts(sentence)) {
      const change = changeOfClause(sentence.slice(at), imperative);
      if (change != null) return change;
    }
  }
  return null;
}
