/**
 * `thread changes <Q id | question bead id>` (D-CHANGES S1 to S4 in the design
 * of home-base-5igc3.127; home-base-5igc3.127.1): the change a question asks
 * Justin about, in his terminal.
 *
 * - It shows the two commits the question holds, never the branch as it is
 *   now; when the branch has moved it says so first.
 * - How much work it is comes before any diff (C6).
 * - On a terminal everything goes through one pager, the one git would use.
 *   `git var GIT_PAGER` runs outside every repo, so his own setting decides
 *   and never the config of the repo that is shown. Piped: plain text, each
 *   diff the exact bytes `git diff <base> <head>` prints.
 * - Documents come before the diffs: a pager such as delta reads every line
 *   after a hunk as part of it, and a list item would show as a removed line.
 *
 * Exit: 0 shown · 1 a part of it could not be shown, or a line of the question
 * looks like a change and cannot be read · 2 the id names no one question · 3
 * the question names no change. READ-ONLY.
 */

import type {Field, OutputStyle} from '../cli-style';
import type {AskChange, ChangeEntry} from './ask-changes';
import type {BranchNow, ChangeNow} from './ask-changes-git';
import type {EnvLike} from './paths';

import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';

import {
  brList,
  describeBrFailed,
  findBeadsWorkspace,
  resolveRecordedBeadsDb,
} from '../beads/br';
import {
  BODY_COLUMN,
  fieldLabelWidth,
  fieldLines,
  outputStyle,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../cli-style';
import {writeStdoutBytes} from '../write-stdout';
import {
  askChangesOf,
  changeSizeWords,
  END_COMMIT_LABEL,
  START_COMMIT_LABEL,
  START_COMMIT_NOTE,
} from './ask-changes';
import {readChangeNow} from './ask-changes-git';
import {parseAsk, QUESTION_BEAD_TYPE} from './ask-format';
import {
  EXPORT_MAY_TRAIL,
  locatedWords,
  locateQuestionBeads,
  locateQuestionId,
  repoOfBeadsDir,
} from './question-id-locate';
import {
  parseShortId,
  QUESTION_NUMBER_FLOOR,
  questionIdLabel,
  questionIdOf,
  shortIdText,
} from './question-ids';
import {locateRelaySource} from './question-relay';
import {readSessionIndex} from './session-index';
import {newestRecord} from './session-tree';
import {tildeText} from './value-pieces';

/** The most commits a header lists; a longer change says how many more. */
const COMMITS_LISTED = 50;

interface FoundQuestion {
  beadId: string;
  description: null | string;
  issueType: string;
  labels: readonly string[];
  repo: null | string;
  status: string;
  title: string;
}

type QuestionLookup =
  | {kind: 'found'; notes: string[]; question: FoundQuestion}
  | {kind: 'refused'; reason: string};

/**
 * The databases, for an id that no export holds: br writes an export a moment
 * after it files a question. The current repo's first, then every repo the
 * sessions index knows.
 */
function questionInDatabases(
  number: number,
  options: {cwd: string; env: EnvLike},
): {found: FoundQuestion[]; problems: string[]} {
  const {cwd, env} = options;
  const places = new Map<string, null | string>();
  const problems: string[] = [];
  const own = findBeadsWorkspace(cwd);
  if (own.kind === 'found') places.set(own.db, null);
  const index = readSessionIndex(env);
  if (index.kind === 'failed') {
    problems.push(`the sessions index ${index.path}: ${index.error}`);
  }
  for (const session of index.kind === 'read' ? index.sessions : []) {
    for (const {beadsDir, repo} of session.sightings) {
      const at = resolveRecordedBeadsDb(beadsDir);
      if (at.kind === 'failed') problems.push(`${beadsDir}: ${at.reason}`);
      if (at.kind !== 'found') continue;
      if (places.get(at.db) == null) {
        places.set(at.db, repoOfBeadsDir(at.beadsDir, repo));
      }
    }
  }
  const found = new Map<string, FoundQuestion>();
  for (const [db, repo] of places) {
    const listed = brList(
      {db, env},
      {all: true, labels: [questionIdLabel(number)]},
    );
    if (listed.kind === 'failed') {
      problems.push(`${db}: ${describeBrFailed(listed)}`);
      continue;
    }
    for (const issue of listed.issues) {
      found.set(issue.id, {...issue, beadId: issue.id, repo});
    }
  }
  return {found: [...found.values()], problems};
}

function unread(problems: readonly string[]): string[] {
  return problems.length === 0
    ? []
    : [
        `Not every repo could be read, so another question may hold this id: ${problems.join('; ')}`,
      ];
}

export function findQuestion(
  typed: string,
  options: {cwd: string; env: EnvLike},
): QuestionLookup {
  const {env} = options;
  const refused = (reason: string): QuestionLookup => ({
    kind: 'refused',
    reason,
  });
  const text = typed.trim();
  const short = parseShortId(text);
  if (short?.kind === 'listPosition') {
    return refused(
      `${short.text} could be a position in a list. Every question id is Q followed by a number above ${QUESTION_NUMBER_FLOOR}; give the id shown in brackets, or the bead id`,
    );
  }
  if (short != null) {
    const located = locateQuestionId({env, number: short.number});
    const machine = located.found.filter((entry) => entry.form === 'machine');
    const [only] = machine;
    if (only != null && machine.length === 1) {
      return {
        kind: 'found',
        notes: unread(located.problems),
        question: {...only.issue, beadId: only.id, repo: only.repo},
      };
    }
    if (machine.length > 1) {
      return refused(
        `${short.text} is held by ${machine.length} questions; give the bead id of one: ${machine.map(locatedWords).join('; ')}`,
      );
    }
    const asked = questionInDatabases(short.number, options);
    const [fresh] = asked.found;
    if (fresh != null && asked.found.length === 1) {
      return {kind: 'found', notes: unread(asked.problems), question: fresh};
    }
    if (asked.found.length > 1) {
      return refused(
        `${short.text} is held by ${asked.found.length} questions; give the bead id of one: ${asked.found.map((entry) => `${entry.beadId} "${entry.title}"`).join('; ')}`,
      );
    }
    const problems = [...new Set([...located.problems, ...asked.problems])];
    return refused(
      `no known repo holds ${short.text}${problems.length === 0 ? '' : `, and some could not be read: ${problems.join('; ')}`}`,
    );
  }
  if (!/^[A-Za-z0-9][\w.-]*$/u.test(text)) {
    return refused(
      `${JSON.stringify(typed)} is not a question id; give one like ${shortIdText(131)}, or a bead id`,
    );
  }
  const located = locateQuestionBeads({env, ids: [text]});
  const newest = newestRecord(located.found.get(text) ?? []);
  if (newest != null) {
    return {
      kind: 'found',
      notes: [],
      question: {...newest.issue, beadId: text, repo: null},
    };
  }
  const source = locateRelaySource(text, env);
  return source.kind === 'refused'
    ? refused(`${source.reason}. ${EXPORT_MAY_TRAIL}`)
    : {
        kind: 'found',
        notes: [],
        question: {
          ...source.issue,
          beadId: text,
          repo: source.candidate.repo,
        },
      };
}

// ---------------------------------------------------------------------------
// What is shown
// ---------------------------------------------------------------------------

type DocumentRead =
  | {bytes: number; kind: 'notText'}
  | {kind: 'failed'; reason: string}
  | {kind: 'text'; text: string};

type ShownPart =
  | {
      change: AskChange;
      kind: 'change';
      line: string;
      read: ReturnType<typeof readChangeNow>;
    }
  | {kind: 'document'; line: string; path: string; read: DocumentRead}
  | {kind: 'pullRequest'; line: string; url: string};

function readDocument(path: string): DocumentRead {
  try {
    const bytes = readFileSync(path);
    return bytes.includes(0)
      ? {bytes: bytes.length, kind: 'notText'}
      : {kind: 'text', text: bytes.toString('utf-8')};
  } catch (error) {
    return {
      kind: 'failed',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function readParts(
  entries: readonly ChangeEntry[],
  options: {color: boolean; env: EnvLike; timeZone?: string},
): ShownPart[] {
  return entries.map((entry) => {
    switch (entry.kind) {
      case 'change':
        return {...entry, read: readChangeNow(entry.change, options)};
      case 'document':
        return {...entry, read: readDocument(entry.path)};
      case 'pullRequest':
        return entry;
    }
  });
}

function partFailed(part: ShownPart): boolean {
  return part.kind !== 'pullRequest' && part.read.kind === 'failed';
}

function commitWords(n: number): string {
  return `${n} commit${n === 1 ? '' : 's'}`;
}

/** S3: what became of the branch since, or null when there is nothing to say. */
export function branchWords(branch: BranchNow): null | string {
  switch (branch.kind) {
    case 'same':
    case 'notABranch':
      return null;
    case 'deleted':
      return `The branch ${branch.name} is no longer there. This is the change it held when you were asked.`;
    case 'notKnown':
      return `Whether ${branch.name} has moved since you were asked is not known: ${tildeText(branch.reason)}`;
    case 'moved': {
      const parts = [
        ...(branch.added === 0
          ? []
          : [`${commitWords(branch.added)} on it now that this does not show`]),
        ...(branch.gone === 0
          ? []
          : [`${commitWords(branch.gone)} shown here no longer on it`]),
      ];
      return `${branch.name} has moved since you were asked: ${parts.join(', and ')}. Below is the change you were asked about. For the newest: ${branch.command}`;
    }
  }
}

function changeSection(
  part: Extract<ShownPart, {kind: 'change'}>,
  heading: string,
  style: OutputStyle,
): string[] {
  const {color, width} = style;
  const {change, read} = part;
  const body = (text: string): string =>
    wrapHanging(text, {hang: BODY_COLUMN, indent: BODY_COLUMN, width});
  const header = sectionHeader(`${heading}: ${change.what}`, {
    color,
    emoji: '🔀',
  });
  if (read.kind === 'failed') {
    return [
      header,
      body(
        `${paint('This change cannot be shown:', ['bold', 'red'], color)} ${tildeText(read.reason)}.`,
      ),
      body(
        `The question holds ${change.base}..${change.head} of ${change.what} in ${tildeText(change.repo)}: ${changeSizeWords(change)}.`,
      ),
    ];
  }
  const {now} = read;
  const commit = (at: ChangeNow['end']): string =>
    `${at.id.slice(0, change.head.length)}\n${at.at}\n${at.subject}`;
  const size: Field[] = [
    {label: 'Repo', value: tildeText(change.repo)},
    {label: 'Commits', value: String(now.commits.length)},
    {
      label: 'Files',
      value: `${now.size.files}${now.binary === 0 ? '' : ` (${now.binary} not text, so without a line count)`}`,
    },
    {
      label: 'Lines',
      value: `${now.size.added} added, ${now.size.deleted} removed`,
    },
  ];
  const ends: Field[] = [
    {
      label: START_COMMIT_LABEL,
      value: `${commit(now.start)}\n(${START_COMMIT_NOTE})`,
    },
    {label: END_COMMIT_LABEL, value: commit(now.end)},
  ];
  const labelWidth = fieldLabelWidth([...size, ...ends]);
  const field = (entry: Field[]): string =>
    fieldLines(entry, {color, indent: BODY_COLUMN, labelWidth, width});
  const listed = now.commits.slice(0, COMMITS_LISTED);
  const more = now.commits.length - listed.length;
  const words = branchWords(now.branch);
  return [
    header,
    words == null ? '' : body(paint(`⚠️ ${words}`, ['bold', 'yellow'], color)),
    field(size),
    ...ends.map((end) => field([end])),
    body(paint('Its commits, newest first:', ['bold'], color)),
    ...listed.map((entry) =>
      wrapHanging(
        `${paint(entry.id.slice(0, change.head.length), ['cyan'], color)}  ${entry.at}\n${entry.subject}`,
        {hang: stepColumn(1), indent: stepColumn(1), width},
      ),
    ),
    more === 0
      ? ''
      : body(`${commitWords(more)} more, older than these, not listed here.`),
  ];
}

function documentSection(
  part: Extract<ShownPart, {kind: 'document'}>,
  heading: string,
  style: OutputStyle,
): string[] {
  const {color, width} = style;
  const {path, read} = part;
  const body = (text: string): string =>
    wrapHanging(text, {hang: BODY_COLUMN, indent: BODY_COLUMN, width});
  const head = [
    sectionHeader(`${heading}: ${basename(path)}`, {color, emoji: '📄'}),
    fieldLines([{label: 'Path', value: path}], {
      color,
      indent: BODY_COLUMN,
      width: null,
    }),
  ];
  switch (read.kind) {
    case 'failed':
      return [
        ...head,
        body(
          `${paint('This document cannot be shown:', ['bold', 'red'], color)} ${read.reason}`,
        ),
      ];
    case 'notText':
      return [
        ...head,
        body(
          `It is not a text file (${read.bytes} bytes). Open it by its path.`,
        ),
      ];
    case 'text':
      return [
        ...head,
        // Piped, its own bytes. On a terminal it is wrapped at the body's
        // indent, and no control character of it reaches the screen.
        color || width != null
          ? read.text
              .trimEnd()
              .split('\n')
              .map((line) => body(line.replaceAll(/[^\P{Cc}\t]/gu, '')))
              .join('\n')
          : read.text.trimEnd(),
      ];
  }
}

/** The whole output: text, then each diff's own bytes. */
export function renderChanges(input: {
  id: string;
  malformed: readonly string[];
  notes: readonly string[];
  parts: readonly ShownPart[];
  question: FoundQuestion;
  style: OutputStyle;
}): Buffer {
  const {id, parts, question, style} = input;
  const {color, width} = style;
  const body = (text: string): string =>
    wrapHanging(text, {hang: BODY_COLUMN, indent: BODY_COLUMN, width});
  const changes = parts.filter((part) => part.kind === 'change');
  const documents = parts.filter((part) => part.kind === 'document');
  const links = parts.filter((part) => part.kind === 'pullRequest');
  const nth = (what: string, index: number, of: number): string =>
    of === 1 ? what : `${what} ${index + 1} of ${of}`;
  const sections: string[][] = [
    [
      sectionHeader(`What ${id} asks about`, {color, emoji: '🔎'}),
      body(paint(question.title, ['bold'], color)),
      fieldLines(
        [
          {label: 'Question', value: question.beadId},
          ...links.map((part) => ({label: 'Pull request', value: part.url})),
        ],
        {color, indent: BODY_COLUMN, width: null},
      ),
      links.length === 0
        ? ''
        : body(
            'A pull request shows its branch as it is now. Below are the commits you were asked about.',
          ),
      ...input.notes.map((note) => body(`⚠️ ${note}`)),
      ...input.malformed.map((line) =>
        body(
          `⚠️ This line of the question looks like one that names a change, and cannot be read as one: ${line}`,
        ),
      ),
    ],
    ...changes.map((part, index) =>
      changeSection(part, nth('Change', index, changes.length), style),
    ),
    ...documents.map((part, index) =>
      documentSection(part, nth('Document', index, documents.length), style),
    ),
  ];
  const chunks: Buffer[] = [
    Buffer.from(`\n${spacedList(sections.map(spacedList))}\n`),
  ];
  for (const [index, part] of changes.entries()) {
    if (part.read.kind === 'failed') continue;
    // At the left edge: a pager reads an indented line after a hunk as code.
    const title = `The diff${changes.length === 1 ? '' : ` of change ${index + 1} of ${changes.length}`}: ${part.change.what}, ${part.change.base}..${part.change.head}`;
    chunks.push(
      Buffer.from(`\n${paint(title, ['bold', 'accent'], color)}\n\n`),
      part.read.now.diff,
    );
  }
  return Buffer.concat(chunks);
}

/** Git's own choice of pager, read outside every repo. Null: could not be read. */
function pagerOf(env: EnvLike): null | string {
  const run = spawnSync('git', ['var', 'GIT_PAGER'], {
    cwd: '/',
    encoding: 'utf-8',
    env: Object.fromEntries(
      Object.entries(env).filter(([name]) => name !== 'GIT_DIR'),
    ) as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
  });
  return run.status === 0 ? run.stdout.trim() : null;
}

/** Print through the pager; straight to the terminal when it cannot run. */
async function page(content: Buffer, env: EnvLike): Promise<void> {
  const pager = pagerOf(env);
  if (pager != null && pager !== '' && pager !== 'cat') {
    // Ctrl-C belongs to the pager while it is open, as with git.
    const ignore = (): void => undefined;
    process.on('SIGINT', ignore);
    const run = spawnSync('/bin/sh', ['-c', pager], {
      // What git sets for a pager that has no settings of its own.
      env: {LESS: 'FRX', LV: '-c', ...env} as NodeJS.ProcessEnv,
      input: content,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    process.off('SIGINT', ignore);
    if (run.status !== 126 && run.status !== 127 && run.pid !== 0) return;
    console.error(`thread changes: the pager "${pager}" could not run.`);
  }
  await writeStdoutBytes(content);
}

/** `--json`, for the Triage app: every part, read or with why it was not. */
function jsonOf(input: {
  id: string;
  malformed: readonly string[];
  notes: readonly string[];
  parts: readonly ShownPart[];
  question: FoundQuestion;
}): object {
  const {id, malformed, notes, parts, question} = input;
  return {
    changes: parts
      .filter((part) => part.kind === 'change')
      .map(({change, line, read}) => ({
        ...change,
        line,
        now:
          read.kind === 'failed'
            ? null
            : {...read.now, diff: read.now.diff.toString('utf-8')},
        reason: read.kind === 'failed' ? read.reason : null,
      })),
    documents: parts
      .filter((part) => part.kind === 'document')
      .map(({line, path, read}) => ({
        line,
        path,
        reason:
          read.kind === 'failed'
            ? read.reason
            : read.kind === 'notText'
              ? 'it is not a text file'
              : null,
        text: read.kind === 'text' ? read.text : null,
      })),
    malformed,
    notes,
    pullRequests: parts
      .filter((part) => part.kind === 'pullRequest')
      .map((part) => part.url),
    question: {
      beadId: question.beadId,
      id,
      repo: question.repo,
      status: question.status,
      title: question.title,
    },
    version: 1,
  };
}

export async function runThreadChanges(options: {
  cwd?: string;
  env?: EnvLike;
  json: boolean;
  /** Page the output. Default: when stdout is a terminal. */
  paged?: boolean;
  style?: OutputStyle;
  target: string;
  timeZone?: string;
}): Promise<0 | 1 | 2 | 3> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const style = options.style ?? outputStyle(process.stdout);
  const looked = findQuestion(options.target, {cwd, env});
  if (looked.kind === 'refused') {
    console.error(`thread changes: ${looked.reason.replace(/\.$/u, '')}.`);
    return 2;
  }
  const {notes, question} = looked;
  const number = questionIdOf(question.labels);
  const id =
    number.kind === 'one' ? shortIdText(number.number) : question.beadId;
  if (question.issueType !== QUESTION_BEAD_TYPE) {
    console.error(
      `thread changes: ${question.beadId} is a ${question.issueType}, not a question.`,
    );
    return 2;
  }
  const parsed = parseAsk(question.description);
  if (!parsed.ok) {
    console.error(
      `thread changes: ${id} is not in the form thread ask writes (${parsed.reason}), so whether it names a change is not known.`,
    );
    return 1;
  }
  const {entries, malformed} = askChangesOf(parsed.ask.context);
  if (entries.length === 0) {
    const [line] = malformed;
    console.error(
      line == null
        ? `thread changes: ${id} names no change and no document.`
        : `thread changes: ${id} has a line that looks like one that names a change, and it cannot be read as one: ${line}`,
    );
    return line == null ? 3 : 1;
  }
  const parts = readParts(entries, {
    color: style.color && !options.json,
    env,
    ...(options.timeZone == null ? {} : {timeZone: options.timeZone}),
  });
  const shown = {id, malformed, notes, parts, question};
  if (options.json) {
    await writeStdoutBytes(
      Buffer.from(`${JSON.stringify(jsonOf(shown), null, 2)}\n`),
    );
  } else {
    const content = renderChanges({...shown, style});
    if (options.paged ?? process.stdout.isTTY === true)
      await page(content, env);
    else await writeStdoutBytes(content);
  }
  return malformed.length > 0 || parts.some(partFailed) ? 1 : 0;
}
