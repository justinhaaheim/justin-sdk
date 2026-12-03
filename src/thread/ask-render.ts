/**
 * How a question for Justin is PRINTED (status report v4, epic
 * home-base-vzwbj.4 D4; built by home-base-vzwbj.4.2). Imported by `thread
 * ask`, `thread answer`, `thread answers`, and later by Part 1 and the inbox.
 *
 * Justin's rules, verbatim on the epic: "asks STILL need an empty newline after
 * each numbered item", "they could use better bold/italic/formatting", and "I
 * really need to see ALL the questions … aggressively prioritize them so I can
 * easily determine what to skip". So, per question:
 *
 *   1. 🛑 P0 · **Which database should the export use?** (t-abc.2)
 *
 *      - The nightly export reads every table.
 *
 *      - a. (Recommended) Postgres — already running
 *
 *      - b. SQLite — no server
 *
 *      *If you don't answer: I stop here; this one is yours.*
 *
 * with a blank line between every block, between options, and after every
 * item. Badges: 🛑 P0 · 🟡 P1–P2 · ⚪ P3–P4. A header, when the ask has one,
 * sits between the badge and the question. Markdown when the output is not
 * coloured (a pipe: what Claude reads), ANSI through cli-style.ts on a TTY.
 * A description that is not in the ask grammar is shown as written under a ⚠️
 * line — never dropped.
 */

import type {OutputStyle, StyleName} from '../cli-style';
import type {AskFields} from './ask-format';
import type {FocusRoot, ItsTab} from './focus-command';
import type {QuestionShown} from './report-delta';

import {
  BODY_COLUMN,
  DETAIL_COLUMN,
  markdownItems,
  pad,
  paint,
  spacedList,
  wrapHanging,
} from '../cli-style';
import {
  ABOUT_SESSION_LABEL_PREFIX,
  aboutSessionOf,
  optionLetter,
  parseAsk,
} from './ask-format';
import {
  FOCUS_ROOT_NOT_RESOLVED,
  focusCommandOf,
  ITS_TAB_LABEL,
  itsTabPieces,
} from './focus-command';
import {parseShortId} from './question-ids';
import {markEmoji} from './report-delta';
import {ansiValue, markdownValue} from './value-pieces';

/** The fields of a question bead the renderer reads. `BrIssue` satisfies it. */
export interface AskBeadView {
  description: string | null;
  id: string;
  /**
   * home-base-zoaly D7: its labels, read for `about-session:`. Absent or
   * null: none, so no About lines.
   */
  labels?: null | readonly string[];
  priority: number | null;
  /** The question itself. */
  title: string;
}

/**
 * home-base-zoaly D7: what the renderer needs for a question filed about
 * another session (`thread ask --about`). The renderer stays pure: the caller
 * resolves the root once per run and passes the titles it already loaded.
 */
export interface AboutSessionRender {
  /**
   * Where the `Its tab:` command runs the SDK from. Absent:
   * FOCUS_ROOT_NOT_RESOLVED, the bare command and where to run it, never a
   * guessed path.
   */
  focusRoot?: FocusRoot;
  /**
   * Session titles the caller already loaded, by session bead id. A bead it
   * does not name is shown by its id alone: the renderer reads no bead.
   */
  sessionTitles?: ReadonlyMap<string, string>;
}

/** D7: the label of the line naming the session a question is about. */
export const ABOUT_SESSION_LABEL = 'About the session';

/**
 * D7: the two lines under a question about another session, as text and the
 * `Its tab:` value, or null when it is about none. `session` is its title and
 * bead id when the caller had the title, else the bead id alone.
 */
