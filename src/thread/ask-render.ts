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
import type {ChangeCommits} from './ask-changes';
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
import {askChangesOf, changeFields} from './ask-changes';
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
   * home-base-5igc3.127.1 S5: the start and end commit of each change the
   * questions carry (`readChangeCommits`). A change it does not hold prints
   * its commit ids and says that their dates were not read.
   */
  changeCommits?: ChangeCommits;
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

/**
 * home-base-5igc3.127.1 S5: a question's context without the lines that hold
 * its change, and the lines printed in their place. `id` is the text of its
 * brackets, or its bead id.
 */
function changeParts(
  context: readonly string[],
  id: string,
  about: AboutSessionRender,
): {lines: (value: LineStyle) => string[]; rest: readonly string[]} {
  const {entries, rest} = askChangesOf(context);
  const fields = changeFields(entries, {
    ...(about.changeCommits == null ? {} : {commits: about.changeCommits}),
    id,
    ...(about.focusRoot == null ? {} : {root: about.focusRoot}),
  });
  return {
    lines: (style) =>
      fields.map(({label, value}) =>
        style.kind === 'markdown'
          ? `**${label}:** ${markdownValue(value)}`
          : `${paint(`${label}:`, ['bold'], style.color)} ${ansiValue(value, style.color)}`,
      ),
    rest,
  };
}

type LineStyle = {color: boolean; kind: 'ansi'} | {kind: 'markdown'};

/**
 * home-base-5igc3.124 TL4: what the caller's one lookup (triage-links.ts) says
 * of a question: the link that opens it in the Triage app, or why it has none.
 * `id` is the id the lookup asked with, as his line names it (`Q107`).
 */
export type TriageLink =
  | {id: string; reason: null; url: string}
  | {id: string; reason: string; url: null};

/**
 * TL3: what the lookup found. `notSetUp` (no home-base, or no Triage app on
 * this Mac) and `off` print nothing; `failed` prints one line.
 */
export type TriageLinksLookup =
  | {
      /** The one link over the questions that have one; null below two. */
      focus: {count: number; notInIt: number; url: string} | null;
      kind: 'read';
      links: ReadonlyMap<string, TriageLink>;
    }
  | {kind: 'failed'; reason: string}
  | {kind: 'notSetUp'; reason: string}
  | {kind: 'off'};

/** TL4: each question's link, for `renderAsks`; null when none was read. */
export function linksRead(
  lookup: null | TriageLinksLookup | undefined,
): null | ReadonlyMap<string, TriageLink> {
  return lookup?.kind === 'read' ? lookup.links : null;
}

/** TL6: the label of the line that holds a question's link. */
export const TRIAGE_LABEL = 'Triage';
const TRIAGE_SHORT_TEXT = 'Open in Triage';

function noTriageLink(reason: string): string {
  return `no link: ${reason.replace(/\.$/u, '')}`;
}

/** TL6, markdown: only a markdown link is clickable in Claude Code. */
function markdownTriageLines(link: null | TriageLink): string[] {
  if (link == null) return [];
  return [
    `**${TRIAGE_LABEL}:** ${link.url == null ? noTriageLink(link.reason) : `[Open ${link.id} in Triage](${link.url})`}`,
  ];
}

/**
 * A line on a TTY with `label` as a terminal link (OSC 8) to `url`, when
 * `draw` keeps the label on one line; else the line with the plain address,
 * since a link cut by a line break would also cover the indent.
 */
export function ansiLinkLine(
  draw: (link: string) => string,
  label: string,
  url: string,
): string {
  const line = draw(label);
  const at = line.lastIndexOf(label);
  if (at === -1) return draw(url);
  const osc = (target: string): string => `\u001B]8;;${target}\u0007`;
  return `${line.slice(0, at)}${osc(url)}${label}${osc('')}${line.slice(at + label.length)}`;
}

/** TL7: the label of the line that opens every question at once. */
export const ALL_OF_THEM_LABEL = 'In one link';

function allOfThemParts(focus: {count: number; notInIt: number}): {
  end: string;
  text: string;
} {
  const more = focus.notInIt;
  return {
    end:
      more === 0
        ? ''
        : ` (${more} more ${more === 1 ? 'is' : 'are'} not in it)`,
    text: `Open ${focus.count} open questions in Triage`,
  };
}

function lookupFailedLine(reason: string): string {
  return `Triage links could not be made: ${reason.replace(/\.$/u, '')}.`;
}

/** TL7, markdown: the first line under a questions heading, or ''. */
export function markdownAllOfThem(
  lookup: null | TriageLinksLookup | undefined,
): string {
  if (lookup?.kind === 'failed') return `*${lookupFailedLine(lookup.reason)}*`;
  if (lookup?.kind !== 'read' || lookup.focus == null) return '';
  const {end, text} = allOfThemParts(lookup.focus);
  return `**${ALL_OF_THEM_LABEL}:** [${text}](${lookup.focus.url})${end}`;
}

