/**
 * The page Justin decides on (home-base-qxz04.31.3): one HTML file, made from a
 * plan and what report-facts.ts read. Pure, except `writeReportFile`.
 *
 * IT NAMES PRIVATE FILES, so it stays on this Mac: it loads nothing, has no
 * script, and its Content-Security-Policy refuses both. Never publish it.
 *
 * Its reader opens it from a question, days later, and remembers nothing. So the
 * first screen carries the numbers and what a yes means; no check id appears;
 * and nothing is folded away, because the browser's own search must find any
 * worktree by name.
 */

import type {Measured} from '../worktree-salvage/status';
import type {ReportGroups, ReportRow, ReportSection} from './report-groups';
import type {GoingFiles} from './what-goes';

import {existsSync, readFileSync, writeFileSync} from 'fs';

import {escapeHtml} from '../thread/answer-page';
import {formatBytes, formatCount} from '../worktree-salvage/save';
import {PAGE_STYLE} from './page-style';
import {isMedia, type Kind, kindOf, type ReportFacts} from './report-facts';
import {goingRows, stayingRows} from './report-groups';

export interface ReportMeta {
  /** The folder that tmp/ and accepted files are archived in first; null: that is off. */
  archive: string | null;
  /** When the plan was made (ISO). */
  createdAt: string;
  /** The plan checked for recent use too (`plan --idle`), as the daily job does. */
  idle: boolean;
  planFile: string;
  /** Records of removals that could not be read. */
  unreadRecords: readonly string[];
}

const UNKNOWN = 'could not check';
/** How a file written here is told from any other file. */
const MARKER = '<meta name="generator" content="worktree-retire report">';

const e = escapeHtml;

