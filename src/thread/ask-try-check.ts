/**
 * Does a blocking question only ask Justin to try, test or judge finished work
 * (home-base-5igc3.139.1)? Trying it never blocks: the work ships, the report
 * says what to try, and a fault he finds is fixed afterwards.
 *
 * `thread ask` calls this for a P0 where
 * `componentConfig.thread.tryCheck.enabled` is on (ask.ts), and refuses the
 * question when it answers with a kind. home-base `scripts/replay-try-check.ts`
 * runs it over every question already filed.
 *
 * Apart from ask-permission-check.ts on purpose (T1): that one answers null for
 * form `do`, and most of these questions are `do`.
 *
 * PRECISION OVER RECALL (T3). A question it misses costs what it cost before;
 * one it refuses wrongly costs the session a retry with `--anyway`. So it reads
 * what the question line ASKS, and every doubt answers null:
 *
 *   1. The line must OPEN with the ask, after at most a place ("On your
 *      iPhone, …"). A second sentence may only ask how it went.
 *   2. The ask must be one of four things (T4):
 *      - try or test it;
 *      - turn it on and test it;
 *      - open, install, reopen, read or check it, AND say how it went;
 *      - "Does the new … work?"
 *   3. What he tries must be something a session makes: an app, a button, a
 *      report. "Try the new cable" and "Check the router" are not that, and the
 *      line must say that it is there to be tried: it is new or fixed, it is a
 *      preview or a build, or it goes on his own device.
 *   4. Anything that must stay a stop makes it null (T5): a sign-in, an account
 *      or a permission; creating, deleting, restoring, moving, paying; set-up;
 *      merging and publishing; a command to run; a choice; a second action
 *      joined on; "so I can …", which says that later work needs the result.
 *
 * The context lines can only make it null (T3): a sign-in, a permission prompt,
 * a Mac that must be unlocked, private data, "only you may".
 *
 * Pure: no I/O, no config, no throw.
 */

import type {AskForm} from './ask-format';

/** Which of the four things it asks. */
export type TryAsk = 'howItWent' | 'try' | 'turnOnAndTest' | 'works';

export interface TryCheckInput {
  /** The context lines, one bullet each. They can only make it answer null. */
  context: readonly string[];
  form: AskForm;
  /** How many options it has. With any, it is a choice: null. */
  options: number;
  /** 0 to 4. Only a P0 stops its session, so any other priority answers null. */
  priority: number;
  /** The validated question line. */
  question: string;
}

// ---------------------------------------------------------------------------
// 3. What he tries
// ---------------------------------------------------------------------------

/** Something a session makes. Never hardware, a service or a document of his. */
const THING = String.raw`(?:apps?|actions?|buttons?|commands?|shortcuts?|screens?|pages?|views?|menus?|widgets?|modes?|features?|toggles?|grids?|exports?|search|layouts?|designs?|themes?|players?|editors?|pickers?|filters?|sliders?|panels?|sidebars?|dashboards?|reports?|status ?lines?|notifications?|alerts?|mods?|skills?|hooks?|tools?|extensions?|bookmarklets?|web ?sites?|prototypes?|previews?|builds?|updates?|fix(?:es)?)`;

const NEW = String.raw`(?:new|newest|fixed|rebuilt|redesigned|reworked)`;

/** Up to five words inside a noun phrase, on this side of any punctuation. */
const FEW = String.raw`(?:[\w'’./-]+ ){0,5}?`;

const A_THING = new RegExp(String.raw`\b${THING}\b`, 'iu');

/** It says of itself that it is there to be tried. */
const FINISHED = new RegExp(
  String.raw`\b(?:${NEW} ${FEW}${THING}|previews?|prototypes?|(?:test |dev |preview )?builds?|mods?|status reports?|install link)\b`,
  'iu',
);

const ON_HIS_DEVICE =
  /\bon (?:your|both|the) (?:[\w-]+ ){0,3}(?:iphones?|phones?|ipads?|watch|mac|macbook|apple tv|devices?)\b/iu;

// ---------------------------------------------------------------------------
// 2. The four things
// ---------------------------------------------------------------------------

/** "On your iPhone, …", "At the Mac: …": where, before the ask itself. */
const PLACE = /^(?:on|at|in) (?:your|the|both) [^,:.?!]{1,40}[,:] /iu;

const TRY =
  /^(?:please )?(?:try|test)(?: out)? (?<what>(?:the|this|these|both|our) .+)$/iu;

const TURN_ON =
  /^(?:please )?(?:turn|switch) on (?<what>.+?),? (?:and|then|and then) (?:try|test) (?:it|them|the)\b(?<rest>.*)$/iu;

