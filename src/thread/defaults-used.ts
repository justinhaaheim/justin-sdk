/**
 * `thread defaults-used [--chain <name|bead|session>] [--request <id>]
 * [--json]` (home-base-qzftf.34 DU4): every question whose default a session
 * used because Justin did not answer (`thread default-used`, DU1), so he can
 * find them after they left his inbox. Each shows the question, the default
 * that was used, when, the session that went ahead, the request it is filed
 * under, and his answer when he answered it afterwards (DU5).
 *
 * WHERE: every export the sessions index knows (locateLabelledBeads), the
 * label `default-used`. `--chain` keeps the questions of that chain's sessions
 * (filed under one of their beads, or carrying one of their `sid:` labels);
 * `--request` keeps those filed for that request (its `to:` label, or the
 * old shape, a child of it). Newest first.
 *
 * "None" means checked: an export or a chain that could not be read is said
 * by name and the exit is 1 (critical rule 7). home-base-qzftf.34.2 F3: each
 * repo that could not be read is named with why, and "No question has had its
 * default used" prints only when every repo was read; otherwise the line says
 * how many repos were not read. A question labelled
 * `default-used` whose close reason does not read back as a mark is listed
 * with that close reason, never dropped.
 *
 * Exit: 0 listed (or none) · 1 something could not be read · 2 usage.
 */

import type {EnvLike} from './paths';
import type {TreeIssue} from './session-tree';

import {writeStdout} from '../write-stdout';
import {parseInstant} from './answer-store';
import {
  DEFAULT_USED_LABEL,
  type DefaultUsedMark,
  parseAnswerAfterDefault,
  parseDefaultUsedReason,
} from './ask-format';
import {
  realChainWalkReaders,
  registryChainNames,
  resolveChainStart,
  walkChain,
} from './chain-walk';
import {locateLabelledBeads, type UnreadExport} from './question-id-locate';
import {questionIdOf, shortIdText} from './question-ids';
import {requestIdOfToLabel} from './session-bead';

export interface DefaultsUsedOptions {
  /** `--chain`: a chain name, session bead or session id. */
  chain: null | string;
  cwd?: string;
  env: EnvLike;
  /** `--request`: a request bead id. */
  request: null | string;
}

/** One question in the list (`--json` prints these keys, null = not established). */
export interface DefaultUsedEntry {
  /** His answer after the default was used (DU5), or null. */
  answerAfter: null | string;
  closeReason: null | string;
  /** When its timer ran out. */
  deadline: null | string;
  defaultText: null | string;
  questionBead: string;
  repo: string;
  /** The requests it is filed for. */
  requests: string[];
  /** The session bead that went ahead. */
  sessionBead: null | string;
  shownId: null | string;
  title: string;
  /** When the session went ahead. */
  usedAt: null | string;
}

export interface DefaultsUsedOutcome {
  entries: DefaultUsedEntry[];
  exitCode: 0 | 1 | 2;
  /**
   * home-base-qzftf.34.2 F3: the sessions index could not be read, so which
   * repos there are is unknown; null when it was read.
   */
  indexProblem: null | string;
  /** What could not be read; non-empty means the list may be incomplete. */
  problems: string[];
  /** How many repos' exports were read whole. */
  readRepos: number;
  /** F3: each repo export that could not be read, and why. */
  unread: UnreadExport[];
  /** A usage refusal (exit 2), or null. */
  usage: null | string;
}

const SID_PREFIX = 'sid:';

function markOf(issue: TreeIssue): {
  answerAfter: null | string;
  mark: DefaultUsedMark | null;
} {
  const after = parseAnswerAfterDefault(issue.closeReason);
  if (after != null) return {answerAfter: after.text, mark: after.mark};
  return {answerAfter: null, mark: parseDefaultUsedReason(issue.closeReason)};
}

