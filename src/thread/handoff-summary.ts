/**
 * The short handoff summary (home-base-9ihcl.6): what a session that hands
 * off ends its turn with, in place of the full Part 1 block. Justin,
 * 2026-11-09: "a much more abbreviated status report that just gives some
 * metadata about which # in the chain the current session is, the command to
 * focus the new tab, # of open requests vs total, etc. And we should print the
 * command to show the full status report if needed."
 *
 * FIVE FIELDS, one per line with a bold label (home-base terminal style),
 * and a sixth when the chain has a name (home-base-l2ejg.11):
 *   Chain         its name, `Moe`, which the next session keeps
 *   This session  its own number, `#7` (handoffNumberOf), never a guess
 *   New tab       the focus command (exit 0); `Why` after a refusal or a
 *                 deferral: the handoff was recorded, then refused or deferred
 *   Block file    where the handoff block was saved, or why it was not
 *                 (home-base-dfilh.5 H1)
 *   Requests      open of total, as the handoff block counted them
 *   Full report   `thread show <this session's bead>`
 *
 * ONLY A HANDOFF THAT OPENED A TAB IS HEADED "Handed off" (home-base-dfilh.6
 * R1). Justin read "Handed off" after a refused handoff and looked for a new
 * session that did not exist. A refusal or a deferral is headed "Handoff
 * refused (or deferred): no new session started", and its This session line
 * says this session is still the live one. No heading starts with 🛑: a reply
 * that does is read as a pasted status block (transcript-actions.ts).
 *
 * THE BLOCK FILE IS NAMED HERE, AT THE END (home-base-dfilh.5): Claude Code
 * cuts a failed command's output past about 10,000 characters and keeps its
 * last 5,000, so the summary and the path it names always reach the session
 * whole, and the session sends the file instead of pasting the block.
 *
 * ONE VIEW, TWO RENDERINGS, as Part 1 does (part-one.ts): markdown when the
 * output is not coloured (a pipe, which is how Claude runs the handoff and
 * what it pastes), a TIGHT bullet list so every renderer keeps one field per
 * line; aligned bold labels through cli-style.ts on a TTY.
 *
 * The focus command names THIS session's bead: `thread focus` walks forward
 * along `continued-by:` to the newest session of the chain (focus.ts), and the
 * successor has no session bead of its own yet when this prints.
 *
 * Both commands are spelled `bun run --cwd <root> justin-sdk …` (home-base-zoaly
 * D1 and D4, focus-command.ts), with root the primary checkout of this
 * session's repo. `bun run justin-sdk` resolves through the current
 * directory's package.json; outside a repo it fell through to an older
 * justin-sdk on PATH, which looked the bead up with `bd` and did not find it
 * (measured 2026-11-10 from $TMPDIR). Until 2026-12-03 the commands started
 * with `cd <this session's checkout> &&` for that reason; `--cwd` fixes the
 * same problem without moving his shell, or a `!` command's session, to
 * another directory. Without a checked root the bare command is printed, with
 * where to run it.
 */

import type {OutputStyle} from '../cli-style';
import type {FocusCommand, FocusRoot} from './focus-command';
import type {HandoffDeferralReason, HandoffRefusalReason} from './handoff-gate';
import type {HandoffNumber} from './handoff-number';
import type {HandoffRequestCount, PrivateStart} from './session-handoff';

import {fieldLines, sectionHeader, stepColumn} from '../cli-style';
import {focusCommandOf, sdkCommandOf} from './focus-command';
import {handoffNumberText} from './session-name';

/** What happened to the new tab. */
export type HandoffSummaryTab =
  /**
   * Exit 0 by compaction (home-base-13h2s.7.9): no tab, this session continues
   * here. `question` is set when nothing will start the compaction by itself
   * and Justin was asked to type /compact.
   */
  | {kind: 'compaction'; question: null | {id: string; reason: string}}
  | {detail: string; kind: 'deferred'; reason: HandoffDeferralReason}
  /** Exit 0 with the successor switch off: handed off, no tab (fix round F1). */
  | {kind: 'noTab'}
  | {kind: 'opened'}
  | {detail: string; kind: 'refused'; reason: HandoffRefusalReason};

/**
 * Where the handoff block was saved (home-base-dfilh.5 H1). `failed` is said
 * in the summary, never left out: a missing line would read as "no file".
 */
export type HandoffBlockFile =
  | {kind: 'failed'; path: string; reason: string}
  | {kind: 'saved'; path: string};

