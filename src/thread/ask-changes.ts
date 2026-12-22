/**
 * The change a question asks Justin about (D-CHANGES C3 in the design of
 * home-base-5igc3.127; built by home-base-5igc3.127.1), as CONTEXT LINES of a
 * fixed form. This module writes them and reads them back; nothing else spells
 * them:
 *
 *   Change: <repo path> <branch or commit words> <base 12 hex>..<head 12 hex> (<C> commits, <N> files, +<A> -<D>)
 *   Pull request: https://github.com/<owner>/<repo>/pull/<n>
 *   Document: <absolute path>
 *
 * Why context lines and not a block of their own: `parseAsk` of every older
 * SDK refuses an unknown block, and other repos pin older SDKs. An ordinary
 * context line reads fine in all of them.
 *
 * Strict: a line is read only when writing it back gives the same text. A line
 * that starts like one and is not in the form is `malformed`, never "no
 * change" (critical rule 7): it is printed as the plain context line it is.
 *
 * Pure: no git, no files. ask-changes-git.ts reads the commits.
 */

import type {FocusCommand, FocusRoot} from './focus-command';
import type {Piece} from './value-pieces';

import {oneLine} from './ask-format';
import {FOCUS_ROOT_NOT_RESOLVED, sdkCommandOf} from './focus-command';
import {tildeText} from './value-pieces';

/** The hex characters of a commit id a line holds. */
export const CHANGE_ID_LENGTH = 12;

const CHANGE_KEY = 'Change: ';
const DOCUMENT_KEY = 'Document: ';
const PULL_REQUEST_KEY = 'Pull request: ';

/** One change, as its line holds it. */
export interface AskChange {
  /** Lines added; a binary file has no line count and adds none. */
  added: number;
  /** The commit the change begins after, 12 hex characters. */
  base: string;
  commits: number;
  deleted: number;
  files: number;
  /** The last commit of the change, 12 hex characters. */
  head: string;
  /** Absolute path of the repo's primary checkout. */
  repo: string;
  /** The branch, commit or range as it was given to `--change`. */
  what: string;
}

export type ChangeEntry =
  | {change: AskChange; kind: 'change'; line: string}
  | {kind: 'document'; line: string; path: string}
  | {kind: 'pullRequest'; line: string; url: string};

/** What one context line is. */
export type ContextLineRead =
  | ChangeEntry
  | {flag: string; kind: 'malformed'; line: string}
  | {kind: 'plain'};

function counted(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

export function changeContextLine(change: AskChange): string {
  return `${CHANGE_KEY}${change.repo} ${change.what} ${change.base}..${change.head} (${counted(change.commits, 'commit')}, ${counted(change.files, 'file')}, +${change.added} -${change.deleted})`;
}

export function documentContextLine(path: string): string {
  return `${DOCUMENT_KEY}${path}`;
}

export function pullRequestContextLine(url: string): string {
  return `${PULL_REQUEST_KEY}${url}`;
}

/** The one form of a pull request address (C5, T2b): no query, no subpage. */
export function isPullRequestUrl(text: string): boolean {
  const match =
    /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]*\/([A-Za-z0-9._-]+)\/pull\/[1-9][0-9]*$/u.exec(
      text,
    );
  return match != null && match[1] !== '.' && match[1] !== '..';
}

const CHANGE_FORM =
  /^Change: (\/.*) (\S+) ([0-9a-f]{12})\.\.([0-9a-f]{12}) \(([0-9]+) commits?, ([0-9]+) files?, \+([0-9]+) -([0-9]+)\)$/u;

function readChange(line: string): AskChange | null {
  const match = CHANGE_FORM.exec(line);
  if (match == null) return null;
  const [, repo, what, base, head, commits, files, added, deleted] = match;
  if (repo == null || what == null || base == null || head == null) return null;
  const change: AskChange = {
    added: Number(added),
    base,
    commits: Number(commits),
    deleted: Number(deleted),
    files: Number(files),
    head,
    repo,
    what,
  };
  return changeContextLine(change) === line ? change : null;
}

/** Read one context line. Pure. */
export function readContextLine(line: string): ContextLineRead {
  if (line.startsWith(CHANGE_KEY)) {
    const change = readChange(line);
    return change == null
      ? {flag: '--change', kind: 'malformed', line}
      : {change, kind: 'change', line};
  }
  if (line.startsWith(PULL_REQUEST_KEY)) {
    const url = line.slice(PULL_REQUEST_KEY.length);
    return isPullRequestUrl(url)
      ? {kind: 'pullRequest', line, url}
      : {flag: '--pr', kind: 'malformed', line};
  }
  if (line.startsWith(DOCUMENT_KEY)) {
    const path = line.slice(DOCUMENT_KEY.length);
    return path.startsWith('/') && oneLine(path) === path
      ? {kind: 'document', line, path}
      : {flag: '--document', kind: 'malformed', line};
  }
  return {kind: 'plain'};
}

