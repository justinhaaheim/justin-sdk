/**
 * What `thread ask` prints when it sends back a P0 that only asks Justin to
 * try, test or judge finished work (home-base-5igc3.139.1 T6): that nothing was
 * filed, why, what to do instead, and the command that files it anyway.
 *
 * Laid out like the permission refusal (ask-permission-refusal.ts), whose
 * `askCommand` and placeholder it uses, so a command pasted unedited files
 * nothing. The steps are those of the live rule, "Trying it never blocks", in
 * the prompts repo's feature-knobs rule.
 */

import type {OutputStyle} from '../cli-style';

import {
  pad,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {oneLine} from './ask-format';
import {ANYWAY_PLACEHOLDER} from './ask-permission-refusal';

/** The context line Justin reads on a try-it question filed with `--anyway`. */
export function tryAnywayContextLine(reason: string): string {
  return `Trying finished work normally needs no question. Why this one is asked: ${oneLine(reason)}`;
}

const INSTEAD: readonly string[] = [
  'Test it yourself: run it, and run its tests.',
  'Ship it, if it is not shipped yet: merge it, then publish or build it.',
  'In your report, say what to try and where to find it: the link or the build, and the steps. If a part could not be tested without him, say which part.',
  'Go on with the next work, or finish. If he finds a fault, it is fixed then.',
  'If something still cannot move without him, ask for that alone, and say what it is in the question line.',
];

/** The refusal, for stderr. Every line is whole when it is not a terminal. */
export function renderTryRefusal(command: string, style: OutputStyle): string {
  const {color, width} = style;
  const body = stepColumn(0);
  const line = (text: string, hang = 0) =>
    wrapHanging(text, {hang: body + hang, indent: body, width});
  const header = (title: string) => sectionHeader(title, {color});
  return spacedList([
    `thread ask: refused, ${paint('nothing was filed', ['bold'], color)}. This question only asks Justin to try finished work, and that never blocks a session.`,
    header('WHY'),
    line(
      'Justin, 2026-12-22: "The thing can be built and tested, and a link can be created and sent to me, and then nothing is blocked. And if it doesn\'t work the way that I think it should, or if I run into a bug or something, we fix forward."',
    ),
    header('DO THIS INSTEAD'),
    ...INSTEAD.map((step, index) => line(`${index + 1}. ${step}`, 3)),
    line(
      "To keep it on his list as well, file the same step with --do, --priority 3 and --default '<what you do if he never tries it>' in place of --priority 0. That does not stop the session.",
    ),
    header('TO FILE IT ANYWAY'),
    line(
      `If this case is different, replace '${ANYWAY_PLACEHOLDER}' in this command with your reason, then run it. Unreplaced, it is refused. A case is different when nothing more can ship without his answer, or when the step needs his sign-in, his permission, his money or his private data. Justin sees your reason.`,
    ),
    // Whole and never wrapped, because it is meant to be pasted.
    `${pad(body)}${paint(command, ['bold'], color)}`,
  ]);
}
