/**
 * What `thread ask` prints when it sends back a question that only asks for a
 * permission no session needs (home-base-8etk4.1): that nothing was filed, why,
 * what to do instead, and the command that files it anyway.
 *
 * The command is the caller's own ask plus `--anyway`, so a wrong refusal costs
 * one paste and a reason, and never the question (decision P1). It is printed
 * whole and never wrapped, because it is meant to be pasted. Its reason is a
 * placeholder that `--anyway` refuses: pasted unedited, the command would file
 * a question that gives Justin no reason (home-base-8etk4.2, job B).
 *
 * `thread popup-check` (popup-check.ts, home-base-8etk4.4) sends a pop-up back
 * with the same words: only the opening line and the number of commands differ.
 */

import type {OutputStyle} from '../cli-style';
import type {PermissionAction} from './ask-permission-check';

import {
  pad,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {sdkRun} from '../sdk-invocation';
import {oneLine} from './ask-format';

/** The reason the printed command carries, for the session to replace. */
export const ANYWAY_PLACEHOLDER = 'why this case is different';

/** Whether a reason is still that placeholder, whatever its case or ends. */
export function isAnywayPlaceholder(reason: string): boolean {
  const words = oneLine(reason)
    .toLowerCase()
    .replaceAll(/^[^a-z]+|[^a-z]+$/g, '');
  return words === ANYWAY_PLACEHOLDER;
}

/** The context line Justin sees on a question filed with `--anyway`. */
export function anywayContextLine(reason: string): string {
  return `Merging, pushing, publishing and leaving a worktree normally need no question. Why this one is asked: ${oneLine(reason)}`;
}

/**
 * What a refused ask was given, as typed: every flag of `thread ask`, but those
 * in `FLAGS_NEVER_PRINTED`. A test compares the two with `thread ask --help`.
 */
export interface AskAsTyped {
  about?: null | string;
  approve: boolean;
  /** home-base-5igc3.127.1: each `--change`, `--document` and `--pr`. */
  changes?: readonly string[];
  context: readonly string[];
  /** Refused on a P0, like the three flags about it: `askCommand`'s callers with a P0 leave them out. */
  default?: null | string;
  defaultWaits?: boolean;
  /** home-base-5igc3.139.1: the try check sends a `--do` question back too. */
  do?: boolean;
  documents?: readonly string[];
  header: null | string;
  /** home-base-5igc3.127.3: `--no-change '<why>'`. */
  noChange?: null | string;
  options: readonly string[];
  pr?: null | string;
  question: string;
  recommend: null | string;
  riskyDefault?: boolean;
  run?: null | string;
  sessionId: null | string;
  timeout?: null | string;
  to: null | string;
}

/** The flags of `thread ask` that a printed command leaves out, and why. */
export const FLAGS_NEVER_PRINTED: Readonly<Record<string, string>> = {};

/** One shell word: single-quoted, so nothing inside it is expanded. */
function shellWord(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** `--name 'value'`; the `=` form when the value would read as a flag. */
function flag(name: string, value: string): string {
  return `--${name}${value.startsWith('-') ? '=' : ' '}${shellWord(value)}`;
}

/** An ask as one `thread ask` command: every value quoted, none lost. */
export function askCommand(
  ask: AskAsTyped,
  /** `priority` is one shell word. `anyway` null: no `--anyway`. */
  how: {anyway: null | string; priority: string},
): string {
  const one = (name: string, value: null | string | undefined): string[] => {
    const text = value == null ? '' : oneLine(value);
    return text === '' ? [] : [flag(name, text)];
  };
  const each = (name: string, values: readonly string[]): string[] =>
    values.flatMap((value) => one(name, value));
  return sdkRun(
    [
      'thread ask',
      shellWord(oneLine(ask.question)),
      `--priority ${how.priority}`,
      ...(ask.approve ? ['--approve'] : []),
      ...(ask.do === true ? ['--do'] : []),
      ...one('header', ask.header),
      ...one('default', ask.default),
      ...(ask.defaultWaits === true ? ['--default-waits'] : []),
      ...(ask.riskyDefault === true ? ['--risky-default'] : []),
      ...one('timeout', ask.timeout),
      // Paths, so as typed: never made one line.
      ...(ask.changes ?? []).map((value) => flag('change', value)),
      ...one('pr', ask.pr),
      ...(ask.documents ?? []).map((value) => flag('document', value)),
      ...each('context', ask.context),
      ...each('option', ask.options),
      ...one('recommend', ask.recommend),
      ...one('run', ask.run),
      ...one('to', ask.to),
      ...one('about', ask.about),
      ...one('session', ask.sessionId),
      ...(how.anyway == null ? [] : [flag('anyway', how.anyway)]),
      ...one('no-change', ask.noChange),
    ].join(' '),
  );
}

/** The same ask with `--anyway`, ready to paste once its reason is replaced. */
export function askAnywayCommand(ask: AskAsTyped): string {
  return askCommand(ask, {anyway: ANYWAY_PLACEHOLDER, priority: '0'});
}

const ASKED_TO: Record<PermissionAction, string> = {
  leaveWorktree: 'leave a worktree',
  merge: 'merge',
  publish: 'publish',
  push: 'push',
};

/** Justin's own words for each action. */
const WHY: Record<PermissionAction, string> = {
  leaveWorktree:
    'Justin, 2026-12-21, about leaving a worktree to merge finished work: "This is not a question that sessions should be asking me. Merging changes into main should be explicitly allowed in most or all cases."',
  merge:
    'Justin, 2026-12-21: "This is not a question that sessions should be asking me. Merging changes into main should be explicitly allowed in most or all cases."',
  publish:
    'Justin, 2026-11-28: "You don\'t need to check about publishing updates for completed and tested features I\'ve asked for."',
  push: 'Justin, 2026-10-06: "you shouldn\'t be force-pushing anything, but you can push things to remote branches".',
};

/**
 * Merging main in and testing come BEFORE the worktree is left: the branch is
 * checked out there, so the main checkout cannot check it out.
 */
const MERGE_STEPS: readonly string[] = [
  'Merge main into your branch.',
  'Run the tests. Go on only when they pass.',
  'In a worktree, call the ExitWorktree tool with action "keep". Its own text says to wait for the user; this is his permission.',
  'Merge your branch into main. Leave anything uncommitted in the main checkout as it is.',
  'Push. Never force.',
];

const INSTEAD: Record<PermissionAction, readonly string[]> = {
  leaveWorktree: MERGE_STEPS,
  merge: MERGE_STEPS,
  publish: [
    'Check that the work is finished and tested.',
    'Publish it.',
    'In your report, name the build and give the steps to test it.',
  ],
  push: ['Commit your work.', 'Push. Never force.'],
};

/** The order several actions are named and done in. */
const ACTION_ORDER: readonly PermissionAction[] = [
  'leaveWorktree',
  'merge',
  'push',
  'publish',
];

/** What to do instead, for one action or several. The merge steps end in a push. */
function insteadOf(actions: readonly PermissionAction[]): readonly string[] {
  const merges = actions.some((a) => a === 'merge' || a === 'leaveWorktree');
  return actions
    .filter((action) => !(merges && action === 'push'))
    .flatMap((action) => INSTEAD[action])
    .filter((step, index, steps) => steps.indexOf(step) === index);
}

/** The refusal's shape, shared by both. */
function renderRefusal(
  refusal: {
    actions: readonly PermissionAction[];
    commands: readonly string[];
    opening: (nothingFiled: string, what: string) => string;
    /** What becomes of the reason given with `--anyway`. */
    reason: string;
  },
  style: OutputStyle,
): string {
  const {color, width} = style;
  const actions = ACTION_ORDER.filter((a) => refusal.actions.includes(a));
  const why = [...new Set(actions.map((action) => WHY[action]))];
  const thisCommand =
    refusal.commands.length === 1 ? 'this command' : 'each command below';
  const body = stepColumn(0);
  const line = (text: string, hang = 0) =>
    wrapHanging(text, {hang: body + hang, indent: body, width});
  const header = (title: string) => sectionHeader(title, {color});
  return spacedList([
    refusal.opening(
      paint('nothing was filed', ['bold'], color),
      actions.map((action) => ASKED_TO[action]).join(' and to '),
    ),
    header('WHY'),
    ...why.map((words) => line(words)),
    header('DO THIS INSTEAD'),
    ...insteadOf(actions).map((step, index) =>
      line(`${index + 1}. ${step}`, 3),
    ),
    header('TO FILE IT ANYWAY'),
    line(
      `If this case is different, replace '${ANYWAY_PLACEHOLDER}' in ${thisCommand} with your reason, then run it. Unreplaced, it is refused. A case is different when the step would destroy or overwrite something, reach other people or their repos, or spend money, when a tool or a permission check refused it, or when he said not to do it. ${refusal.reason}`,
    ),
    ...refusal.commands.map(
      (command) => `${pad(body)}${paint(command, ['bold'], color)}`,
    ),
  ]);
}

/** The refusal, for stderr. Every line is whole when it is not a terminal. */
export function renderPermissionRefusal(
  refusal: {action: PermissionAction; command: string},
  style: OutputStyle,
): string {
  const {action, command} = refusal;
  return renderRefusal(
    {
      actions: [action],
      commands: [command],
      opening: (nothingFiled, what) =>
        `thread ask: refused, ${nothingFiled}. This question only asks Justin for permission to ${what}, and that needs no permission.`,
      reason: 'Justin sees your reason.',
    },
    style,
  );
}

/**
 * The same refusal for a pop-up (AskUserQuestion) that only asks for
 * permission: one command per question in it.
 */
export function renderPopupPermissionRefusal(
  refusal: {
    actions: readonly PermissionAction[];
    /** Whether `thread ask`'s own check is on: off, it drops `--anyway`. */
    askCheckOn: boolean;
    commands: readonly string[];
  },
  style: OutputStyle,
): string {
  return renderRefusal(
    {
      actions: refusal.actions,
      commands: refusal.commands,
      opening: (nothingFiled, what) =>
        `The pop-up was sent back: it did not open, and ${nothingFiled}. It only asks Justin for permission to ${what}, and that needs no permission.`,
      reason: refusal.askCheckOn
        ? 'Justin sees your reason.'
        : 'Give your reason in a --context too: thread ask drops --anyway while its own check is off.',
    },
    style,
  );
}