function entryOf(found: {issue: TreeIssue; repo: string}): DefaultUsedEntry {
  const {issue, repo} = found;
  const {answerAfter, mark} = markOf(issue);
  const id = questionIdOf(issue.labels);
  const requests = [
    ...issue.labels
      .map(requestIdOfToLabel)
      .filter((value): value is string => value != null),
  ];
  return {
    answerAfter,
    closeReason: issue.closeReason,
    deadline: mark?.deadline ?? null,
    defaultText: mark?.defaultText ?? null,
    questionBead: issue.id,
    repo,
    requests,
    sessionBead: mark?.session ?? null,
    shownId: id.kind === 'one' ? shortIdText(id.number) : null,
    title: issue.title,
    usedAt: mark?.usedAt ?? null,
  };
}

/** The chain's session beads and session ids, or why they could not be read. */
function chainMembers(
  options: DefaultsUsedOptions,
  chain: string,
):
  | {beads: Set<string>; kind: 'read'; problems: string[]; sids: Set<string>}
  | {kind: 'failed'; reason: string} {
  const {env} = options;
  const readers = realChainWalkReaders({
    cwd: options.cwd ?? process.cwd(),
    env,
  });
  const start = resolveChainStart({env, readers, value: chain});
  if (start.kind === 'failed') return start;
  const walk = walkChain(start.beadId, readers, {
    chainNameOfRoot: registryChainNames(env),
  });
  if (walk.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the chain could not be read: ${walk.reason}`,
    };
  }
  return {
    beads: new Set(walk.members.map((member) => member.beadId)),
    kind: 'read',
    problems:
      walk.kind === 'incomplete'
        ? walk.problems.map((problem) => `the chain: ${problem}`)
        : [],
    sids: new Set(
      walk.members
        .map((member) => member.sessionId)
        .filter((value): value is string => value != null),
    ),
  };
}

/** One repo export that could not be read, as a problem line. */
function unreadLine(entry: UnreadExport): string {
  // A read failure's reason already names the path; a broken line's does not.
  return entry.reason.includes(entry.path)
    ? `${entry.repo}: ${entry.reason}`
    : `${entry.repo}: ${entry.reason} (${entry.path})`;
}

/** The list, read and filtered; prints nothing. */
export function listDefaultsUsed(
  options: DefaultsUsedOptions,
): DefaultsUsedOutcome {
  const {env} = options;
  const request = options.request?.trim() ?? null;
  if (request === '') {
    return {
      entries: [],
      exitCode: 2,
      indexProblem: null,
      problems: [],
      readRepos: 0,
      unread: [],
      usage: '--request needs a request bead id',
    };
  }
  const located = locateLabelledBeads({env, label: DEFAULT_USED_LABEL});
  const {indexProblem, readRepos, unread} = located;
  // F3: each repo that could not be read is named, with why.
  const problems = [
    ...(indexProblem == null ? [] : [indexProblem]),
    ...unread.map(unreadLine),
  ];
  let found = located.found;
  if (options.chain != null) {
    const members = chainMembers(options, options.chain);
    if (members.kind === 'failed') {
      return {
        entries: [],
        exitCode: 1,
        indexProblem,
        problems: [members.reason, ...problems],
        readRepos,
        unread,
        usage: null,
      };
    }
    problems.push(...members.problems);
    found = found.filter(
      ({issue}) =>
        issue.parentIds.some((parent) => members.beads.has(parent)) ||
        issue.labels.some(
          (label) =>
            label.startsWith(SID_PREFIX) &&
            members.sids.has(label.slice(SID_PREFIX.length)),
        ),
    );
  }
  // A request's questions: its `to:` label, or the old shape, a child of it.
  const entries = found
    .filter(
      ({issue}) =>
        request == null ||
        issue.parentIds.includes(request) ||
        issue.labels.some((label) => requestIdOfToLabel(label) === request),
    )
    .map(entryOf);
  // Newest first; a mark whose time cannot be read goes last.
  const when = (entry: DefaultUsedEntry): number =>
    parseInstant(entry.usedAt) ?? 0;
  entries.sort((a, b) => {
    const byTime = when(b) - when(a);
    return byTime !== 0
      ? byTime
      : a.questionBead.localeCompare(b.questionBead, 'en', {numeric: true});
  });
  return {
    entries,
    exitCode: problems.length > 0 ? 1 : 0,
    indexProblem,
    problems,
    readRepos,
    unread,
    usage: null,
  };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * F3: what was not read, in words: how many repos, and whether the sessions
 * index or the chain could not be read. Null when everything was read.
 */
function notReadWords(outcome: DefaultsUsedOutcome): null | string {
  if (outcome.problems.length === 0) return null;
  const parts: string[] = [];
  const repos = new Set(outcome.unread.map((entry) => entry.repo)).size;
  if (repos > 0)
    parts.push(`${plural(repos, 'repo', 'repos')} could not be read`);
  if (outcome.indexProblem != null) {
    parts.push(
      'the sessions index could not be read, so which repos there are is unknown',
    );
  }
  const other =
    outcome.problems.length -
    outcome.unread.length -
    (outcome.indexProblem == null ? 0 : 1);
  if (other > 0) parts.push('the chain could not be read whole');
  return parts.join('; ');
}

/** The lines `thread defaults-used` prints for `outcome`. */
export function defaultsUsedLines(outcome: DefaultsUsedOutcome): string[] {
  if (outcome.usage != null) return [`thread defaults-used: ${outcome.usage}`];
  const lines: string[] = [];
  const notRead = notReadWords(outcome);
  if (outcome.entries.length === 0) {
    // F3: the none-found line is a claim only when every repo was read.
    lines.push(
      notRead == null
        ? `No question has had its default used (all ${plural(outcome.readRepos, 'repo', 'repos')} read).`
        : `No question found whose default was used, but ${notRead} (below), so there may be some.`,
    );
  } else {
    lines.push(
      `Questions whose default was used because no answer came in time: ${outcome.entries.length}`,
    );
  }
  for (const entry of outcome.entries) {
    const who = `${entry.questionBead}${entry.shownId == null ? '' : ` [${entry.shownId}]`}`;
    lines.push('', `  ${who} ${entry.title}`);
    if (entry.defaultText == null) {
      lines.push(
        `    ⚠️ The mark could not be read. Close reason: ${entry.closeReason ?? 'none recorded'}`,
      );
    } else {
      lines.push(
        `    Default used:  ${entry.defaultText}`,
        `    When:          ${entry.usedAt ?? '?'} (no answer by ${entry.deadline ?? '?'})`,
        `    Session:       ${entry.sessionBead ?? '?'}`,
      );
    }
    lines.push(
      `    Request:       ${entry.requests.length === 0 ? 'none' : entry.requests.join(', ')}`,
      `    Repo:          ${entry.repo}`,
    );
    if (entry.answerAfter != null) {
      lines.push(`    Answered later: ${entry.answerAfter}`);
    }
  }
  if (notRead != null) {
    lines.push(
      '',
      `⚠️ ${notRead}, so the list may be missing questions:`,
      ...outcome.problems.map((problem) => `  ${problem}`),
    );
  }
  return lines;
}

/** `thread defaults-used`: list, print, return the exit code. */
export async function runThreadDefaultsUsed(
  options: DefaultsUsedOptions & {json: boolean},
): Promise<number> {
  const outcome = listDefaultsUsed(options);
  if (options.json && outcome.usage == null) {
    await writeStdout(
      `${JSON.stringify({entries: outcome.entries, indexProblem: outcome.indexProblem, problems: outcome.problems, readRepos: outcome.readRepos, unread: outcome.unread}, null, 2)}\n`,
    );
  } else if (outcome.exitCode === 2) {
    console.error(defaultsUsedLines(outcome).join('\n'));
  } else {
    await writeStdout(`${defaultsUsedLines(outcome).join('\n')}\n`);
  }
  return outcome.exitCode;
}
