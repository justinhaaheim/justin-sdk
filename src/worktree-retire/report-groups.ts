/**
 * THE LIST Justin decides on, as data (home-base-qxz04.31.3): every worktree of
 * a plan in exactly one group, by what his yes would do with it. Pure: nothing
 * is read here. report-page.ts turns it into the page.
 *
 *   as it is   nothing holds it and nothing has to happen first
 *   step       nothing holds it, but something is kept or cleared first
 *   remote     its commits are on the remote and not merged
 *   agree      a check holds it, and the verdicts file calls what was found junk
 *   stays      everything else, by its first reason
 *   removed    it was removed since the plan was made, and a record says so
 *
 * Whether a worktree goes is asked of `decide` (accept.ts), the same function
 * `finish --plan --verdicts` asks, so the page cannot promise something else.
 * Groups inside "agree" and "stays" come from what the holds say, never from a
 * repo's name.
 */

import type {Verdict} from './accept';
import type {JudgedPlan} from './backlog';
import type {CheckId, Hold, WorktreeEvidence} from './evidence-types';
import type {Plan} from './plan';

import {basename, dirname} from 'path';

import {formatCount} from '../worktree-salvage/save';
import {decide} from './accept';
import {withoutSlash} from './contents';
import {HOLDS_KEYS} from './key-files';
import {nameKey} from './names';
import {type WhatGoes, whatGoes} from './what-goes';

export interface ReportRow {
  /** The other reasons it stays. Under "agree", `details` names everything. */
  also: string[];
  /** What was found, one line each. Empty for a worktree nothing holds. */
  details: string[];
  evidence: WorktreeEvidence;
  /** The same answer the dry run of finish prints. */
  goes: WhatGoes;
  repoName: string;
  repoRoot: string;
  /** What happens before the removal, one line each. */
  steps: string[];
  /** Null when no verdict has anything to say about it. */
  verdict: {state: 'judged' | 'not judged' | 'out of date'; why: string} | null;
  /** `<repo>/<name>`. */
  worktree: string;
}

export interface ReportSection {
  /** One sentence for the whole section. */
  explain: string;
  rows: ReportRow[];
  title: string;
}

export interface ReportGroups {
  agree: ReportSection[];
  asIs: ReportRow[];
  remote: ReportRow[];
  /** Already removed, so it neither goes nor stays (K8). */
  removed: ReportRow[];
  stays: ReportSection[];
  step: ReportRow[];
  total: number;
  unreadRepos: {error: string; repoName: string}[];
}

/** Every worktree that one yes would remove. */
export function goingRows(groups: ReportGroups): ReportRow[] {
  return [
    ...groups.asIs,
    ...groups.step,
    ...groups.remote,
    ...groups.agree.flatMap((section) => section.rows),
  ];
}

export function stayingRows(groups: ReportGroups): ReportRow[] {
  return groups.stays.flatMap((section) => section.rows);
}

// ── What a hold is about, in plain words ─────────────────────────────────────

/** A hold with an accept key was read whole, so its text (a task's title) says nothing here. */
function isUnchecked(entry: Hold): boolean {
  return (
    entry.acceptKey == null &&
    !entry.detail.startsWith('on the keep list') &&
    /could not (?:check|be read|be searched)/u.test(entry.detail)
  );
}

/** The folder or file a C7 or C9 hold names. */
function pathOfHold(entry: Hold): string {
  return withoutSlash(
    entry.check === 'C7'
      ? (entry.detail.split('/ is ')[0] ?? entry.detail)
      : (entry.detail.split(': ')[0] ?? entry.detail),
  );
}

/** Known names of what tools write. Any other path is named as it is. */
const KNOWN_FILES: Record<string, string> = {
  '.DS_Store': 'Finder’s own view settings (.DS_Store)',
  '.bac-browser': 'Logs and screenshots of browser sessions (.bac-browser/)',
  '.env.local': 'Local settings that differ from the main folder (.env.local)',
  '.xcode-derived-data': 'Xcode build output (.xcode-derived-data/)',
  artifacts: 'Screenshots and logs of test runs (artifacts/)',
  build: 'Build output (build/)',
  dist: 'Build output (dist/)',
  'fixtures/generated': 'Generated test files (fixtures/generated/)',
  'settings.local.json':
    'Claude Code permissions given there (settings.local.json)',
};

function filesCause(path: string): string {
  const name = basename(path);
  const two = `${basename(dirname(path))}/${name}`;
  return KNOWN_FILES[two] ?? KNOWN_FILES[name] ?? `Files in ${two}`;
}

