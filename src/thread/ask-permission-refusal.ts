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

/** What a refused ask was given: every flag a P0 can carry, as typed. */
export interface AskAsTyped {
  about?: null | string;
  approve: boolean;
  context: readonly string[];
  header: null | string;
  options: readonly string[];
  question: string;
  recommend: null | string;
  run?: null | string;
  sessionId: null | string;
  to: null | string;
}

/** One shell word: single-quoted, so nothing inside it is expanded. */
function shellWord(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** `--name 'value'`; the `=` form when the value would read as a flag. */
function flag(name: string, value: string): string {
  return `--${name}${value.startsWith('-') ? '=' : ' '}${shellWord(value)}`;
}

/** The same ask with `--anyway`, ready to paste once its reason is replaced. */
export function askAnywayCommand(ask: AskAsTyped): string {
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
      '--priority 0',
      ...(ask.approve ? ['--approve'] : []),
      ...one('header', ask.header),
      ...each('context', ask.context),
      ...each('option', ask.options),
      ...one('recommend', ask.recommend),
      ...one('run', ask.run),
      ...one('to', ask.to),
      ...one('about', ask.about),
      ...one('session', ask.sessionId),
      flag('anyway', ANYWAY_PLACEHOLDER),
    ].join(' '),
  );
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

/** The refusal, for stderr. Every line is whole when it is not a terminal. */
export function renderPermissionRefusal(
  refusal: {action: PermissionAction; command: string},
  style: OutputStyle,
): string {
  const {color, width} = style;
  const body = stepColumn(0);
  const line = (text: string, hang = 0) =>
    wrapHanging(text, {hang: body + hang, indent: body, width});
  const header = (title: string) => sectionHeader(title, {color});
  return spacedList([
    `thread ask: refused, ${paint('nothing was filed', ['bold'], color)}. This question only asks Justin for permission to ${ASKED_TO[refusal.action]}, and that needs no permission.`,
    header('WHY'),
    line(WHY[refusal.action]),
    header('DO THIS INSTEAD'),
    ...INSTEAD[refusal.action].map((step, index) =>
      line(`${index + 1}. ${step}`, 3),
    ),
    header('TO FILE IT ANYWAY'),
    line(
      `If this case is different, replace '${ANYWAY_PLACEHOLDER}' in this command with your reason, then run it. Unreplaced, it is refused. A case is different when the step would destroy or overwrite something, reach other people or their repos, or spend money, when a tool or a permission check refused it, or when he said not to do it. Justin sees your reason.`,
    ),
    `${pad(body)}${paint(refusal.command, ['bold'], color)}`,
  ]);
}
