/**
 * Does a blocking question only ask Justin for permission to do something that
 * never needs it: merge, push, publish, or leave a worktree
 * (home-base-8etk4.1)?
 *
 * `thread ask` calls this for a P0 where
 * `componentConfig.thread.permissionCheck.enabled` is on (ask.ts), and refuses
 * the question when it answers with an action. home-base
 * `scripts/replay-ask-check.ts` runs it over every question already filed.
 *
 * PRECISION OVER RECALL (P1). A question it misses costs what it cost before;
 * one it refuses wrongly costs the session a retry with `--anyway`. So it
 * matches what the question line ASKS TO DO, never words that appear in it
 * (P3), and every doubt answers null:
 *
 *   1. Only the sentences that end in `?` are the ask, and every one of them
 *      must ask for an allowed action.
 *   2. In such a sentence the asked verb must come right after a request for
 *      permission ("May I", "Should I", "OK to", "Approve"), or open the
 *      sentence as a bare imperative with an object ("Publish the …?").
 *   3. The rest of the sentence must name what makes it code work: a branch or
 *      main for a merge, a git ref for a push, an update or a build for a
 *      publish, the worktree and what comes after it for leaving one. Moving
 *      the session back to the main checkout is leaving the worktree.
 *   4. A second choice ("or …") passes only when it is to wait or to test
 *      first, which is still the same permission.
 *   5. Anything that must stay a stop makes it null: destroying or rewriting,
 *      skipping a check, spending, other people and their repos, a public
 *      audience, private content, a second action joined on, a step that the
 *      sandbox, a tool or a permission check refused.
 *
 * The context lines can only make it null (P3), so a session that says why the
 * case differs is heard.
 *
 * NOT MATCHED ON PURPOSE: "release", "ship", "land", "deploy" and "install".
 * No past blocking question needed them, and "release" also names the step
 * that a waived check guards.
 *
 * Pure, and free of imports but one type: no I/O, no config, no throw.
 *
 * ask-change-check.ts reads a question the same way (home-base-5igc3.127.3), so
 * the exported parts below serve both: a change to one moves both checks, and
 * both replays have to be run after it.
 */

import type {AskForm} from './ask-format';

/** What the question asks permission for. */
export type PermissionAction = 'leaveWorktree' | 'merge' | 'publish' | 'push';

export interface PermissionCheckInput {
  /** The context lines, one bullet each. They can only make it answer null. */
  context: readonly string[];
  form: AskForm;
  /** 0 to 4. Only a P0 stops its session, so any other priority answers null. */
  priority: number;
  /** The validated question line. */
  question: string;
}

// ---------------------------------------------------------------------------
// 2. The asked verb
// ---------------------------------------------------------------------------

/** A request for permission in the first person, up to the asked verb. */
export const LEAD_IN = [
  String.raw`(?:may|can|could|shall|should) i`,
  String.raw`(?:(?:do|would) you )?(?:want|like) me to`,
  String.raw`(?:(?:is it|is this|are you|would it be) )?(?:ok|okay|fine|all right|alright) (?:for me to|with me|if i|to)`,
  String.raw`(?:am i )?(?:allowed|cleared|clear|good|free) to`,
  String.raw`(?:(?:do|may|can) i have )?(?:your )?(?:permission|approval|go-ahead) to`,
  String.raw`(?:do you )?approve(?: of)?(?: me)?`,
  String.raw`ready (?:for me )?to`,
].join('|');

export const ADVERBS = String.raw`(?:(?:now|also|just|please|then|finally|go ahead and) )*`;

const VERB = String.raw`(?<verb>merg(?:e|ing)|push(?:ing)?|publish(?:ing)?|leav(?:e|ing)|exit(?:ing)?)`;

/** A clause that asks for permission. "the" is for "Approve the merge of …". */
const ASKED = new RegExp(
  String.raw`^(?<lead>${LEAD_IN}) ${ADVERBS}(?:the )?${VERB}\b(?<rest>.*)$`,
  'iu',
);

/**
 * A bare imperative ("Publish the update …?"). Its object must follow at once,
 * so "Merge conflict in …", "Push notifications …" and "Publish date …" are
 * never read as verbs.
 */