const IN_SETTINGS = /\bin (?:[\w'’-]+ ){0,3}settings\b/iu;

const LOOK =
  /^(?:please )?(?:re-?open|open|install|read|check|look at) (?<what>.+)$/iu;

/** "Install the build and try …": the trying is what the install is for. */
const THEN_TRY = /\b(?:and|then) (?:then )?(?:try|test) (?!to\b)/iu;

const WORKS = new RegExp(
  String.raw`^(?:do|does|is|are) (?:the|this|these|both) (?<what>${NEW} .*?) (?:work|works|working|open|load|start|play)\b`,
  'iu',
);

const DOES = String.raw`(?:still |now |all |really )*(?:work|open|load|start|launch|respond|show|play|look|read|feel|sound|install|appear|arrive|repeat|crash|freeze|scroll|behave)(?:s|es|ed|ing)?`;

const IS = String.raw`(?:still |now |all |really )*(?:whole|readable|legible|right|ok|okay|good|fine|correct|complete|clear|usable|smooth|working|easy|what you (?:wanted|asked for|meant))`;

const IT = String.raw`(?:it|they|this|these|everything|both)`;

/** He is asked to say how it went, never to look a fact up for the session. */
const HOW_IT_WENT = new RegExp(
  [
    // "tell me what happened", "say how it went", "tell me it worked".
    String.raw`\b(?:tell me|say|report|let me know|confirm|see) (?:(?:what|how) (?:happen(?:s|ed)|(?:it|they) (?:went|goes|works?|looks?|feels?|reads?|sounds?)|you (?:think|like) (?:of )?(?:it|them))|(?:that |whether |if )?${IT} (?:${DOES}|(?:is|are) ${IS}))\b`,
    // "does it open?", "is it whole?", "did it start responding?"
    String.raw`(?:^|[:,;.?!] |\band )(?:(?:does|do|did) ${IT} ${DOES}|(?:is|are) ${IT} ${IS})\b`,
  ].join('|'),
  'iu',
);

/** A whole second sentence that asks how it went, about a named thing too. */
const ASKS_HOW = new RegExp(
  String.raw`^(?:(?:does|do|did) (?:${IT}|.{1,60}?) ${DOES}\b|(?:is|are) ${IT} ${IS}\b).*\?["'’)\]]*$`,
  'iu',
);

// ---------------------------------------------------------------------------
// 4. What must stay a stop
// ---------------------------------------------------------------------------

/** In the question line or in any context line. */
const STOPS_ANYWHERE: readonly RegExp[] = [
  // A password, or a sign-in that is a step. "If the page asks you to sign in"
  // is no step: `SIGN_IN_IF_ASKED` goes out of a context line first.
  /\b(?:sign|signing|signed|log|logging|logged)[- ]?in(?:to)?\b|\blogins?\b/iu,
  /\b(?:passwords?|passcodes?|passkeys?|credentials?|face id|touch id)\b/iu,
  // A permission that only he can give.
  /\balways allow\b|\b(?:click|tap|press|choose|clicking|tapping) ["'“‘`]?allow\b/iu,
  /\ballow (?:any|the|each|every|both|all|it|them|access)\b/iu,
  /\bpermissions?\b|\bmacos (?:[\w-]+ )?prompts?\b/iu,
  /\bunlock\w*/iu,
  /\bonly you (?:may|are allowed)\b/iu,
  // A step that a tool or a check refused to the session.
  /\b(?:sandbox|classifier|auto[- ]mode|safety check)\b[^.?!]{0,80}\b(?:refus\w*|block(?:s|ed)|den(?:y|ies|ied)|not let)\b/iu,
  /\b(?:refused|blocked|denied) by\b/iu,
  // His own data.
  /\b(?:private|personal|confidential|secrets?|medical|bank(?:ing)?|taxes|legal)\b/iu,
  /\breal (?:[\w-]+ ){0,2}(?:data|photos?|files?|library|archive|database|accounts?|mail|messages?|calendar|money)\b/iu,
];

/** In the question line only. */
const QUESTION_STOPS: readonly RegExp[] = [
  /\baccounts?\b|\b(?:approv|authori[sz]|grant|accept|agree)\w*|\btrust\b/iu,
  // Creates, destroys, restores, moves.
  /\b(?:creat|delet|restor|remov|eras|overwrit|uninstall|reset)\w*/iu,
  /\bclear(?:ing)? (?:the|your|all|out|its|this|that|these|those|any|old)\b/iu,
  /\bback(?:ing)?[- ]?ups?\b|\b(?:mov|wip)(?:e|ing)\b/iu,
  // Spends.
  /\$\s?\d|\b(?:pay|paying|buy|buying|purchas\w*|order|subscrib\w*)\b/iu,
  // Set-up.
  /\bset(?:ting)?[- ]?up\b|\b(?:enabl|disabl|configur)\w*|\bchang(?:e|ing)\b/iu,
  // Apple's software and settings: his Mac or phone is set up, nothing is tried.
  /\b(?:ios|ipados|macos|watchos|tvos|xcode|developer mode|low power mode|bluetooth|wi-?fi)\b/iu,
  // What other people see.
  /\b(?:app store|testflight)\b/iu,
  // Merging and publishing are the permission check's business.
  /\b(?:merg|publish|deploy)\w*|\bpush (?:it|the|to|them|this)\b/iu,
  // A command, or anything else that he is asked to run.
  /\b(?:re-?)?run(?:s|ning)?\b|\bterminal\b/iu,
  // A choice, or an answer that decides something.
  /\bor\b(?! not\b)/iu,
  /\b(?:which|choose|pick|decide|prefer|should|instead|rather)\b|\bwhether to\b/iu,
  // Later work needs the result.
  /\bso (?!far\b)/iu,
  /\b(?:and|then|before|until|once|when|after|while) (?:i|we)\b|\bi (?:need|wait)\b/iu,
];

/** The set-up half of `TURN_ON`; anywhere else it is a stop. */
const SWITCHES = /\b(?:turn|switch)(?:ing)? (?:(?:it|them) )?(?:on|off)\b/iu;

/** A second action joined on, which needs its own answer. */
const JOINED_ACTION =
  /(?:\b(?:and|then)|[,;:&+]) (?:(?:then|also|to|please|now) )*(?:add|import|connect|pair|plug|paste|copy|type|send|e-?mail|message|text|post|submit|set|update|upgrade|restart|reboot|start|stop|close|quit|edit|label|build|give|finish|answer|share|scan|record)\b/iu;

/**
 * "If the page asks you to sign in, sign in as you": a sign-in that may never
 * come is no step of the question. Only those words go, so a permission in the
 * same line still stops it.
 */
const SIGN_IN_IF_ASKED =
  /\bif (?:[\w.'’-]+ ){1,4}asks? you to (?:sign|log) in\b(?:, (?:sign|log) in\b)?/giu;

// ---------------------------------------------------------------------------
// The ask
// ---------------------------------------------------------------------------

function sentencesOf(line: string): string[] {
  return line
    .split(/(?<=[.?!])\s+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

function kindOfAsk(ask: string, line: string): TryAsk | null {
  const works = WORKS.exec(ask)?.groups?.what;
  if (works != null) return A_THING.test(works) ? 'works' : null;

  const turnOn = TURN_ON.exec(ask)?.groups;
  if (turnOn?.what != null) {
    if (SWITCHES.test(turnOn.what) || SWITCHES.test(turnOn.rest ?? '')) {
      return null;
    }
    return IN_SETTINGS.test(turnOn.what) || A_THING.test(turnOn.what)
      ? 'turnOnAndTest'
      : null;
  }
  if (SWITCHES.test(line)) return null;

  const tried = TRY.exec(ask)?.groups?.what;
  if (tried != null) {
    const isThere = FINISHED.test(tried) || ON_HIS_DEVICE.test(line);
    return A_THING.test(tried) && isThere ? 'try' : null;
  }

  const looked = LOOK.exec(ask)?.groups?.what;
  if (looked == null || !FINISHED.test(looked)) return null;
  const [, ...later] = sentencesOf(line);
  return HOW_IT_WENT.test(looked) ||
    THEN_TRY.test(looked) ||
    later.some((sentence) => ASKS_HOW.test(sentence))
    ? 'howItWent'
    : null;
}

/**
 * What the question asks him to try, or null when it asks anything else, or
 * when there is any doubt.
 */
export function tryAskedFor(input: TryCheckInput): TryAsk | null {
  if (input.priority !== 0) return null;
  // A choice between things is his to make.
  if (input.form === 'pick' || input.options > 0) return null;

  const {question} = input;
  const stops = [...STOPS_ANYWHERE, ...QUESTION_STOPS, JOINED_ACTION];
  if (stops.some((stop) => stop.test(question))) return null;
  if (
    input.context
      .map((line) => line.replace(SIGN_IN_IF_ASKED, ''))
      .some((line) => STOPS_ANYWHERE.some((stop) => stop.test(line)))
  ) {
    return null;
  }

  const [first, ...later] = sentencesOf(question);
  if (first == null) return null;
  // Any other second sentence asks or says something of its own.
  if (later.some((sentence) => !ASKS_HOW.test(sentence))) return null;
  return kindOfAsk(first.replace(PLACE, ''), question);
}