export function aboutSessionLines(
  labels: null | readonly string[] | undefined,
  about: AboutSessionRender,
): null | {session: string; tab: ItsTab} {
  const of = aboutSessionOf(labels);
  switch (of.kind) {
    case 'none':
      return null;
    case 'empty':
      return {
        session: `not known (its ${ABOUT_SESSION_LABEL_PREFIX} label names no session)`,
        tab: {
          kind: 'notKnown',
          why: `its ${ABOUT_SESSION_LABEL_PREFIX} label names no session`,
        },
      };
    case 'several':
      return {
        session: `${of.beadIds.join(', ')} (it carries more than one ${ABOUT_SESSION_LABEL_PREFIX} label)`,
        tab: {
          kind: 'notKnown',
          why: `it names ${of.beadIds.length} sessions, so which one is not known`,
        },
      };
    case 'one': {
      const title = about.sessionTitles?.get(of.beadId) ?? null;
      return {
        session: title == null ? of.beadId : `${title} (${of.beadId})`,
        tab: {
          kind: 'command',
          ...focusCommandOf(
            of.beadId,
            about.focusRoot ?? FOCUS_ROOT_NOT_RESOLVED,
          ),
        },
      };
    }
  }
}

/** D7, markdown: the two lines, bold labels, the command in backticks. */
function markdownAboutLines(
  labels: null | readonly string[] | undefined,
  about: AboutSessionRender,
): string[] {
  const lines = aboutSessionLines(labels, about);
  if (lines == null) return [];
  return [
    `**${ABOUT_SESSION_LABEL}:** ${lines.session}`,
    `**${ITS_TAB_LABEL}:** ${markdownValue(itsTabPieces(lines.tab))}`,
  ];
}

/** D7 on a TTY: the same lines, labels bold and the command cyan. */
function ansiAboutLines(
  labels: null | readonly string[] | undefined,
  about: AboutSessionRender,
  color: boolean,
): string[] {
  const lines = aboutSessionLines(labels, about);
  if (lines == null) return [];
  return [
    `${paint(`${ABOUT_SESSION_LABEL}:`, ['bold'], color)} ${lines.session}`,
    `${paint(`${ITS_TAB_LABEL}:`, ['bold'], color)} ${ansiValue(itsTabPieces(lines.tab), color)}`,
  ];
}

/** The priority badge: 🛑 P0 · 🟡 P1–P2 · ⚪ P3–P4. */
export function priorityBadge(priority: number | null): string {
  if (priority === 0) return '🛑 P0';
  if (priority === 1 || priority === 2) return `🟡 P${priority}`;
  if (priority === 3 || priority === 4) return `⚪ P${priority}`;
  return '❔ P?';
}

function badgeStyles(priority: number | null): StyleName[] {
  if (priority === 0) return ['bold', 'red'];
  if (priority === 1 || priority === 2) return ['bold', 'yellow'];
  return ['dim'];
}

/**
 * Most urgent first (P0 … P4, an unknown priority last), keeping the given
 * order among equals.
 */
export function sortAsks<T extends AskBeadView>(asks: readonly T[]): T[] {
  const rank = (priority: number | null): number => priority ?? 99;
  return [...asks]
    .map((ask, index) => ({ask, index}))
    .sort((a, b) => {
      const byRank = rank(a.ask.priority) - rank(b.ask.priority);
      return byRank !== 0 ? byRank : a.index - b.index;
    })
    .map((entry) => entry.ask);
}

/**
 * The form tag on the badge line, as the legacy rule printed it
 * (home-base-vzwbj.4.4 design item 6f): `[Pick a/b]`, `[Approve Y/n]`,
 * `[Answer]`, `[Do]`. It tells Justin what kind of reply is wanted before he
 * reads the question. A pick with fewer than two options says `[Pick]`.
 */
export function formTag(ask: AskFields): string {
  switch (ask.form) {
    case 'pick': {
      const letters = ask.options.map((_, index) => optionLetter(index));
      return letters.length >= 2 ? `[Pick ${letters.join('/')}]` : '[Pick]';
    }
    case 'approve':
      return '[Approve Y/n]';
    case 'answer':
      return '[Answer]';
    case 'do':
      return '[Do]';
  }
}

/** The sentence after "If you don't answer: ". */
export function defaultSentence(
  ask: AskFields,
  priority: number | null,
): string {
  if (ask.default.kind === 'text') return ask.default.text;
  if (priority === 0) return 'I stop here; this one is yours.';
  if (priority === 4) return `nothing changes — ${ask.default.why}.`;
  return `no default was recorded (${ask.default.why}).`;
}