export interface HandoffSummaryInput {
  /** The saved block file, or why it could not be saved. */
  blockFile: HandoffBlockFile;
  /**
   * The chain's name (home-base-l2ejg.11), `Moe` or `Moe II`. Absent or
   * null: no name (the knob is off, or the session has none), and no line.
   */
  chain?: null | string;
  /**
   * home-base-zoaly D4: where the focus and report commands run the SDK from,
   * resolved from this session's checkout (`focusRootOfCheckout`).
   */
  focusRoot: FocusRoot;
  /** This session's own number, the one its successor's name adds 1 to. */
  own: HandoffNumber;
  /**
   * home-base-eckbt D3: this session is private and the next one's id is
   * already marked. Absent or null: no Private line, the summary as before.
   */
  privateStart?: null | PrivateStart;
  requests: HandoffRequestCount;
  sessionBeadId: string;
  tab: HandoffSummaryTab;
}

/** The summary's heading when the next session's tab opened (exit 0). */
export const HANDOFF_SUMMARY_TITLE = 'Handed off';

/** Exit 0 with the successor switch off: no tab opens (fix round F1). */
export const HANDOFF_NO_TAB_TITLE = 'Handed off, no new tab';

/** Exit 0 by compaction: this tab compacts and continues (home-base-13h2s.7.9). */
export const HANDOFF_COMPACTION_TITLE = 'Handed off by compaction';

/** The heading after a refusal (exit 3): no new session started (dfilh.6 R1). */
export const HANDOFF_REFUSED_TITLE = 'Handoff refused: no new session started';

/** The heading after a deferral (exit 4): the same, and it can be retried. */
export const HANDOFF_DEFERRED_TITLE =
  'Handoff deferred: no new session started';

/** The heading and its emoji, by what happened to the new tab. */
function headingOf(tab: HandoffSummaryTab): {emoji: string; title: string} {
  switch (tab.kind) {
    case 'opened':
      return {emoji: '🤝', title: HANDOFF_SUMMARY_TITLE};
    case 'noTab':
      return {emoji: '🤝', title: HANDOFF_NO_TAB_TITLE};
    case 'compaction':
      return {emoji: '🤝', title: HANDOFF_COMPACTION_TITLE};
    case 'refused':
      return {emoji: '⛔', title: HANDOFF_REFUSED_TITLE};
    case 'deferred':
      return {emoji: '⏳', title: HANDOFF_DEFERRED_TITLE};
  }
}

/** A command as a field's code and the words after it (its caveat). */
function commandParts(
  command: FocusCommand,
): Pick<SummaryField, 'after' | 'code'> {
  return {
    after: command.caveat == null ? null : `(${command.caveat})`,
    code: command.command,
  };
}

/** The command that focuses the newest session of this session's chain. */
export function handoffFocusCommand(
  sessionBeadId: string,
  root: FocusRoot,
): FocusCommand {
  return focusCommandOf(sessionBeadId, root);
}

/** The command that prints this session's full report. */
export function handoffReportCommand(
  sessionBeadId: string,
  root: FocusRoot,
): FocusCommand {
  return sdkCommandOf(`thread show ${sessionBeadId}`, root);
}

/**
 * The successor's number in words: this session's plus 1, or unknown. Spelled
 * `#7` as in the session name (home-base-1rxt0.2 D4).
 */
function successorNumber(own: HandoffNumber): string {
  return handoffNumberText(own.kind === 'known' ? own.number + 1 : 'unknown');
}

function ownText(own: HandoffNumber): string {
  if (own.kind === 'unknown') {
    return `${handoffNumberText('unknown')} (unknown: ${own.reason})`;
  }
  return own.number === 0
    ? 'the first session of its chain (no number)'
    : handoffNumberText(own.number);
}

function requestsText(requests: HandoffRequestCount): string {
  switch (requests.kind) {
    case 'counted':
      return requests.total === 0
        ? 'none filed'
        : `${requests.open} open of ${requests.total}`;
    case 'partial':
      return `${requests.open} open of ${requests.total} (⚠️ not all counted: ${requests.reason})`;
    case 'unknown':
      return `unknown: ${requests.reason}`;
  }
}

interface SummaryField {
  /**
   * Words after the code (home-base-zoaly D1: where to run a bare command);
   * absent or null: none.
   */
  after?: null | string;
  /** Shown as code: a command Justin can run. */
  code: string | null;
  label: string;
  /** Words before the code, or the whole value when there is no code. */
  text: string;
}

/** The Block file line (home-base-dfilh.5 H1): the path, or why it is missing. */
function blockFileField(blockFile: HandoffBlockFile): SummaryField {
  return blockFile.kind === 'saved'
    ? {code: blockFile.path, label: 'Block file', text: ''}
    : {
        code: null,
        label: 'Block file',
        text: `⚠️ NOT saved to ${blockFile.path}: ${blockFile.reason}`,
      };
}