const DEBUG_SYMBOLS = 'Debug symbols of a release build';
const BUILT_APP = 'A built app';

function builtCause(detail: string): string {
  const found = detail.replace(/^.*holds built things: /u, '');
  return found
    .split(', ')
    .filter((item) => !item.startsWith('and '))
    .every((item) => item.endsWith('.dSYM'))
    ? DEBUG_SYMBOLS
    : BUILT_APP;
}

const TASK = 'An open task still names a file in it';
const CHANGE = 'An uncommitted change';
const SET_ASIDE = 'Edits that a commit hook set aside';
const REPO = 'Another repository inside it';
const KEYS = 'Files that can hold keys or passwords';

/** What a hold that can be accepted is about: the title of its group. */
function causeOf(entry: Hold): string {
  if (entry.check === 'C17') return TASK;
  if (entry.check === 'C6') return CHANGE;
  if (entry.check === 'C4') return SET_ASIDE;
  if (entry.check === 'C7') return REPO;
  if (entry.detail.includes(`: ${HOLDS_KEYS}`)) return KEYS;
  return entry.detail.includes('holds built things: ')
    ? builtCause(entry.detail)
    : filesCause(pathOfHold(entry));
}

/** A worktree with several causes is listed under the first of these it has. */
const CAUSE_ORDER = [
  TASK,
  CHANGE,
  KEYS,
  SET_ASIDE,
  BUILT_APP,
  REPO,
  DEBUG_SYMBOLS,
];

function is(...checks: CheckId[]): (entry: Hold) => boolean {
  return (entry) => checks.includes(entry.check);
}

/** Why a worktree stays, first match first. */
const REASONS: {
  explain: string;
  has: (entry: Hold) => boolean;
  title: string;
}[] = [
  {
    explain:
      'Somebody decided that it stays. The line under each one says why.',
    has: (entry) => entry.check === 'C17' && entry.acceptKey == null,
    title: 'Kept on purpose',
  },
  {
    explain:
      'At least one commit is not in main and not on the remote. Somebody has to merge it or drop it first.',
    has: is('C2', 'C3', 'C8'),
    title: 'It holds work that is saved nowhere else',
  },
  {
    explain: 'The weekly justin-sdk update made it, and removes it itself.',
    has: (entry) => entry.check === 'C1' && entry.detail.includes('sweep'),
    title: 'It belongs to the weekly justin-sdk update',
  },
  {
    explain: 'A Claude session or another program has it open.',
    has: (entry) =>
      is('C11', 'C12')(entry) ||
      (entry.check === 'C1' && entry.detail.includes('runs from it')),
    title: 'It is in use now',
  },
  {
    explain: 'The daily clean-up takes it once nobody has used it for 3 days.',
    has: is('C14'),
    title: 'It was used in the last 3 days',
  },
  {
    explain:
      'A session that worked there has an open request or question. It can go when that is closed.',
    has: is('C15'),
    title: 'Its session still has an open request or question',
  },
  {
    explain:
      'An open task names a file or folder in it that git does not keep.',
    has: is('C17'),
    title: TASK,
  },
  {
    explain:
      'It is not in git yet. Somebody has to merge the change, or call it junk.',
    has: is('C6'),
    title: CHANGE,
  },
  {
    explain: 'Something was started there with git and not finished.',
    has: is('C4', 'C5'),
    title: 'Something in it is half done',
  },
  {
    explain:
      'A worktree is deleted with everything in it. The one inside goes first, by its own checks, or both stay.',
    has: (entry) =>
      entry.check === 'C7' &&
      /\/ is an?(?:other)? worktree of /u.test(entry.detail),
    title: 'Another worktree lies inside it',
  },
  {
    explain:
      'These files are not in git, not in the project’s main folder, and nobody has judged them yet.',
    has: is('C7', 'C9'),
    title: 'It has files that nobody has judged yet',
  },
  {
    explain: 'It would stop working if the worktree went.',
    has: is('C13'),
    title: 'Something on this Mac points into it',
  },
  {
    explain: 'macOS would refuse to delete a part of it.',
    has: is('C10'),
    title: 'It cannot be deleted whole',
  },
  {
    explain: 'The line under each one says what is odd about it.',
    has: is('C1', 'C16'),
    title: 'It is not a normal worktree',
  },
];
const UNCHECKED = {
  explain: 'A check could not run, so nobody knows whether it is safe.',
  title: 'It could not be checked',
};