interface Block {
  /** Lines of the block, already styled; each is one logical line. */
  lines: string[];
}

/**
 * Empty lines between sibling list items in the MARKDOWN rendering: the
 * questions, and the context bullets and options inside one (they are one
 * nested list). 1 is plain CommonMark; 2 is what Claude Code's terminal needs
 * to show an empty row between them (MARKDOWN_ITEM_GAP, home-base-j8q3e.1.7.2).
 * The ANSI rendering ignores it: a terminal print keeps one blank line.
 */
export type ItemGap = 1 | 2;

/**
 * A context line that starts with a list marker (`1.`, `1)`, `-`, `*`, `+`)
 * would become a list NESTED under its own bullet in markdown: on 2026-10-20 a
 * `--context "1. … 2. … 3. …"` drew as "- i." with steps 2 and 3 run inline
 * (home-base-pp1vx.14.1). The marker is backslash-escaped, which Claude Code
 * draws as the plain character (docs/reference/claude-code-markdown-rendering.md,
 * case 23). Only the markdown rendering needs it; a terminal print has no
 * markdown to misread.
 */
export function escapeLeadingListMarker(line: string): string {
  return line
    .replace(/^(\s*)(\d+)([.)])(?=\s|$)/u, '$1$2\\$3')
    .replace(/^(\s*)([-*+])(?=\s|$)/u, '$1\\$2');
}

/**
 * home-base-vy95a.17.1 D2: the two lines under a question that asks him to
 * approve one exact command, or none when it has no `Run:` line. `id` is the
 * text of the question's brackets: only an id like Q107 can approve it, since
 * `thread run-approved` looks for that id in what he typed.
 */
export function runLines(ask: AskFields, id: null | string): string[] {
  if (ask.run == null) return [];
  const command = `Command: \`${ask.run}\``;
  const short = id == null ? null : parseShortId(id);
  if (short?.kind === 'id' && short.prefix === 'Q') {
    return [
      command,
      `To approve, type \`${short.text} yes\` in a Claude Code session, not as the first message of one.`,
    ];
  }
  return [
    command,
    'It shows no id like Q107, and only such an id can approve it: answer it in this conversation instead.',
  ];
}

/**
 * home-base-1rxt0.4 D2: the marker of a question new or changed since the last
 * report, right after its number so it is the first thing on the line, with
 * the space that follows it. '' for none.
 */
function markPrefix(shown: QuestionShown | null): string {
  return shown?.mark == null ? '' : `${markEmoji(shown.mark)} `;
}

/**
 * home-base-1rxt0.4 D4: the question's id in brackets, after the marker and
 * before the badge, with the space that follows it. '' when it has none.
 */
function idPrefix(id: null | string): string {
  return id == null ? '' : `[${id}] `;
}