const IMPERATIVE = new RegExp(
  String.raw`^${VERB}(?<rest> (?:the|this|these|that|those|it|them|all|both|my|our|your|its|a|an|one|now|to|branch|step|version|v?\d[\w.]*|[\w.]*[-/][\w./-]*)(?![\w-]).*)$`,
  'iu',
);

/** "Which …", "How …": Justin is asked to choose or explain, not to permit. */
export const WH_QUESTION = /^(?:which|what|how|where|who|why)\b/iu;

function actionOfVerb(verb: string): PermissionAction {
  const stem = verb.toLowerCase();
  if (stem.startsWith('merg')) return 'merge';
  if (stem.startsWith('push')) return 'push';
  if (stem.startsWith('publish')) return 'publish';
  return 'leaveWorktree';
}

// ---------------------------------------------------------------------------
// 3. What makes it code work
// ---------------------------------------------------------------------------

/** "into main", "to home-base main": main as a branch, never "the main list". */
export const TO_MAIN =
  /\b(?:in|on|to|into|onto) (?:[\w'’./-]+ ){0,2}(?:main|master)\b(?=\s*(?:$|[?.,;:)"'’])| (?:now|and|by|so|then|today|tonight|yet|before|after|as|with|first|while|or|checkout|branch|for|this|once|when|at|from|through|using|again)\b)/iu;

const BRANCH = /\b(?:branch(?:es)?|worktree)\b/iu;

const GIT_REF =
  /\b(?:commits?|branch(?:es)?|main|master|origin|remote|github|tags?)\b/iu;

/** An over-the-air update or his own device: a push there is a publish. */
const OWN_DEVICE =
  /\b(?:over-the-air|ota)\b|\bto (?:your|the|my) (?:[\w-]+ ){0,2}(?:phone|iphone|ipad|watch|device|app)\b/iu;

const RELEASE_OBJECT =
  /\b(?:updates?|builds?|sdk|package|version|(?<!press )release)\b|\bv?\d+\.\d+/iu;

/**
 * "leave this session's worktree to merge …". "Leave the worktree in place"
 * and "Leave the old worktree for later" mean keeping it, so the words up to
 * the worktree and the words after it are both held to a list.
 */