const SAME_NAME = {
  explain:
    'A judgement was given for a name that two worktrees of one project share, so it could mean either one. Both stay.',
  title: 'Two worktrees have the same name',
};
const GONE = {
  explain:
    'There is nothing left to delete. No record of this command says who removed it.',
  title: 'Its folder is not there any more',
};

const BACK = {
  explain:
    'It was removed after this list was made, and somebody brought it back. A new list can offer it again.',
  title: 'It was brought back after it was removed',
};

const UNSURE = {
  explain:
    'It may have been removed before and brought back. It stays until that record can be read again. The top of this page says which one it is.',
  title: 'A record of an earlier removal does not read',
};

function reasonOf(entry: Hold): {explain: string; title: string} {
  return isUnchecked(entry)
    ? UNCHECKED
    : (REASONS.find((reason) => reason.has(entry)) ?? UNCHECKED);
}

const SHOWN = 4;

function firstFew(items: readonly string[]): string[] {
  const rest = items.length - SHOWN;
  return rest > 0 ? [...items.slice(0, SHOWN), `and ${rest} more`] : [...items];
}

/** What was found, in lines a person can read. The repositories inside are in `goes`. */
function detailLines(evidence: WorktreeEvidence): string[] {
  const holds = evidence.holds.filter((entry) => entry.check !== 'C7');
  const tasks = holds.filter(
    (entry) => entry.check === 'C17' && entry.acceptKey != null,
  );
  const lines = firstFew(
    tasks.map((entry) => {
      const [, bead, title, path] =
        /^the open bead (\S+) \((.*)\) names (.+) in it$/su.exec(
          entry.detail,
        ) ?? [];
      return path == null ? entry.detail : `${path}: “${title}” (${bead})`;
    }),
  );
  for (const entry of holds) {
    if (tasks.includes(entry)) continue;
    // The date itself is on every row.
    if (entry.check === 'C14' && !isUnchecked(entry)) continue;
    if (entry.check !== 'C6' || evidence.changes == null) {
      lines.push(
        entry.detail.replace(', and nothing shows it can be made again', ''),
      );
      continue;
    }
    const paths =
      evidence.uncommitted?.ok === true
        ? evidence.uncommitted.value.map((line) => line.replace(/^\S+ /u, ''))
        : ['could not check'];
    lines.push(
      `${formatCount(paths.length, 'changed or new file')}: ${firstFew(paths).join(', ')}`,
    );
    const {inMain} = evidence.changes;
    const already = inMain.ok
      ? inMain.value.filter((file) => file.inMain).length
      : 0;
    lines.push(
      inMain.ok
        ? `Already in main, word for word: ${already} of ${inMain.value.length}`
        : `Already in main, word for word: could not check (${inMain.error})`,
    );
  }
  return lines;
}

const STEPS: Record<string, string> = {
  'clear stale lock': 'The lock of a Claude session that has ended is cleared',
  'drop bun.lock change':
    'Only bun.lock changed, by an install. The change is saved in the record',
  'keep commits':
    'Commits that no branch here has get a name, so git keeps them',
};

function verdictOf(
  evidence: WorktreeEvidence,
  own: readonly Verdict[],
): ReportRow['verdict'] {
  const keys = [
    evidence.acceptKey,
    ...evidence.holds.map((entry) => entry.acceptKey),
  ].filter((key) => key != null);
  const [entry] = own;
  if (entry == null) {
    return keys.length === 0
      ? null
      : {state: 'not judged', why: 'Not judged yet'};
  }
  const current = own.filter(
    (one) => one.key != null && keys.includes(one.key),
  );
  const whole = own.find((one) => one.key == null && one.verdict !== 'junk');
  const [said] = [...current, ...(whole == null ? [] : [whole])];
  if (said == null) {
    return {
      state: 'out of date',
      why: `The judgement is out of date, because the files changed since: “${entry.why}”`,
    };
  }
  const whys = [...new Set(current.map((one) => one.why))];
  return {state: 'judged', why: whys.length > 0 ? whys.join(' ') : said.why};
}

function sections(
  entries: readonly {explain: string; row: ReportRow; title: string}[],
  order: readonly string[],
): ReportSection[] {
  const rank = (title: string) =>
    order.includes(title) ? order.indexOf(title) : order.length;
  return [...Map.groupBy(entries, (entry) => entry.title)]
    .map(([title, found]) => ({
      explain: found[0]?.explain ?? '',
      rows: found.map((entry) => entry.row),
      title,
    }))
    .sort((a, b) =>
      rank(a.title) === rank(b.title)
        ? b.rows.length - a.rows.length
        : rank(a.title) - rank(b.title),
    );
}