function markdownItem(
  question: AskBeadView,
  number: number,
  gap: ItemGap,
  shown: QuestionShown | null,
  id: null | string,
  withDefault: boolean,
  about: AboutSessionRender,
): string {
  const marker = `${number}. `;
  const indent = pad(marker.length);
  const parsed = parseAsk(question.description);
  const header =
    parsed.ok && parsed.ask.header != null ? `${parsed.ask.header} · ` : '';
  const form = parsed.ok ? `${formTag(parsed.ask)} ` : '';
  const first = `${marker}${markPrefix(shown)}${idPrefix(id)}${priorityBadge(question.priority)} · ${form}${header}**${question.title}** (${question.id})`;
  // home-base-1rxt0.4 D3: an unchanged P2 to P4 question is its first line.
  if (shown?.compact === true) return first;
  // home-base-zoaly D7: right under the title, each its own paragraph.
  const aboutLines = markdownAboutLines(question.labels, about);
  const blocks: Block[] = aboutLines.map((line) => ({lines: [line]}));
  if (!parsed.ok) {
    blocks.push({
      lines:
        parsed.raw.trim() === ''
          ? [
              `⚠️ This question has no description (it was not filed with thread ask).`,
            ]
          : [`⚠️ Not in the ask format (${parsed.reason}); shown as written:`],
    });
    if (parsed.raw.trim() !== '') {
      blocks.push({lines: parsed.raw.trim().split('\n')});
    }
  } else {
    const {ask} = parsed;
    const context = ask.context.map(
      (line) => `- ${escapeLeadingListMarker(line)}`,
    );
    const options = ask.options.map((option, index) => {
      const mark = index === ask.recommended ? '(Recommended) ' : '';
      const why = option.why == null ? '' : ` — ${option.why}`;
      return `- ${optionLetter(index)}. ${mark}${option.label}${why}`;
    });
    const fallback = `*If you don't answer: ${defaultSentence(ask, question.priority)}*`;
    const run = runLines(ask, id);
    if (gap === 2) {
      // The context bullets and the options are ONE nested list in markdown,
      // so every one of them is a sibling of the next: two empty lines each.
      const items = [...context, ...options].map((line) => `${indent}${line}`);
      return spacedList([
        first,
        ...aboutLines.map((line) => `${indent}${line}`),
        markdownItems(items),
        ...run.map((line) => `${indent}${line}`),
        withDefault ? `${indent}${fallback}` : '',
      ]);
    }
    if (context.length > 0) blocks.push({lines: context});
    for (const option of options) blocks.push({lines: [option]});
    for (const line of run) blocks.push({lines: [line]});
    if (withDefault) blocks.push({lines: [fallback]});
  }
  return [
    first,
    ...blocks.map((block) =>
      block.lines
        .map((line) => (line === '' ? '' : `${indent}${line}`))
        .join('\n'),
    ),
  ].join('\n\n');
}

function ansiItem(
  question: AskBeadView,
  number: number,
  style: OutputStyle,
  shown: QuestionShown | null,
  id: null | string,
  withDefault: boolean,
  about: AboutSessionRender,
): string {
  const {color, width} = style;
  const parsed = parseAsk(question.description);
  const wrap = (text: string, indent: number, hang: number): string =>
    wrapHanging(text, {hang, indent, width});
  const header =
    parsed.ok && parsed.ask.header != null
      ? `${paint(parsed.ask.header, ['italic'], color)} · `
      : '';
  const form = parsed.ok
    ? `${paint(formTag(parsed.ask), ['cyan'], color)} `
    : '';
  const marker = `${number}. `;
  const first = wrap(
    `${paint(marker, ['bold'], color)}${markPrefix(shown)}${id == null ? '' : `${paint(`[${id}]`, ['bold'], color)} `}${paint(priorityBadge(question.priority), badgeStyles(question.priority), color)} · ${form}${header}${paint(question.title, ['bold'], color)} ${paint(`(${question.id})`, ['dim'], color)}`,
    BODY_COLUMN,
    BODY_COLUMN + marker.length,
  );
  if (shown?.compact === true) return first;
  const blocks: string[] = [first];
  // home-base-zoaly D7: right under the title, label bold, command cyan.
  for (const line of ansiAboutLines(question.labels, about, color)) {
    blocks.push(wrap(line, DETAIL_COLUMN, DETAIL_COLUMN + 2));
  }
  if (!parsed.ok) {
    blocks.push(
      wrap(
        parsed.raw.trim() === ''
          ? '⚠️ This question has no description (it was not filed with thread ask).'
          : `⚠️ Not in the ask format (${parsed.reason}); shown as written:`,
        DETAIL_COLUMN,
        DETAIL_COLUMN + 3,
      ),
    );
    if (parsed.raw.trim() !== '') {
      blocks.push(
        parsed.raw
          .trim()
          .split('\n')
          .map((line) => wrap(line, DETAIL_COLUMN, DETAIL_COLUMN))
          .join('\n'),
      );
    }
    return blocks.join('\n\n');
  }
  const {ask} = parsed;
  if (ask.context.length > 0) {
    blocks.push(
      ask.context
        .map((line) =>
          wrap(
            `${paint('-', ['dim'], color)} ${line}`,
            DETAIL_COLUMN,
            DETAIL_COLUMN + 2,
          ),
        )
        .join('\n'),
    );
  }
  ask.options.forEach((option, index) => {
    const recommended = index === ask.recommended;
    const letter = paint(`${optionLetter(index)}.`, ['bold'], color);
    const mark = recommended
      ? `${paint('(Recommended)', ['bold', 'green'], color)} `
      : '';
    const label = paint(
      option.label,
      recommended ? ['bold', 'green'] : ['bold'],
      color,
    );
    const why = option.why == null ? '' : ` — ${option.why}`;
    blocks.push(
      wrap(`${letter} ${mark}${label}${why}`, DETAIL_COLUMN, DETAIL_COLUMN + 3),
    );
  });
  for (const line of runLines(ask, id)) {
    blocks.push(
      wrap(paint(line, ['bold'], color), DETAIL_COLUMN, DETAIL_COLUMN),
    );
  }
  if (withDefault) {
    blocks.push(
      wrap(
        paint(
          `If you don't answer: ${defaultSentence(ask, question.priority)}`,
          ['italic'],
          color,
        ),
        DETAIL_COLUMN,
        DETAIL_COLUMN,
      ),
    );
  }
  return blocks.join('\n\n');
}

