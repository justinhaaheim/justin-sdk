/**
 * What `thread ask` prints when it sends back a question that asks Justin to
 * approve a change and names none (home-base-5igc3.127.3): that nothing was
 * filed, why, the caller's own command with the change added, and the same
 * command with `--no-change` for a question that has none to show.
 *
 * Laid out like the permission refusal (ask-permission-refusal.ts), whose
 * `askCommand` prints both commands. Each holds a placeholder that `thread ask`
 * refuses, so a command pasted unedited files nothing (N6).
 */

import type {OutputStyle} from '../cli-style';
import type {AskAsTyped} from './ask-permission-refusal';

import {
  pad,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {oneLine} from './ask-format';
import {askCommand} from './ask-permission-refusal';

/** What the printed command carries as its change, for the session to replace. */
export const CHANGE_PLACEHOLDER = '<repo path>:<branch, commit or A..B>';

/** The same for a text he must read. */
export const DOCUMENT_PLACEHOLDER = '<file>';

/** The reason the printed `--no-change` carries, for the session to replace. */
export const NO_CHANGE_PLACEHOLDER = 'why there is no change to show';

/** Whether a reason is still that placeholder, whatever its case or ends. */
export function isNoChangePlaceholder(reason: string): boolean {
  const words = oneLine(reason)
    .toLowerCase()
    .replaceAll(/^[^a-z]+|[^a-z]+$/g, '');
  return words === NO_CHANGE_PLACEHOLDER;
}

/** The context line Justin reads on a question filed with `--no-change` (N4). */
export function noChangeContextLine(reason: string): string {
  return `No change to show: ${oneLine(reason)}`;
}

/** The two commands a refusal prints, each with its placeholder in it. */
export interface ChangeRefusalCommands {
  noChange: string;
  withChange: string;
}

export function changeRefusalCommands(
  ask: AskAsTyped,
  how: {anyway: null | string; priority: string},
): ChangeRefusalCommands {
  return {
    noChange: askCommand({...ask, noChange: NO_CHANGE_PLACEHOLDER}, how),
    withChange: askCommand({...ask, changes: [CHANGE_PLACEHOLDER]}, how),
  };
}

/** The refusal, for stderr. Every line is whole when it is not a terminal. */
export function renderChangeRefusal(
  commands: ChangeRefusalCommands,
  style: OutputStyle,
): string {
  const {color, width} = style;
  const body = stepColumn(0);
  const line = (text: string) =>
    wrapHanging(text, {hang: body, indent: body, width});
  const header = (title: string) => sectionHeader(title, {color});
  // Whole and never wrapped, because it is meant to be pasted.
  const command = (text: string) =>
    `${pad(body)}${paint(text, ['bold'], color)}`;
  return spacedList([
    `thread ask: refused, ${paint('nothing was filed', ['bold'], color)}. This question asks Justin to approve a change, and names no change that he can look at.`,
    header('WHY'),
    line(
      "Justin, 2026-12-22, about such a question: \"It's asking me to approve a rule change, but now I'm realizing there's no way to see what the actual code changes are that I'm being asked to approve.\"",
    ),
    header('ADD THE CHANGE'),
    line(
      `Replace '${CHANGE_PLACEHOLDER}' in this command with the change you ask about, then run it. Unreplaced, it is refused. The question then says how much work the change is, and how to open its diff.`,
    ),
    command(commands.withChange),
    line(
      `If what he must read is a text that is in no commit, give its file with --document '${DOCUMENT_PLACEHOLDER}' in place of --change. Both can be given more than once.`,
    ),
    header('TO FILE IT WITH NO CHANGE'),
    line(
      `If there is nothing to show, replace '${NO_CHANGE_PLACEHOLDER}' in this command with your reason, then run it. Unreplaced, it is refused. Justin reads your reason in the question.`,
    ),
    command(commands.noChange),
  ]);
}