/**
 * This session's line (home-base-dfilh.6 R1): after a refusal or a deferral
 * it says this session is still the live one, and what can happen next.
 */
function thisSessionText(input: HandoffSummaryInput): string {
  const own = ownText(input.own);
  switch (input.tab.kind) {
    case 'opened':
      return own;
    case 'noTab':
      return `${own}. No new session was started: the next one starts from the block file.`;
    case 'compaction':
      return `${own}, which continues in this tab after the compaction: no new session starts.`;
    case 'refused':
      return `${own}, still the live one: no other session continues it. It can keep working here, or the next session can be started from the block file.`;
    case 'deferred':
      return `${own}, still the live one: no other session continues it. Try the handoff again later, keep working here, or start the next session from the block file.`;
  }
}

function summaryFields(input: HandoffSummaryInput): SummaryField[] {
  const next = successorNumber(input.own);
  const tab: SummaryField =
    input.tab.kind === 'compaction'
      ? {
          code: null,
          label: 'Compaction',
          text:
            input.tab.question == null
              ? 'this tab compacts when this turn ends, and the session then continues by itself. Nothing else is needed.'
              : `⚠️ nothing starts it by itself here (${input.tab.question.reason}): question ${input.tab.question.id} asks Justin to type /compact in this tab.`,
        }
      : input.tab.kind === 'opened'
        ? {
            ...commandParts(
              handoffFocusCommand(input.sessionBeadId, input.focusRoot),
            ),
            label: 'New tab',
            text: `${next} opened. Focus it:`,
          }
        : input.tab.kind === 'noTab'
          ? {
              code: null,
              label: 'New tab',
              text: 'none: componentConfig.thread.handoff.successor is off, so this command opens no tab.',
            }
          : input.tab.kind === 'refused'
            ? {
                code: null,
                label: 'Why',
                text: `the handoff was recorded, then refused (${input.tab.reason}): ${input.tab.detail}. No tab was opened.`,
              }
            : {
                code: null,
                label: 'Why',
                text: `the handoff was recorded, then deferred (${input.tab.reason}): ${input.tab.detail}. No tab was opened.`,
              };
  const chain = input.chain ?? null;
  // home-base-eckbt D3: where no tab opened, the next session is started by
  // hand, and only the pre-marked id keeps it private.
  const start = input.privateStart ?? null;
  const privateField: SummaryField[] =
    start == null || input.tab.kind === 'compaction'
      ? []
      : input.tab.kind === 'opened'
        ? [
            {
              code: null,
              label: 'Private',
              text: `this session is private, so the new one was marked private before it started (${start.command}).`,
            },
          ]
        : [
            {
              after:
                '(that id is already marked private; started any other way, the next session is not private)',
              code: start.command,
              label: 'Private',
              text: 'this session is private: start the next session with',
            },
          ];
  return [
    ...(chain == null || chain === ''
      ? []
      : [
          {
            code: null,
            label: 'Chain',
            text: `${chain} (the next session keeps the name)`,
          },
        ]),
    {code: null, label: 'This session', text: thisSessionText(input)},
    tab,
    ...privateField,
    blockFileField(input.blockFile),
    {code: null, label: 'Requests', text: requestsText(input.requests)},
    {
      ...commandParts(
        handoffReportCommand(input.sessionBeadId, input.focusRoot),
      ),
      label: 'Full report',
      text: '',
    },
  ];
}

/** The summary, rendered for `style` (see the header). */
export function handoffSummary(
  input: HandoffSummaryInput,
  style: OutputStyle,
): string {
  const fields = summaryFields(input);
  const heading = headingOf(input.tab);
  if (!style.color) {
    return [
      `${heading.emoji} **${heading.title}**`,
      '',
      ...fields.map((field) => {
        const code = field.code == null ? '' : `\`${field.code}\``;
        const value = [field.text, code, field.after ?? ''].filter(
          (part) => part !== '',
        );
        return `- **${field.label}:** ${value.join(' ')}`;
      }),
    ].join('\n');
  }
  return [
    sectionHeader(heading.title, {color: true, emoji: heading.emoji}),
    '',
    fieldLines(
      fields.map((field) => ({
        label: field.label,
        value: [field.text, field.code ?? '', field.after ?? '']
          .filter((part) => part !== '')
          .join(' '),
      })),
      {...style, indent: stepColumn(0)},
    ),
  ].join('\n');
}