/** One question as item `number`: markdown when uncoloured, ANSI when coloured. */
export function renderAsk(
  question: AskBeadView,
  number: number,
  style: OutputStyle,
  gap: ItemGap = 1,
  shown: QuestionShown | null = null,
  /** home-base-1rxt0.4 D4: the text for its brackets (`Q107`), or null. */
  id: null | string = null,
  /**
   * home-base-88y8m.3 F2: false leaves out the "If you don't answer" line,
   * for a question that is no longer open. Every open question keeps it.
   */
  withDefault = true,
  /** home-base-zoaly D7: the root and titles for its About lines. */
  about: AboutSessionRender = {},
): string {
  return style.color
    ? ansiItem(question, number, style, shown, id, withDefault, about)
    : markdownItem(question, number, gap, shown, id, withDefault, about);
}

/**
 * Every question, most urgent first, numbered from 1, a blank line after each
 * item (two in markdown with `itemGap: 2`, for text Claude Code will draw).
 * Empty input renders as an empty string (the caller says "none").
 *
 * `shown` (home-base-1rxt0.4, `thread status` only): per question id, its
 * new or changed marker and whether it is one line. A question it does not
 * name is in full and unmarked.
 *
 * `ids` (home-base-1rxt0.4 D4): per question id, what its brackets hold
 * (`Q107`, or its bead id when its short id cannot be shown). A question it
 * does not name has no brackets.
 *
 * `numbers` (home-base-88y8m D1, `thread status --changes`): per question id,
 * its number in the full list, so a question keeps the number the full report
 * gives it when the others are left out. A question it does not name is
 * numbered by its place here, from 1.
 *
 * `withoutDefault` (home-base-88y8m.3 F2): the ids of questions that are no
 * longer open (answered or closed), whose "If you don't answer" line is left
 * out: it would read as if the question still needed him. A question it does
 * not name keeps the line.
 *
 * `about` (home-base-zoaly D7): a question labelled `about-session:` gets two
 * lines under its title, `About the session:` and `Its tab:`, in every
 * rendering, for every caller. `about` gives the focus root and the session
 * titles at hand; without it the command is the bare one with where to run
 * it, and the session is its bead id.
 */
export function renderAsks(
  questions: readonly AskBeadView[],
  options: {
    about?: AboutSessionRender;
    ids?: ReadonlyMap<string, string>;
    itemGap?: ItemGap;
    numbers?: ReadonlyMap<string, number>;
    shown?: ReadonlyMap<string, QuestionShown>;
    style: OutputStyle;
    withoutDefault?: ReadonlySet<string>;
  },
): string {
  const gap = options.itemGap ?? 1;
  const items = sortAsks(questions).map((question, index) =>
    renderAsk(
      question,
      options.numbers?.get(question.id) ?? index + 1,
      options.style,
      gap,
      options.shown?.get(question.id) ?? null,
      options.ids?.get(question.id) ?? null,
      options.withoutDefault?.has(question.id) !== true,
      options.about ?? {},
    ),
  );
  return !options.style.color && gap === 2
    ? markdownItems(items)
    : items.join('\n\n');
}