function day(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** A sum that says when a part of it is missing; never 0 for "not measured". */
function total(values: readonly (Measured<number> | undefined)[]): string {
  const known = values.filter((value) => value?.ok === true);
  const missing = values.length - known.length;
  if (missing > 0 && known.length === 0) return UNKNOWN;
  const sum = formatBytes(known.reduce((all, value) => all + value.value, 0));
  return missing === 0
    ? sum
    : `at least ${sum} (${missing} of ${values.length} ${UNKNOWN})`;
}

const LOST_LABEL: Record<GoingFiles['kind'], string> = {
  generated: ' (your config calls it generated)',
  judged: ' (judged junk)',
  key: ' (it can hold keys, so it is never copied)',
  results: ' (test results)',
  tmp: '',
};

function lostSize(one: GoingFiles): string {
  return one.files == null || one.bytes == null
    ? `size: ${UNKNOWN}`
    : `${formatCount(one.files, 'file')}, ${formatBytes(one.bytes)}`;
}

function list(items: readonly string[], className = 'rows'): string {
  return `<ul class="${className}">${items.join('')}</ul>`;
}

function section(
  id: string,
  title: string,
  intro: string,
  body: string,
): string {
  return `<h2 id="${id}">${e(title)}</h2><p>${intro}</p>${body}`;
}

export function renderReportPage(
  groups: ReportGroups,
  facts: ReportFacts,
  meta: ReportMeta,
): string {
  const going = goingRows(groups);
  const staying = stayingRows(groups);
  const agreeing = groups.agree.flatMap((entry) => entry.rows);
  const sizeOf = (rows: readonly ReportRow[]) =>
    total(rows.map((row) => facts.sizes.get(row.evidence.path)));

  const subjectOf = (row: ReportRow) =>
    facts.subjects.get(row.evidence.head ?? '') ?? null;
  const lastUsed = (row: ReportRow) => {
    const {idle} = row.evidence;
    if (idle == null) return null;
    return `last used ${idle.ok ? day(idle.value.at) : UNKNOWN}`;
  };
  const notMerged = (row: ReportRow) =>
    row.goes.commits !== 'in main' && row.goes.commits !== 'content in main';
  const merged = (row: ReportRow) =>
    row.goes.commits === 'in main'
      ? 'merged'
      : row.goes.commits === 'content in main'
        ? 'merged, as other commits with the same changes'
        : null;
  const wordsFor = (files: readonly GoingFiles[]) =>
    e(
      files
        .map((one) => `${one.path} ${lostSize(one)}${LOST_LABEL[one.kind]}`)
        .join('; '),
    );
  const archiveLines = (row: ReportRow) => {
    if (row.goes.archived.length === 0) return [];
    const outlook = facts.outlooks.get(row.evidence.path);
    if (outlook?.ok !== true) {
      return [
        `<span class="warn">It stays for now: ${e(outlook?.error ?? UNKNOWN)}</span>`,
      ];
    }
    const {found = null, place = ''} = outlook.value ?? {};
    return [
      `${found == null ? `Archived first, in ${e(place)}/` : `Archived already, and still the same, in ${e(found)}`}: ${wordsFor(row.goes.archived)}`,
    ];
  };
  /** On every row that goes, whatever its part: what is not obvious about it (K7). */
  const goesLines = (row: ReportRow) => [
    ...(notMerged(row)
      ? [
          `<span class="warn">Not merged. Its commits are only on the remote (GitHub) and on its branch here: ${e(row.evidence.branch ?? 'none')}</span>`,
        ]
      : []),
    ...row.goes.repositories.map(({safe, text}) =>
      safe
        ? e(text)
        : `<span class="warn">Deleted with it, its commits too: ${e(text)}</span>`,
    ),
    ...archiveLines(row),
    ...(row.goes.lost.length === 0
      ? []
      : [`Lost for good: ${wordsFor(row.goes.lost)}`]),
    ...row.steps.map(e),
  ];
  /** The one place that writes a worktree's entry: the tests count these. */
  const entry = (row: ReportRow, lines: readonly string[], sized: boolean) => {
    const size = sized ? total([facts.sizes.get(row.evidence.path)]) : null;
    const facing = [sized ? merged(row) : null, lastUsed(row), size].filter(
      (item) => item != null,
    );
    const subject = subjectOf(row);
    return `<li data-worktree="${e(row.worktree)}"><span class="name">${e(row.worktree)}</span>${subject == null ? '' : `<div>${e(subject)}</div>`}${lines.map((line) => `<div>${line}</div>`).join('')}<div class="meta">${e(facing.join(' · '))}</div></li>`;
  };
  const verdictLine = (row: ReportRow, shared: string | null) =>
    row.verdict == null || row.verdict.why === shared
      ? []
      : [
          `<span class="${row.verdict.state === 'judged' ? '' : 'warn'}">${e(row.verdict.why)}</span>`,
        ];
  const detailsOf = (row: ReportRow) => [
    ...row.details.map((line) => `<span class="muted">${e(line)}</span>`),
    ...(row.also.length === 0 ? [] : [`Also: ${e(row.also.join('; '))}`]),
  ];
  /** The reason every worktree of a section shares, or null. */
  const sharedWhy = ({rows}: ReportSection) => {
    const whys = new Set(rows.map((row) => row.verdict?.why ?? null));
    const [only = null] = whys;
    return whys.size === 1 && rows.length > 1 ? only : null;
  };
  /** Part 4, for the first screen: he decides on these. */
  const reasons = groups.agree
    .map((one) => `${one.title}: ${one.rows.length}`)
    .map((text) => `<br><span class="muted">${e(text)}</span>`)
    .join('');
  const sectionBlock = (one: ReportSection, sized: boolean) => {
    const why = sharedWhy(one);
    const intro = [one.explain, why].filter(
      (text) => text != null && text !== '',
    );
    return `<h3>${e(one.title)}: ${one.rows.length}</h3>${intro.map((text) => `<p>${e(String(text))}</p>`).join('')}${sized ? `<p class="meta">${sizeOf(one.rows)}</p>` : ''}${list(
      one.rows.map((row) =>
        entry(
          row,
          [
            ...verdictLine(row, why),
            ...detailsOf(row),
            ...(sized ? goesLines(row) : []),
          ],
          sized,
        ),
      ),
    )}`;
  };

  // ── tmp/, the content that is archived first, or goes for good ─────────────
  const tmpOf = (row: ReportRow) =>
    row.evidence.ignored?.ok === true ? row.evidence.ignored.value.tmp : [];
  const tmpBytes = (row: ReportRow) =>
    tmpOf(row).reduce((sum, folder) => sum + folder.bytes, 0);
  const withTmp = going
    .filter((row) => tmpOf(row).length > 0)
    .sort((a, b) => tmpBytes(b) - tmpBytes(a));
  const tmpTotal = formatBytes(
    withTmp.reduce((sum, row) => sum + tmpBytes(row), 0),
  );
  const media = withTmp.map((row) => facts.media.get(row.evidence.path));
  const mediaKnown = media.filter((one) => one?.ok === true);
  const noCopy = mediaKnown.reduce((n, one) => n + one.value.noCopy.length, 0);
  const mediaUnread =
    mediaKnown.reduce((n, one) => n + one.value.unread, 0) > 0 ||
    mediaKnown.length < media.length;
  const mediaTotal =
    mediaKnown.length === 0 && media.length > 0
      ? `How many pictures, videos and sound files have no other copy: ${UNKNOWN}.`
      : `${formatCount(noCopy, 'picture, video or sound file', 'pictures, videos and sound files')} in them ${noCopy === 1 ? 'has' : 'have'} no copy in the project’s main folder${mediaUnread ? ` (some files ${UNKNOWN})` : ''}.`;
  const tmpEntry = (row: ReportRow) => {
    const files = tmpOf(row).flatMap((folder) => folder.list);
    const kinds = [...Map.groupBy(files, (file) => kindOf(file.path))]
      .sort((a, b) =>
        a[0] === 'other files'
          ? 1
          : b[0] === 'other files'
            ? -1
            : b[1].length - a[1].length,
      )
      .map(
        ([kind, found]: [Kind, unknown[]]) =>
          `${found.length.toLocaleString('en-US')} ${kind}`,
      );
    const own = facts.media.get(row.evidence.path);
    const lines = [
      `<b>${formatBytes(tmpBytes(row))}</b> in ${formatCount(files.length, 'file')}: ${e(kinds.join(', '))}`,
      ...row.evidence.notes
        .filter((note) => note.includes('tmp/'))
        .map(
          (note) =>
            `<span class="warn">${e(note.replace('holds built things', 'built apps or debug symbols'))}</span>`,
        ),
    ];
    if (own?.ok !== true) {
      if (files.some((file) => isMedia(file.path))) {
        lines.push(`Pictures, videos and sound without a copy: ${UNKNOWN}`);
      }
    } else if (own.value.count > 0) {
      const {count, noCopy: only, unread} = own.value;
      const shown = only
        .slice(0, 5)
        .map((file) => `${file.path} (${formatBytes(file.bytes)})`);
      const rest = only.length - shown.length;
      lines.push(
        `Pictures, videos and sound without a copy in the project’s main folder: ${only.length} of ${count}${unread > 0 ? `, ${unread} ${UNKNOWN}` : ''}`,
      );
      if (shown.length > 0) {
        lines.push(
          `<span class="muted">Largest: ${e(shown.join(', '))}${rest > 0 ? `, and ${rest} more` : ''}</span>`,
        );
      }
    }
    return `<li><span class="name">${e(row.worktree)}</span>${lines.map((line) => `<div>${line}</div>`).join('')}</li>`;
  };

  // ── The page ───────────────────────────────────────────────────────────────
  const parts = [
    {
      id: 'as-is',
      rows: groups.asIs,
      text: 'go as they are. The work is in main.',
    },
    {
      id: 'step',
      rows: groups.step,
      text: 'go after one small step that keeps something. The work is in main.',
    },
    {
      id: 'remote',
      rows: groups.remote,
      text: 'go, but their work is not in main. It is safe on the remote (GitHub).',
    },
    {
      id: 'agree',
      rows: agreeing,
      text: 'go only because Claude judged what is left in them to be junk. <b class="warn" style="font-size:inherit">Look at the reasons here.</b>',
    },
    {id: 'stays', rows: staying, text: 'stay.'},
  ];
  const projects = new Set([...going, ...staying].map((row) => row.repoName));
  const unread =
    groups.unreadRepos.length === 0
      ? ''
      : `<p class="warn">${formatCount(groups.unreadRepos.length, 'project')} could not be read, so none of their worktrees are on this page: ${e(groups.unreadRepos.map((repo) => `${repo.repoName} (${repo.error})`).join('; '))}</p>`;
  const byRepo = [...Map.groupBy(groups.asIs, (row) => row.repoName)].sort(
    (a, b) => b[1].length - a[1].length,
  );
  /** What is lost for good but tmp/, one line for each kind there is. */
  const otherLoss = (
    [
      ['generated', 'folders your config calls generated'],
      ['judged', 'leftover files that Claude judged to be junk (part 4)'],
      ['key', 'files that can hold keys or passwords, which are never copied'],
      ['results', 'test results in build folders'],
    ] as const
  ).flatMap(([kind, words]) => {
    const rows = going.filter((row) =>
      row.goes.lost.some((one) => one.kind === kind),
    );
    const sizes = rows.flatMap((row) =>
      row.goes.lost
        .filter((one) => one.kind === kind)
        .map(
          ({bytes}): Measured<number> =>
            bytes == null
              ? {error: UNKNOWN, ok: false}
              : {ok: true, value: bytes},
        ),
    );
    return rows.length === 0
      ? []
      : [
          `${words}: ${total(sizes)} in ${formatCount(rows.length, 'worktree')}`,
        ];
  });
  const doomed = going.filter((row) =>
    row.goes.repositories.some((one) => !one.safe),
  );
  if (doomed.length > 0) {
    otherLoss.push(
      `whole repositories that lie inside ${formatCount(doomed.length, 'worktree')}, with their commits. The line in red on each one names them`,
    );
  }
  const tmpWords = `the files in their tmp/ folders: ${tmpTotal} in <a href="#tmp">${formatCount(withTmp.length, 'worktree')}</a>. ${mediaTotal}`;
  const archivedJunk = going.filter((row) =>
    row.goes.archived.some((one) => one.kind === 'judged'),
  );
  const archivedFirst =
    meta.archive == null
      ? ''
      : `<p><b>What is archived first</b>, in <code>${e(meta.archive)}</code>, where <a href="file://${meta.archive.split('/').map(encodeURIComponent).join('/')}/INDEX.html">INDEX.html</a> lists it for you:</p><ul><li>${tmpWords}</li><li>leftover files that Claude judged to be junk (part 4), in ${formatCount(archivedJunk.length, 'worktree')}.</li></ul>`;
  const unmerged = going.filter(notMerged);
  const {removed} = groups;
  const left = groups.total - removed.length;
  const already =
    removed.length === 0
      ? '<b>Nothing has been deleted.</b>'
      : `<b>${formatCount(removed.length, 'worktree')} of this list ${removed.length === 1 ? 'is' : 'are'} already removed</b>, and not counted here. <code>justin-sdk worktree-retire log</code> names them.`;
  const unreadRecords =
    meta.unreadRecords.length === 0
      ? ''
      : `<p class="warn">${formatCount(meta.unreadRecords.length, 'record')} of earlier removals could not be read, so more may be removed already: ${e(meta.unreadRecords.join('; '))}</p>`;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
${MARKER}
<title>Which worktrees may be deleted?</title><style>${PAGE_STYLE}</style></head><body><main>
<h1>Which worktrees may be deleted?</h1>
<p>A worktree is a second copy of a project folder. Claude makes one for each piece of work. When the work is done, the copy only takes up space. This list has ${left} of them, in ${formatCount(projects.size, 'project')}. ${already}</p>
<div class="numbers"><div class="go"><b>${going.length}</b>would go</div><div class="stay"><b>${staying.length}</b>stay</div><div><b>${sizeOf(going)}</b>freed at most, installed packages${meta.archive == null ? '' : ' and archived files'} not counted</div></div>
${unread}${unreadRecords}
${archivedFirst}<p><b>What is lost for good:</b></p><ul>
${meta.archive == null ? `<li>${tmpWords}</li>` : otherLoss.length === 0 ? '<li>No file but what can be made again.</li>' : ''}
${otherLoss.map((text) => `<li>${e(text)}.</li>`).join('')}</ul>
<p>Uncommitted changes are copied first. Installed packages and build output go as well; both can be made again.</p>
<p><b>Not merged:</b> ${unmerged.length} of the ${going.length} that would go, in all parts together. Their work is on the remote (GitHub) and on their branches, and not in main.</p>
<ul class="parts">${parts.map((part) => `<li><b>${part.rows.length}</b><span>${part.text} <a href="#${part.id}">See them</a>${part.id === 'agree' ? reasons : ''}</span></li>`).join('')}</ul>
<p class="meta">Answer in the question that sent you here. To find one worktree, press ⌘F and type its name. Checked on ${e(new Date(meta.createdAt).toLocaleString('en-US', {dateStyle: 'full', timeStyle: 'short'}))}.</p>
<div class="two"><div><h3>If you say yes</h3><ul>
<li>Claude removes the ${going.length} worktrees in parts 1 to 4, oldest first, a few at a time.</li>
<li>Each one is checked again right before. One that changed since this page was made is left alone.</li>
<li>From then on Claude removes a worktree when its work is done. A daily job removes the ones that nobody used for 3 days. Both make the same checks, and neither takes what is under “stay”.</li>
<li>One that your settings, launch agents or links point into stays. Two things are not looked at: files that your settings files load, and links from other projects.</li>
<li>The switch that allows this is for Claude and the daily job. It does not cover <code>worktree-retire run</code>, which only you run: the number you type there is your consent.</li>
</ul></div><div><h3>What stays safe</h3><ul>
${
  doomed.length === 0
    ? '<li>Every branch and every commit. No branch is deleted.</li>'
    : `<li>Every branch and every commit of your projects. No branch is deleted. This is not true of the repositories inside ${formatCount(doomed.length, 'worktree')}: they go with their commits.</li>`
}
<li>Your main project folders in ~/Dev. They are not touched.</li>
${meta.archive == null ? '' : '<li>The archive. Claude never deletes anything in it. It is only on this Mac.</li>'}
<li>Claude’s conversations from those worktrees.</li>
<li>A record of each removal: what went, the name of every file that was not saved, and the commands that bring the worktree back. The records are in ~/.local/state/worktree-retire/removed/. To read them, run <code>justin-sdk worktree-retire log</code>.</li>
</ul></div></div>
${section('tmp', `${meta.archive == null ? 'What is lost for good' : 'What is archived first'}: tmp/ in ${formatCount(withTmp.length, 'worktree')}`, `Largest first. Claude made these worktrees, and tmp/ is its scratch space. ${meta.archive == null ? 'No copy is kept, only the list of names. If you want something from here, say its name in your answer.' : 'All of it is copied to the archive before the worktree goes, and every copy is checked.'}`, withTmp.length === 0 ? '<p>None.</p>' : list(withTmp.map(tmpEntry)))}
${section(
  'as-is',
  `Part 1. Go as they are: ${groups.asIs.length}`,
  `Their work is in main. Where files are lost for good, the line under the name says so. ${sizeOf(groups.asIs)} in total.`,
  byRepo
    .map(
      ([repo, rows]) =>
        `<h4>${e(repo)}: ${rows.length}</h4>${list(
          rows.map((row) => entry(row, goesLines(row), true)),
          'rows short',
        )}`,
    )
    .join(''),
)}
${section('step', `Part 2. Go after one small step: ${groups.step.length}`, `Their work is in main. Something small is kept first; the line under each one says what. ${sizeOf(groups.step)} in total.`, list(groups.step.map((row) => entry(row, goesLines(row), true))))}
${section('remote', `Part 3. Go, but the work is not in main: ${groups.remote.length}`, `Their commits are on the remote (GitHub), which was asked when this page’s data was made. The branch stays there and here, so the work can still be merged later. ${sizeOf(groups.remote)} in total.`, list(groups.remote.map((row) => entry(row, goesLines(row), true))))}
${section('agree', `Part 4. Go only if you agree: ${agreeing.length}`, `Something is left in each of these, and Claude judged it to be junk. Say which reasons you do not agree with, and those worktrees stay. ${sizeOf(agreeing)} in total.`, groups.agree.length === 0 ? '<p>None.</p>' : groups.agree.map((one) => sectionBlock(one, true)).join(''))}
${section('stays', `Part 5. Stay: ${staying.length}`, `Your yes changes nothing here. Each one is listed under its main reason.${meta.idle ? '' : ' This page did not check when a worktree was last used.'}`, groups.stays.map((one) => sectionBlock(one, false)).join(''))}
<p class="meta" style="margin-top:88px">Made from ${e(meta.planFile)}. This page names private files. Keep it on this Mac.</p>
</main></body></html>
`;
}

/** Write the page where --report says, readable by this user only. Null, or why not. */
export function writeReportFile(path: string, html: string): string | null {
  try {
    if (existsSync(path) && !readFileSync(path, 'utf-8').includes(MARKER)) {
      return `${path} exists and is not a page this command made`;
    }
    writeFileSync(path, html, {mode: 0o600});
    return null;
  } catch (error) {
    return String(error);
  }
}
