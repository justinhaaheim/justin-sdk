/**
 * A value as pieces (text, bold text, a command to copy), its markdown and
 * ANSI renderings, and `tildeText` for the paths in display text.
 *
 * Moved here from part-one.ts for home-base-zoaly D7: the shared question
 * renderer (ask-render.ts) prints a question's `Its tab:` line the way Part 1
 * does, and part-one.ts imports ask-render.ts, so the pieces live in a module
 * both import. part-one.ts still exports `Piece` and `tildeText` for its
 * existing importers.
 */

import {homedir} from 'os';

import {paint} from '../cli-style';

/** A piece of a field's value: text, bold text, or a command to copy. */
export type Piece = string | {code: string} | {strong: string};

/**
 * `/Users/x/Dev/…` → `~/Dev/…` wherever a path appears in display text (a
 * reason, a worktree path). Display only: the model keeps absolute paths.
 */
export function tildeText(text: string): string {
  const home = homedir();
  if (home === '' || home === '/') return text;
  return text.split(`${home}/`).join('~/');
}

/** Pieces as markdown: bold as `**…**`, a command in backticks. */
export function markdownValue(value: readonly Piece[]): string {
  return value
    .map((piece) =>
      typeof piece === 'string'
        ? piece
        : 'strong' in piece
          ? `**${piece.strong}**`
          : `\`${piece.code}\``,
    )
    .join('');
}

/** Pieces on a TTY: bold painted bold, a command painted cyan. */
export function ansiValue(value: readonly Piece[], color: boolean): string {
  return value
    .map((piece) =>
      typeof piece === 'string'
        ? piece
        : 'strong' in piece
          ? paint(piece.strong, ['bold'], color)
          : paint(piece.code, ['cyan'], color),
    )
    .join('');
}