/** A question's context, with what it carries taken apart. */
export interface AskChanges {
  /** In the order they are stored. A pull request follows its change. */
  entries: ChangeEntry[];
  /** Lines that start like one of the three forms and are not in it. */
  malformed: string[];
  /** Every other line, the malformed ones included, for a renderer to print. */
  rest: string[];
}

export function askChangesOf(context: readonly string[]): AskChanges {
  const read: AskChanges = {entries: [], malformed: [], rest: []};
  for (const line of context) {
    const entry = readContextLine(line);
    if (entry.kind === 'plain' || entry.kind === 'malformed') {
      if (entry.kind === 'malformed') read.malformed.push(line);
      read.rest.push(line);
    } else {
      read.entries.push(entry);
    }
  }
  return read;
}

/**
 * C3: why `thread ask` refuses a hand-written `--context` line, or null. The
 * pull request form is refused the same way, since it is one of the three.
 */
export function handWrittenChangeProblem(
  context: readonly string[],
): null | string {
  for (const line of context) {
    const read = readContextLine(oneLine(line));
    if (read.kind !== 'malformed') continue;
    const start = read.line.slice(0, read.line.indexOf(':') + 1);
    return `a --context line starts with "${start}", which is how a question stores what ${read.flag} gives, and it is not in that form. Give it with ${read.flag} instead, or start the line with another word`;
  }
  return null;
}

/** When a commit was written, and its first line. */
export interface CommitWords {
  /** Printed form of its date. */
  at: string;
  subject: string;
}

/** C6: a commit's words, or why they could not be read. */
export type CommitRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'read'; words: CommitWords};

/** The start and end commit of each change, by `changeKey`. */
export type ChangeCommits = ReadonlyMap<
  string,
  {end: CommitRead; start: CommitRead}
>;

export function changeKey(change: AskChange): string {
  return `${change.repo} ${change.base}..${change.head}`;
}

/** C6: how much work it is, in plain words. */
export function changeSizeWords(change: AskChange): string {
  return `${counted(change.commits, 'commit')}, ${counted(change.files, 'file')}, ${counted(change.added, 'line')} added, ${change.deleted} removed`;
}

export const START_COMMIT_LABEL = 'Start commit';
export const END_COMMIT_LABEL = 'End commit';
/** The base is not part of the change, and a reader could think it is. */
export const START_COMMIT_NOTE = 'the change begins after it';
export const SHOW_CHANGE_LABEL = 'To see it';

function commitValue(id: string, read: CommitRead | undefined): string {
  if (read == null) return `${id} (its date and subject were not read here)`;
  return read.kind === 'read'
    ? `${id}, ${read.words.at}, "${read.words.subject}"`
    : `${id} (its date and subject could not be read: ${tildeText(read.reason)})`;
}

/** One labelled line under a question. */
export interface ChangeField {
  label: string;
  value: Piece[];
}

/** The command that shows it, spelled for Justin. `id` is `Q107` or a bead id. */
export function changesCommandOf(id: string, root: FocusRoot): FocusCommand {
  return sdkCommandOf(`thread changes ${id}`, root);
}

/**
 * S5: the lines a report prints under a question that carries a change or a
 * document, in stored order, and last the command. Empty when it carries none.
 */
export function changeFields(
  entries: readonly ChangeEntry[],
  options: {commits?: ChangeCommits; id: string; root?: FocusRoot},
): ChangeField[] {
  if (entries.length === 0) return [];
  const fields = entries.flatMap((entry): ChangeField[] => {
    switch (entry.kind) {
      case 'change': {
        const {change} = entry;
        const commits = options.commits?.get(changeKey(change));
        return [
          {
            label: 'Change',
            value: [
              {strong: change.what},
              ` in ${tildeText(change.repo)}: ${changeSizeWords(change)}`,
            ],
          },
          {
            label: START_COMMIT_LABEL,
            value: [
              `${commitValue(change.base, commits?.start)} (${START_COMMIT_NOTE})`,
            ],
          },
          {
            label: END_COMMIT_LABEL,
            value: [commitValue(change.head, commits?.end)],
          },
        ];
      }
      case 'document':
        return [{label: 'Document', value: [tildeText(entry.path)]}];
      case 'pullRequest':
        return [{label: 'Pull request', value: [entry.url]}];
    }
  });
  const {caveat, command} = changesCommandOf(
    options.id,
    options.root ?? FOCUS_ROOT_NOT_RESOLVED,
  );
  return [
    ...fields,
    {
      label: SHOW_CHANGE_LABEL,
      value: [
        {code: command},
        ...(caveat == null ? [] : [` (${tildeText(caveat)})`]),
      ],
    },
  ];
}