/** Put every worktree of the plan in its group. THROWS when one would be lost. */
export function groupPlan(
  plan: Plan,
  {
    back,
    gone,
    removed,
    unsure,
    verdicts,
  }: Omit<JudgedPlan, 'names' | 'problems'>,
  /** Whether tmp/ and what is accepted are archived first (archiveRoot). */
  archiving: boolean,
): ReportGroups {
  const groups: ReportGroups = {
    agree: [],
    asIs: [],
    remote: [],
    removed: [],
    stays: [],
    step: [],
    total: 0,
    unreadRepos: plan.repos.flatMap((repo) =>
      repo.error == null ? [] : [{error: repo.error, repoName: repo.repoName}],
    ),
  };
  const agree: {explain: string; row: ReportRow; title: string}[] = [];
  const stays: typeof agree = [];
  for (const repo of plan.repos) {
    for (const evidence of repo.worktrees) {
      groups.total += 1;
      const worktree = `${repo.repoName}/${evidence.name}`;
      const own = verdicts.filter(
        (entry) => nameKey(entry.worktree) === nameKey(worktree),
      );
      const goes = whatGoes(evidence, archiving);
      const row: ReportRow = {
        also: [],
        details: detailLines(evidence),
        evidence,
        goes,
        repoName: repo.repoName,
        repoRoot: repo.repoRoot,
        steps: [
          ...evidence.preparations.map(
            (entry) => STEPS[entry.kind] ?? entry.detail,
          ),
          ...(goes.copied.length === 0
            ? []
            : [
                `Copied into the record first, because a person may have written them: ${firstFew(goes.copied).join(', ')}`,
              ]),
        ],
        verdict: verdictOf(evidence, own),
        worktree,
      };
      const {holds} = evidence;
      const decision = decide(evidence, worktree, verdicts);
      if (removed.has(evidence.path)) groups.removed.push(row);
      else if (gone.has(evidence.path)) {
        stays.push({...GONE, row: {...row, details: [], verdict: null}});
      } else if (back.has(evidence.path)) {
        stays.push({...BACK, row: {...row, details: [], verdict: null}});
      } else if (unsure.has(evidence.path)) {
        stays.push({...UNSURE, row: {...row, details: [], verdict: null}});
      } else if (!decision.go) {
        const kept = own.find((entry) => entry.verdict !== 'junk');
        const [first = UNCHECKED, ...others] =
          kept?.verdict === 'unclear'
            ? [SAME_NAME]
            : kept == null
              ? REASONS.filter((reason) =>
                  holds.some((entry) => reasonOf(entry) === reason),
                )
              : REASONS.slice(0, 1);
        const unchecked = holds.some((entry) => reasonOf(entry) === UNCHECKED);
        stays.push({
          explain: first.explain,
          row: {
            ...row,
            also: [...others, ...(unchecked ? [UNCHECKED] : [])]
              .filter((reason) => reason !== first)
              .map((reason) => reason.title),
            // Nothing here goes, so the first few findings are enough. But what lies
            // inside it is always named (K7).
            details: [
              ...holds
                .filter((entry) => entry.check === 'C7')
                .map((entry) => entry.detail),
              // A worktree inside it is kept, which no check may say.
              ...decision.reasons.filter((line) =>
                line.includes(
                  ' lies inside it, and the verdict on that one is ',
                ),
              ),
              ...firstFew(row.details),
            ],
          },
          title: first.title,
        });
      } else if (evidence.verdict === 'held') {
        const causes = [...new Set(holds.map(causeOf))];
        const known = CAUSE_ORDER.find((cause) => causes.includes(cause));
        const title = known ?? causes[0] ?? REPO;
        agree.push({
          explain: '',
          row,
          title,
        });
      } else if (
        goes.commits !== 'in main' &&
        goes.commits !== 'content in main'
      ) {
        groups.remote.push(row);
      } else if (row.steps.length > 0) groups.step.push(row);
      else groups.asIs.push(row);
    }
  }
  groups.agree = sections(agree, CAUSE_ORDER);
  groups.stays = sections(
    stays,
    [BACK, UNSURE, ...REASONS, SAME_NAME, UNCHECKED, GONE].map(
      (reason) => reason.title,
    ),
  );
  const listed =
    goingRows(groups).length +
    stayingRows(groups).length +
    groups.removed.length;
  if (listed !== groups.total) {
    throw new Error(
      `the list holds ${listed} worktrees and the plan ${groups.total}`,
    );
  }
  return groups;
}