/** TL7 on a TTY: the same line, or ''. */
export function ansiAllOfThem(
  lookup: null | TriageLinksLookup | undefined,
  style: OutputStyle,
): string {
  const {color, width} = style;
  const draw = (text: string): string =>
    wrapHanging(text, {hang: BODY_COLUMN + 2, indent: BODY_COLUMN, width});
  if (lookup?.kind === 'failed') {
    return draw(paint(lookupFailedLine(lookup.reason), ['italic'], color));
  }
  if (lookup?.kind !== 'read' || lookup.focus == null) return '';
  const {end, text} = allOfThemParts(lookup.focus);
  return ansiLinkLine(
    (link) =>
      draw(`${paint(`${ALL_OF_THEM_LABEL}:`, ['bold'], color)} ${link}${end}`),
    text,
    lookup.focus.url,
  );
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
  link: null | TriageLink,
): string {
  const marker = `${number}. `;
  const indent = pad(marker.length);
  const parsed = parseAsk(question.description);
  const header =
    parsed.ok && parsed.ask.header != null ? `${parsed.ask.header} · ` : '';
  const form = parsed.ok ? `${formTag(parsed.ask)} ` : '';
  const first = `${marker}${markPrefix(shown)}${idPrefix(id)}${priorityBadge(question.priority)} · ${form}${header}**${question.title}** (${question.id})`;
  // home-base-1rxt0.4 D3: an unchanged P2 to P4 question is its first line.
  // home-base-5igc3.124 TL6: with its link at the end, when it has one.
  if (shown?.compact === true) {
    return link?.url == null
      ? first
      : `${first} · [${TRIAGE_SHORT_TEXT}](${link.url})`;
  }
  // home-base-5igc3.124 TL6, then home-base-zoaly D7: right under the title,
  // each its own paragraph.
  const titleLines = [
    ...markdownTriageLines(link),
    ...markdownAboutLines(question.labels, about),
  ];
  const blocks: Block[] = titleLines.map((line) => ({lines: [line]}));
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
    // home-base-5igc3.127.1 S5: under the title too, and out of the bullets.
    const change = changeParts(ask.context, id ?? question.id, about);
    const changeLines = change.lines({kind: 'markdown'});
    titleLines.push(...changeLines);
    blocks.push(...changeLines.map((line) => ({lines: [line]})));
    const context = change.rest.map(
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
        ...titleLines.map((line) => `${indent}${line}`),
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
  link: null | TriageLink,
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
  const firstLine = (end: string): string =>
    wrap(
      `${paint(marker, ['bold'], color)}${markPrefix(shown)}${id == null ? '' : `${paint(`[${id}]`, ['bold'], color)} `}${paint(priorityBadge(question.priority), badgeStyles(question.priority), color)} · ${form}${header}${paint(question.title, ['bold'], color)} ${paint(`(${question.id})`, ['dim'], color)}${end}`,
      BODY_COLUMN,
      BODY_COLUMN + marker.length,
    );
  // home-base-5igc3.124 TL6: with its link at the end, when it has one.
  if (shown?.compact === true) {
    return link?.url == null
      ? firstLine('')
      : ansiLinkLine(
          (end) => firstLine(` · ${end}`),
          TRIAGE_SHORT_TEXT,
          link.url,
        );
  }
  const blocks: string[] = [firstLine('')];
  // home-base-5igc3.124 TL6: the same line as markdown's, its label bold.
  if (link != null) {
    const triageLine = (value: string): string =>
      wrap(
        `${paint(`${TRIAGE_LABEL}:`, ['bold'], color)} ${value}`,
        DETAIL_COLUMN,
        DETAIL_COLUMN + 2,
      );
    blocks.push(
      link.url == null
        ? triageLine(noTriageLink(link.reason))
        : ansiLinkLine(triageLine, `Open ${link.id} in Triage`, link.url),
    );
  }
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
  // home-base-5igc3.127.1 S5: the same lines as markdown's.
  const change = changeParts(ask.context, id ?? question.id, about);
  for (const line of change.lines({color, kind: 'ansi'})) {
    blocks.push(wrap(line, DETAIL_COLUMN, DETAIL_COLUMN + 2));
  }
  if (change.rest.length > 0) {
    blocks.push(
      change.rest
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
  /** home-base-5igc3.124 TL4: its link, or null when none was looked up. */
  link: null | TriageLink = null,
): string {
  return style.color
    ? ansiItem(question, number, style, shown, id, withDefault, about, link)
    : markdownItem(question, number, gap, shown, id, withDefault, about, link);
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
 *
 * `links` (home-base-5igc3.124 TL4, TL6): per question id, its link into the
 * Triage app or why it has none, printed under its title. A question it does
 * not name gets no line: nothing was looked up for it.
 */
export function renderAsks(
  questions: readonly AskBeadView[],
  options: {
    about?: AboutSessionRender;
    ids?: ReadonlyMap<string, string>;
    itemGap?: ItemGap;
    links?: null | ReadonlyMap<string, TriageLink>;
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
      options.links?.get(question.id) ?? null,
    ),
  );
  return !options.style.color && gap === 2
    ? markdownItems(items)
    : items.join('\n\n');
}