const LEAVE_WORKTREE =
  /^ (?:(?:this|the|my|our|its|current|own|isolated|git|session['’]s|session) )*worktree(?<after>.*)$/iu;

const LEAVE_TO_FINISH =
  /^,? (?:now )?(?:to|and|so(?: that)? i can) (?:then )?(?:merge|push|publish|land|finish)\b/iu;

const LEAVE_BARE = /^(?: now| please)?\s*[?.]*$/iu;

/**
 * "move the session back to the main checkout": leaving the worktree, without
 * naming it (home-base-8etk4.4 H8). Only the session itself may be what moves,
 * so files or changes taken there never match, and the words after the
 * checkout are held to the same two lists as after the worktree.
 */
const BACK_TO_MAIN_CHECKOUT = new RegExp(
  String.raw`^(?:(?<lead>${LEAD_IN}) ${ADVERBS})?(?:mov(?:e|ing)|switch(?:ing)?|return(?:ing)?|go(?:ing)?)(?: (?:this|the|my|our) session)?(?: back)? to (?:the|your) (?:main|primary) checkout(?<after>.*)$`,
  'iu',
);

function isCodeWork(input: {
  action: PermissionAction;
  imperative: boolean;
  lead: string;
  rest: string;
}): PermissionAction | null {
  const {rest} = input;
  switch (input.action) {
    case 'merge':
      return TO_MAIN.test(rest) || BRANCH.test(rest) ? 'merge' : null;
    case 'push':
      if (/^ (?:push )?notifications?\b/iu.test(rest)) return null;
      if (OWN_DEVICE.test(rest)) return 'publish';
      return GIT_REF.test(rest) ? 'push' : null;
    case 'publish':
      return OWN_DEVICE.test(rest) || RELEASE_OBJECT.test(rest)
        ? 'publish'
        : null;
    case 'leaveWorktree': {
      const after = LEAVE_WORKTREE.exec(rest)?.groups?.after;
      if (after == null) return null;
      if (LEAVE_TO_FINISH.test(after)) return 'leaveWorktree';
      // "Should I leave the worktree?" can mean keeping it; "May I" cannot.
      const permits = !input.imperative && !/^should i$/iu.test(input.lead);
      return permits && LEAVE_BARE.test(after) ? 'leaveWorktree' : null;
    }
  }
}

// ---------------------------------------------------------------------------
// 4. A second choice
// ---------------------------------------------------------------------------

/** After "or": waiting, or testing first. Anything else is a real choice. */
const WAIT_OR_TEST =
  /^(?:(?:should|shall|do) i |do you want me to |would you rather i )?(?:wait|hold|test|try|check|verify|keep (?:it|them) (?:on|in)|leave (?:it|them) (?:on|in)|not\b|later\b)/iu;

export function offersAnotherChoice(rest: string): boolean {
  return rest
    .split(/\bor\b/iu)
    .slice(1)
    .some((choice) => !WAIT_OR_TEST.test(choice.trim()));
}

// ---------------------------------------------------------------------------
// 5. What must stay a stop
// ---------------------------------------------------------------------------

/** Anywhere in the question line. */
const QUESTION_STOPS: readonly RegExp[] = [
  // Destroys or rewrites.
  /\b(?:delet|remov|drop|discard|overwrit|eras|wip(?:e|ing)|rewrit|reset|revert|squash|rebas|forc)\w*/iu,
  // Skips a check, or says the work is not ready.
  /\b(?:without|skip\w*|waiv\w*|bypass\w*|despite|even though|although|untested|unreviewed|unverified|unfinished|fail\w*|broken|red)\b/iu,
  /\bnot (?:yet |been |fully )*(?:tested|reviewed|verified|finished|done)\b/iu,
  // Spends.
  /\$\s?\d|\b(?:costs?|pay|paid|paying|spend\w*|buy\w*|purchas\w*|credits?|quota)\b/iu,
  // Other people, their repos, or a review that is his.
  /\b(?:forks?|upstream|pull requests?|prs?|someone|everyone|anyone|people|team|customers?|clients?|public\w*)\b/iu,
  // Private content.
  /\b(?:private|personal|secrets?|passwords?|credentials?)\b/iu,
  // His own hands.
  /\b(?:yourself|by hand)\b/iu,
];

/** A second action joined on, which needs its own answer. */
const JOINED_ACTION =
  /(?:\b(?:and|then)|[,&+]) (?:(?:then|also|to|i) )*(?:send|email|message|text|post|submit|install|restart|reboot|run|start|stop|turn|switch|enable|disable|activate|migrate|sweep|close|archive|cancel|order|sign|upgrade|change|edit)\b/iu;

/** A publish that other people would see. */
const PUBLIC_AUDIENCE =
  /\b(?:app store|play store|testflight|production|npm|web ?sites?|sites?|blog|articles?|posts?|pages?|gists?|videos?|newsletter|marketplace|store)\b/iu;

/** In the question line or any context line. */
const REASONS_TO_STOP: readonly RegExp[] = [
  /\bforce[- ]push\w*|--force\b/iu,
  /\brewrit\w+ (?:\w+ )?history\b/iu,
  // Justin said not to.
  /\byou (?:said|asked|told|wanted)\b[^.?!]{0,80}\b(?:not to|never to|don['’]t|do not|to wait|to hold)\b/iu,
  /\b(?:do not|don['’]t|not to) (?:merge|push|publish|leave)\b/iu,
  // Another session's work would be touched.
  /(?<!\b(?:no|nothing|without|zero) )\buncommitted\b/iu,
  // The work is not ready.
  /\btests? (?:(?:are|is|still|now|have|has|also) )*(?:fail|fails|failed|failing)\b|\bfailing tests?\b/iu,
  /\b(?:tests?|checks?|signal) (?:is|are) (?:still )?(?:red|broken)\b/iu,
  // It costs money, or a person must look first.
  /\$\s?\d/u,
  /\bfor (?:you|your) (?:to )?review\b/iu,
  // The sandbox, a tool or a permission check refused the step: the session is
  // stopped by something it may not route around, not by a missing yes. The
  // worktree guard is left out by name ("guard"): its refusal is what leaving
  // the worktree settles.
  /\b(?:outside|without) the (?:[\w-]+ ){0,2}sandbox\b/iu,
  /\b(?:sandbox|auto[- ]mode|(?:permission|safety|security) (?:check|rule|system)s?|classifier|hook|tool)\b[^.?!]{0,80}\b(?:refus\w*|block(?:s|ed)|den(?:y|ies|ied))\b/iu,
  /\b(?:refused|blocked|denied) by (?:[\w-]+ ){0,4}(?:sandbox|auto[- ]mode|check|rule|classifier|hook|tool)\b/iu,
  /\bfail(?:s|ed)? (?:in|inside|under) the (?:[\w-]+ ){0,2}sandbox\b/iu,
];

const PUBLIC_RELEASE = /\b(?:app store|testflight|play store)\b/iu;

// ---------------------------------------------------------------------------
// The ask
// ---------------------------------------------------------------------------

/** The sentences that ask: those ending in `?`, else the first one. */
export function askSentences(question: string): string[] {
  const all = question
    .split(/(?<=[.?!])\s+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
  const asked = all.filter((sentence) => /\?["'’)\]]*$/u.test(sentence));
  return asked.length > 0 ? asked : all.slice(0, 1);
}

/**
 * Where a clause can start: the sentence, and after `: `, `; `, `, ` or a dash.
 * A bare imperative counts only at the start and after `: `, because after a
 * comma it is one of several things in a list.
 */
export function clauseStarts(
  sentence: string,
): {at: number; imperative: boolean}[] {
  const starts = [{at: 0, imperative: true}];
  for (const mark of sentence.matchAll(/(?<mark>[:;,]| [—–-]) /gu)) {
    starts.push({
      at: mark.index + mark[0].length,
      imperative: mark.groups?.mark === ':',
    });
  }
  return starts;
}

function actionOfSentence(sentence: string): PermissionAction | null {
  if (WH_QUESTION.test(sentence)) return null;
  for (const start of clauseStarts(sentence)) {
    const clause = sentence.slice(start.at);
    const back = BACK_TO_MAIN_CHECKOUT.exec(clause)?.groups;
    if (back?.after != null && (back.lead != null || start.imperative)) {
      const {after} = back;
      if (offersAnotherChoice(after) || JOINED_ACTION.test(after)) return null;
      return LEAVE_TO_FINISH.test(after) || LEAVE_BARE.test(after)
        ? 'leaveWorktree'
        : null;
    }
    const asked = ASKED.exec(clause)?.groups;
    const bare = start.imperative ? IMPERATIVE.exec(clause)?.groups : undefined;
    const found = asked ?? bare;
    if (found?.verb == null || found.rest == null) continue;
    const {rest, verb} = found;
    if (offersAnotherChoice(rest) || JOINED_ACTION.test(rest)) return null;
    const action = isCodeWork({
      action: actionOfVerb(verb),
      imperative: asked == null,
      lead: found.lead ?? '',
      rest,
    });
    if (action === 'publish' && PUBLIC_AUDIENCE.test(rest)) return null;
    return action;
  }
  return null;
}

/**
 * The allowed action this question asks permission for, or null when it asks
 * anything else, or when there is any doubt.
 */
export function permissionAskedFor(
  input: PermissionCheckInput,
): PermissionAction | null {
  // `do` is his own hands: never a request for permission.
  if (input.priority !== 0 || input.form === 'do') return null;
  const {question} = input;
  if (QUESTION_STOPS.some((stop) => stop.test(question))) return null;

  const [first, ...rest] = askSentences(question).map(actionOfSentence);
  if (first == null || rest.some((action) => action == null)) return null;

  const everyLine = [question, ...input.context];
  if (
    everyLine.some((line) => REASONS_TO_STOP.some((stop) => stop.test(line)))
  ) {
    return null;
  }
  if (
    first === 'publish' &&
    everyLine.some((line) => PUBLIC_RELEASE.test(line))
  ) {
    return null;
  }
  return first;
}
