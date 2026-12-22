/**
 * The text of READ FIRST and the sections: man-page layout from the SDK's
 * cli-style (home-base CLAUDE.md, "Terminal output style"). Section headers at
 * column 2, records one uniform step in, fields one more, lists under a field
 * hanging at its value column, a blank line between siblings. No colour and no
 * wrapping when piped; NO_COLOR honoured (both decided by `outputStyle`).
 */

import type {FetchAge} from '../fetch-age';
import type {
  AboutHit,
  BeadMatch,
  BeadsValue,
  BranchItem,
  DeviceValue,
  EasBuildItem,
  EasProfileItem,
  FetchOutcome,
  MainValue,
  NativeApp,
  PairedDeviceItem,
  PrItem,
  ProjectState,
  QuestionItem,
  ReadFirstCoverage,
  ReadFirstItem,
  RepoState,
  Section,
  SessionItem,
  SessionsValue,
  SourcePart,
  WorktreeItem,
} from './types';

import {
  type Field,
  fieldLines,
  HEADER_COLUMN,
  type OutputStyle,
  pad,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
  wrapHanging,
} from '../../cli-style';
import {DEFAULT_STATUS_SINCE_DAYS} from '../core';
import {
  deviceName,
  holderLines,
  liveWords,
  localTime,
  originAsOf,
  plural,
  shortId,
  SKIPPED_WHY,
} from './read-first';

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function command(text: string, style: OutputStyle): string {
  return paint(text, ['cyan'], style.color);
}

function lines(values: readonly string[]): string {
  return values.join('\n');
}

function fields(list: Field[], style: OutputStyle, levels = 1): string {
  return fieldLines(list, {
    color: style.color,
    indent: stepColumn(levels),
    width: style.width,
  });
}

function title(text: string, style: OutputStyle, levels = 0): string {
  return wrapHanging(paint(text, ['bold'], style.color), {
    hang: stepColumn(levels) + 4,
    indent: stepColumn(levels),
    width: style.width,
  });
}

function body(text: string, style: OutputStyle): string {
  return wrapHanging(text, {
    hang: stepColumn(0),
    indent: stepColumn(0),
    width: style.width,
  });
}

function notChecked(
  section: Section<unknown>,
  style: OutputStyle,
): string | null {
  if (section.kind === 'checked') return null;
  if (section.kind === 'notApplicable') {
    return body(`Not applicable: ${section.reason}`, style);
  }
  return spacedList([
    body(
      paint(`Could not check: ${section.reason}`, ['yellow'], style.color),
      style,
    ),
    section.command == null
      ? ''
      : fields(
          [{label: 'command', value: command(section.command, style)}],
          style,
          0,
        ),
  ]);
}

function fetchAgeWords(age: FetchAge): string {
  if (age.kind === 'fetched') return `last fetch ${localTime(age.at)}`;
  if (age.kind === 'never') return 'no fetch ever made in this checkout';
  return `last fetch unknown (${age.why})`;
}

function fetchWords(fetch: FetchOutcome | null): string {
  if (fetch == null) return 'not attempted: the repo could not be read';
  if (fetch.kind === 'checked') {
    return `fetched from origin at ${localTime(fetch.ranAt)} (${seconds(fetch.durationMs)})`;
  }
  if (fetch.kind === 'skipped') {
    return `skipped (${SKIPPED_WHY[fetch.why]}); ${fetchAgeWords(fetch.lastFetch)}`;
  }
  return `${fetch.reason}; ${fetchAgeWords(fetch.lastFetch)}; FETCH_HEAD ${fetch.fetchHead}`;
}

function hitsValue(
  about: readonly string[],
  hits: readonly AboutHit[],
): string {
  return lines(
    about.map((value) => {
      const hit = hits.find((h) => h.about === value);
      if (hit == null) return `"${value}": none`;
      const parts: string[] = [];
      if (hit.inName) parts.push('in the name');
      if (hit.inTitle) parts.push('in the title');
      const head = `"${value}": ${parts.length > 0 ? parts.join(', ') : 'files'}`;
      return hit.files.length > 0
        ? lines([head, ...hit.files.map((f) => `    ${f}`)])
        : head;
    }),
  );
}

function readFirstItem(
  item: ReadFirstItem,
  index: number,
  style: OutputStyle,
): string {
  const color =
    item.kind === 'couldNotCheck' || item.kind === 'fetch'
      ? (['yellow'] as const)
      : item.kind === 'match' ||
          item.kind === 'origin' ||
          item.kind === 'pullRequests' ||
          item.kind === 'hiddenBranches'
        ? (['bold'] as const)
        : ([] as const);
  const head = wrapHanging(
    `${index + 1}. ${paint(item.display?.head ?? item.text, [...color], style.color)}`,
    {hang: stepColumn(1), indent: stepColumn(0), width: style.width},
  );
  // F5: an item of several facts stacks them, one labelled field each.
  const extra: Field[] = [...(item.display?.fields ?? [])];
  if (item.details != null && item.details.length > 0)
    extra.push({label: 'holders', value: lines(item.details)});
  if (item.files.length > 0)
    extra.push({label: 'files', value: lines(item.files)});
  if (item.more != null)
    extra.push({label: 'more', value: command(item.more, style)});
  return extra.length === 0 ? head : `${head}\n${fields(extra, style)}`;
}

/** Which of the repo's files were read, by source; a source that failed is left out. */
function readWords(coverage: ReadFirstCoverage): string {
  const {branches, checkouts, pullRequests} = coverage;
  const files: string[] = [];
  if (branches != null) {
    const leftOut = [
      `${branches.merged} merged`,
      ...(branches.copiedInArchive === 0
        ? []
        : [`${branches.copiedInArchive} kept whole in an archive/ branch`]),
    ];
    files.push(
      `${plural(branches.read, 'unmerged branch')} (${branches.archived} archived, ${branches.old} older than ${DEFAULT_STATUS_SINCE_DAYS} days, ${branches.remoteOnly} only on a remote; left out: ${leftOut.join(', ')})`,
    );
  }
  if (pullRequests != null) files.push(plural(pullRequests.read, 'open PR'));
  const parts: string[] = [];
  if (files.length > 0) {
    parts.push(`the changed files of ${files.join(' and ')}`);
  }
  if (checkouts != null) {
    parts.push(
      `the uncommitted paths of ${plural(checkouts.read, 'checkout')}`,
    );
  }
  return parts.length === 0 ? 'nothing' : parts.join('; ');
}

/** How many of each source match, and whether anything else could. */
function matchWords(coverage: ReadFirstCoverage): string {
  const {branches, checkouts, pullRequests, unknown} = coverage;
  const counts: [number | null | undefined, string, string][] = [
    [branches?.matching, '', 'branch'],
    [pullRequests?.matching, '', 'open PR'],
    [checkouts?.matching, 'uncommitted paths in ', 'checkout'],
  ];
  const known = counts.flatMap(([n, before, word]) =>
    n == null ? [] : [`${before}${plural(n, word)}`],
  );
  const found = known.length === 0 ? 'none known' : known.join(', ');
  if (unknown.length > 0) {
    return `${found}; not compared, so unknown: ${unknown.join('; ')}`;
  }
  const any = counts.some(([n]) => n != null && n > 0);
  return `${found}; nothing ${any ? 'else ' : ''}there matches`;
}

/**
 * READ FIRST's closing lines, at most four: what this run read, as facts a
 * reader can repeat (home-base-5igc3.116.2). "Nothing else there matches" is
 * about the sources named on the line above it, not about beads or sessions.
 */
function coverageBlock(
  repo: RepoState,
  about: readonly string[],
  style: OutputStyle,
): string {
  const {fetch, readFirstCoverage: coverage} = repo;
  const origin =
    fetch == null
      ? 'not fetched: the repo could not be read'
      : fetch.kind === 'checked'
        ? `fetched by this command at ${localTime(fetch.ranAt)}`
        : `not fetched (${fetch.kind === 'skipped' ? SKIPPED_WHY[fetch.why] : fetch.reason}); known ${originAsOf(fetch) ?? ''}`;
  const warn = (text: string): string =>
    coverage.unknown.length === 0 ? text : paint(text, ['yellow'], style.color);
  const read = readWords(coverage);
  const list: Field[] = [{label: 'origin', value: origin}];
  if (about.length > 0) {
    list.push(
      {label: 'compared', value: `with --about: ${read}`},
      {label: 'matches', value: warn(matchWords(coverage))},
    );
  } else {
    list.push({label: 'read', value: read});
    if (coverage.unknown.length > 0) {
      list.push({label: 'not read', value: warn(coverage.unknown.join('; '))});
    }
  }
  return `${title('What this command read', style)}\n${fields(list, style)}`;
}

function upstreamWords(
  upstream: MainValue['upstream'] | WorktreeItem['upstream'],
): string {
  if (upstream == null) return 'could not be read';
  if (upstream === 'none')
    return 'none (its commits exist on this machine only)';
  return `${upstream.ref}${upstream.kind === 'same-name' ? ' (same name, not tracked)' : ''}`;
}

function mainBlock(
  main: MainValue,
  fetch: FetchOutcome | null,
  style: OutputStyle,
): string {
  const list: Field[] = [
    {label: 'branch', value: main.branch},
    {label: 'origin', value: upstreamWords(main.upstream)},
  ];
  if (main.upstream !== 'none') {
    list.push(
      {label: 'not pushed', value: plural(main.upstream.ahead, 'commit')},
      {label: 'not pulled', value: plural(main.upstream.behind, 'commit')},
    );
  }
  list.push({label: 'fetch', value: fetchWords(fetch)});
  if (main.originAsOf != null)
    list.push({label: 'counts are', value: main.originAsOf});
  list.push({label: 'more', value: command(main.more, style)});
  return fields(list, style, 0);
}

function originWords(branch: BranchItem): string {
  const o = branch.origin;
  if (o.kind === 'none') {
    return branch.where === 'remote-only'
      ? 'this is the copy on origin; there is no local branch'
      : 'none: this branch exists on this machine only';
  }
  if (o.kind === 'inSync') return `in sync with ${o.ref}`;
  if (o.kind === 'unknown') return `could not compare: ${o.reason}`;
  const parts: string[] = [];
  if (o.originOnly > 0)
    parts.push(`${plural(o.originOnly, 'commit')} on ${o.ref} not here`);
  if (o.localOnly > 0)
    parts.push(`${plural(o.localOnly, 'commit')} here not on ${o.ref}`);
  return parts.join('; ');
}

function prsWords(prs: BranchItem['prs']): string {
  if (prs == null) return 'PR not checked';
  if (prs.length === 0) return 'none';
  return lines(
    prs.map(
      (p) =>
        `#${p.number} ${p.isDraft ? 'draft' : p.state.toLowerCase()} into ${p.baseRefName}: ${p.title}`,
    ),
  );
}

function branchBlock(
  branch: BranchItem,
  about: readonly string[],
  style: OutputStyle,
): string {
  const list: Field[] = [
    {
      label: 'where',
      value: branch.where === 'remote-only' ? 'origin only' : 'local',
    },
    {label: 'origin', value: originWords(branch)},
    {
      label: 'not on main',
      value:
        branch.aheadOfMain == null
          ? 'unknown'
          : plural(branch.aheadOfMain, 'commit'),
    },
    {label: 'disposition', value: branch.disposition},
    {
      label: 'last work',
      value:
        branch.lastWork == null
          ? `none of its own; last commit ${localTime(branch.lastCommitDate)}`
          : localTime(branch.lastWork),
    },
    {label: 'pull requests', value: prsWords(branch.prs)},
    {label: 'worktree', value: branch.worktree ?? 'none'},
    {
      label: 'changed files',
      value:
        branch.changedFiles == null
          ? 'could not be read'
          : String(branch.changedFiles.length),
    },
  ];
  if (branch.hiddenByDefault != null) {
    list.push({
      label: 'repo-status',
      value: `hides it by default (${branch.hiddenByDefault})`,
    });
  }
  if (about.length > 0)
    list.push({label: 'matches', value: hitsValue(about, branch.hits)});
  list.push({label: 'more', value: command(branch.more, style)});
  return `${title(branch.name, style)}\n${fields(list, style)}`;
}

/** At most this many of a PR's files are listed; the rest are counted. */
const PR_FILES_SHOWN = 10;

/** What a PR's file list is measured against (F2). */
function prAgainstWords(against: PrItem['filesAgainst']): string {
  if (against.kind === 'base') return `against its base ${against.base}`;
  if (against.kind === 'main') return `against ${against.main}`;
  return `measured against ${against.main}; includes ${against.includes}'s changes (${against.includes} is not in this clone)`;
}

function prBlock(
  pr: PrItem,
  about: readonly string[],
  style: OutputStyle,
): string {
  const list: Field[] = [
    {label: 'head', value: pr.head},
    {label: 'base', value: pr.base},
    {label: 'title', value: pr.title},
    {
      label: 'changed files',
      value:
        pr.files == null
          ? pr.headInClone
            ? 'could not be read'
            : 'not known: its head branch is not in this clone'
          : `${pr.files.length} ${prAgainstWords(pr.filesAgainst)}${pr.files.length === 0 ? '' : `\n${lines(pr.files.slice(0, PR_FILES_SHOWN))}`}${pr.files.length > PR_FILES_SHOWN ? `\n(${pr.files.length - PR_FILES_SHOWN} more: ${pr.more} --json files)` : ''}`,
    },
  ];
  if (about.length > 0)
    list.push({label: 'matches', value: hitsValue(about, pr.hits)});
  list.push({label: 'more', value: command(pr.more, style)});
  return `${title(`#${pr.number} ${pr.isDraft ? 'draft' : 'open'}`, style)}\n${fields(list, style)}`;
}

function worktreeBlock(
  wt: WorktreeItem,
  about: readonly string[],
  style: OutputStyle,
): string {
  const list: Field[] = [
    {label: 'branch', value: wt.branch ?? 'detached HEAD'},
  ];
  list.push({label: 'upstream', value: upstreamWords(wt.upstream)});
  if (wt.upstream != null && wt.upstream !== 'none') {
    list.push(
      {label: 'not pushed', value: plural(wt.upstream.ahead, 'commit')},
      {label: 'not pulled', value: plural(wt.upstream.behind, 'commit')},
    );
  }
  list.push({
    label: 'uncommitted',
    value:
      wt.uncommitted == null
        ? `could not be read: ${wt.uncommittedReason ?? 'unknown reason'}`
        : wt.uncommitted.length === 0
          ? 'none'
          : lines(wt.uncommitted),
  });
  if (about.length > 0)
    list.push({label: 'matches', value: hitsValue(about, wt.hits)});
  const failures = wt.failures.filter(
    (f) => !f.startsWith('branch-only beads'),
  );
  if (failures.length > 0)
    list.push({label: 'could not read', value: lines(failures)});
  list.push({label: 'more', value: command(wt.more, style)});
  return `${title(`${wt.path}${wt.isPrimary ? ' (primary)' : ''}`, style)}\n${fields(list, style)}`;
}

/**
 * A checkout with nothing to look at (home-base-5igc3.113.10 F1): it exists
 * and was read, holds no uncommitted path, has nothing unpushed or unpulled,
 * and its branch has no work off main (main itself, or a branch BRANCHES does
 * not list). Anything unknown keeps the full block.
 */
export function isCleanMerged(
  wt: WorktreeItem,
  listedBranches: ReadonlySet<string> | null,
  mainBranch: string | null,
): boolean {
  if (!wt.exists || wt.branch == null || listedBranches == null) return false;
  if (wt.uncommitted == null || wt.uncommitted.length > 0) return false;
  if (wt.failures.some((f) => !f.startsWith('branch-only beads'))) return false;
  if (wt.upstream == null) return false;
  if (
    wt.upstream !== 'none' &&
    (wt.upstream.ahead > 0 || wt.upstream.behind > 0)
  ) {
    return false;
  }
  if (wt.branch === mainBranch) return wt.upstream !== 'none';
  return !listedBranches.has(wt.branch);
}

function worktreesBlock(
  checkouts: readonly WorktreeItem[],
  sections: RepoState['sections'],
  about: readonly string[],
  style: OutputStyle,
): string {
  const listed =
    sections.branches.kind === 'checked'
      ? new Set(sections.branches.value.listed.map((b) => b.name))
      : null;
  const mainBranch =
    sections.main.kind === 'checked' ? sections.main.value.branch : null;
  const clean = checkouts.filter((w) => isCleanMerged(w, listed, mainBranch));
  const full = checkouts.filter((w) => !clean.includes(w));
  return spacedList([
    spacedList(full.map((w) => worktreeBlock(w, about, style))),
    clean.length === 0
      ? ''
      : [
          title(`Clean, nothing unmerged: ${clean.length}`, style),
          ...clean.map((w) =>
            wrapHanging(
              `${w.path}${w.isPrimary ? ' (primary)' : ''}  ${w.branch ?? ''}`,
              {
                hang: stepColumn(2),
                indent: stepColumn(1),
                width: style.width,
              },
            ),
          ),
        ].join('\n'),
  ]);
}

function sourceWords(part: SourcePart): string {
  return part.kind === 'read'
    ? `read${part.tookMs == null ? '' : ` (${seconds(part.tookMs)})`}`
    : `could not check: ${part.reason}`;
}

function filesValue(files: readonly string[] | null, none: string): string {
  if (files == null) return 'could not be read';
  return files.length === 0 ? none : lines(files);
}

function questionLine(q: QuestionItem): string {
  const age = q.ageDays == null ? 'age unknown' : `${q.ageDays} d`;
  return `${q.id}  P${q.priority ?? '?'}  ${age}  ${q.title}`;
}

function sessionBlock(
  s: SessionItem,
  about: readonly string[],
  style: OutputStyle,
): string {
  const list: Field[] = [
    {label: 'session', value: s.sessionId},
    {
      label: 'state',
      value: `${liveWords(s.live)}${s.waitingOnYou ? '; waiting on you' : ''}`,
    },
  ];
  if (s.inbox != null) {
    list.push({label: 'inbox', value: s.inbox.status});
  }
  list.push({
    label: 'last active',
    value:
      s.lastActive == null
        ? 'unknown'
        : s.lastActive.source === 'transcript'
          ? `${localTime(s.lastActive.at)} (its last message)`
          : `${localTime(s.lastActive.at)} (the threads inbox's stored time; the transcript was not read)`,
  });
  list.push({
    label: 'claude process',
    value:
      s.liveProcess == null
        ? 'not checked'
        : s.liveProcess
          ? 'running'
          : 'none',
  });
  if (s.footprints.length === 0) {
    list.push({label: 'checkout', value: s.footprintNote ?? 'unknown'});
  }
  for (const fp of s.footprints) {
    list.push(
      {
        label: 'checkout',
        value: `${fp.checkout}${fp.isPrimary ? ' (primary)' : ''}${fp.isLast ? ' (where it is now)' : ' (worked there earlier)'}`,
      },
      {label: '  branch', value: fp.branch ?? 'detached HEAD'},
      {
        label: '  uncommitted',
        value: `${fp.isPrimary ? '(shared with the primary checkout) ' : ''}${filesValue(fp.uncommitted, 'none')}`,
      },
      {
        label: '  branch files',
        value:
          fp.branchFiles == null
            ? (fp.branchFilesNote ?? 'could not be read')
            : fp.branchFiles.length === 0
              ? (fp.branchFilesNote ?? 'none')
              : lines(fp.branchFiles),
      },
    );
  }
  if (s.footprints.length > 0 && s.footprintNote != null) {
    list.push({label: 'note', value: s.footprintNote});
  }
  if (about.length > 0)
    list.push({
      label: 'touches',
      value: `${hitsValue(about, s.hits)}\n(the footprint of the checkouts it worked in, not only this session's edits)`,
    });
  const p0 = s.openQuestions.filter((q) => q.priority === 0).length;
  list.push({
    label: 'questions',
    value:
      s.openQuestions.length === 0
        ? s.inbox?.openQuestions != null && s.inbox.openQuestions > 0
          ? `none in this repo's beads; the threads inbox counts ${s.inbox.openQuestions}`
          : 'none open'
        : `${s.openQuestions.length} open, ${p0} P0\n${lines(s.openQuestions.map(questionLine))}`,
  });
  list.push({
    label: 'requests',
    value: `${plural(s.openRequests, 'request bead')} not closed`,
  });
  if (s.disagreements.length > 0) {
    list.push({
      label: 'disagree',
      value: lines(s.disagreements),
    });
  }
  list.push({label: 'resume', value: command(s.resume ?? 'unknown', style)});
  return `${title(`${s.title ?? '(no title)'} (${shortId(s.sessionId)})`, style)}\n${fields(list, style)}`;
}

function sessionsBlock(
  v: SessionsValue,
  about: readonly string[],
  style: OutputStyle,
): string {
  const sources = fields(
    [
      {
        label: 'scan',
        value: `repo-status, ${v.windowDays} days: ${sourceWords(v.sources.scan)}`,
      },
      {
        label: 'threads',
        value: `threads --json: ${sourceWords(v.sources.threads)}`,
      },
      {
        label: 'processes',
        value: `readLiveSessions: ${sourceWords(v.sources.liveProcesses)}`,
      },
      {
        label: 'states',
        value: `triage live --json: ${sourceWords(v.sources.triageLive)}`,
      },
    ],
    style,
    0,
  );
  const rest = v.notListed
    .map((n) => `${plural(n.count, 'more session')} not listed: ${n.why}.`)
    .concat(
      v.notListedDisagreements > 0
        ? [
            `${plural(v.notListedDisagreements, 'session')} not listed ${v.notListedDisagreements === 1 ? 'has' : 'have'} sources that disagree (counted, not shown).`,
          ]
        : [],
    );
  return spacedList([
    sources,
    v.shown.length === 0
      ? body(
          'Checked: no session is working, idle or stopped with open work.',
          style,
        )
      : spacedList(v.shown.map((s) => sessionBlock(s, about, style))),
    rest.length === 0 ? '' : body(rest.join(' '), style),
  ]);
}

function beadBlock(m: BeadMatch, style: OutputStyle): string {
  const list: Field[] = [
    {
      label: 'status',
      value: `${m.status}${m.isRequest ? ' (a request)' : ''}, P${m.priority ?? '?'}`,
    },
    {label: 'matches', value: m.about.map((a) => `"${a}"`).join(', ')},
  ];
  if (m.holders != null) {
    list.push({label: 'holders', value: lines(holderLines(m.holders))});
  }
  return `${title(`${m.id} ${m.title}`, style)}\n${fields(list, style)}`;
}

function beadsBlock(
  v: BeadsValue,
  about: readonly string[],
  style: OutputStyle,
): string {
  const source =
    v.source.kind === 'git'
      ? `${v.source.path} at ${v.source.rev} (git show; --beads-at)`
      : `${v.source.path}, modified ${localTime(v.source.modifiedAt)} (the export can lag the database)`;
  const head = fields(
    [
      {label: 'read', value: source},
      ...(v.unparsed.count > 0
        ? [
            {
              label: 'unreadable',
              value: `${plural(v.unparsed.count, 'line')} (${v.unparsed.firstReason ?? ''})`,
            },
          ]
        : []),
    ],
    style,
    0,
  );
  const questions = spacedList([
    title(`Open questions: ${v.openQuestions.length}`, style),
    v.openQuestions.length === 0
      ? body('Checked: none open.', style)
      : fields(
          v.openQuestions.map((q) => ({
            label: `P${q.priority ?? '?'}`,
            value: `${q.id}, ${q.ageDays == null ? 'age unknown' : plural(q.ageDays, 'day')} old, ${q.sessionId == null ? 'no session' : `session ${q.sessionTitle ?? shortId(q.sessionId)}`}: ${q.title}`,
          })),
          style,
        ),
  ]);
  const matches =
    about.length === 0
      ? body('Matching beads: no --about given.', style)
      : spacedList([
          title(
            `Beads matching ${about.map((a) => `"${a}"`).join(', ')}: ${v.matches.length}`,
            style,
          ),
          v.matches.length === 0
            ? body('Checked: none.', style)
            : spacedList(v.matches.map((m) => beadBlock(m, style))),
        ]);
  return spacedList([
    head,
    questions,
    matches,
    body(
      `${plural(v.unmatchedInProgressRequests.count, 'in-progress request')} match nothing; list them with ${command(v.unmatchedInProgressRequests.command, style)}`,
      style,
    ),
  ]);
}

function partWords(section: Section<unknown>): string | null {
  if (section.kind === 'checked') return null;
  if (section.kind === 'notApplicable') {
    return `not applicable: ${section.reason}`;
  }
  return `could not check: ${section.reason}${section.command == null ? '' : `\n(${section.command})`}`;
}

function channelWords(p: EasProfileItem): string {
  const c = p.channel;
  if (c.source === 'eas.json') return c.value;
  if (c.source === 'app.json') return `${c.value} (from app.json)`;
  if (c.source === 'appConfig') {
    return `not in eas.json; set in ${c.file} (expo-channel-name), not read`;
  }
  return 'none set';
}

function buildLine(b: EasBuildItem): string {
  const parts = [
    b.status.toLowerCase(),
    `runtime ${b.runtime ?? 'unknown'}`,
    `version ${b.appVersion ?? '?'} (${b.appBuildVersion ?? '?'})`,
    b.finishedAt == null
      ? `created ${localTime(b.createdAt ?? '')}`
      : `finished ${localTime(b.finishedAt)}`,
    `commit ${b.gitCommit?.slice(0, 8) ?? 'unknown'}`,
  ];
  if (b.expiresAt != null) {
    parts.push(
      `${b.expired === true ? 'expired' : 'expires'} ${localTime(b.expiresAt)}`,
    );
  }
  return `${parts.join(', ')}; ${b.id}`;
}

function deviceAppsWords(d: PairedDeviceItem): string {
  const apps = d.apps;
  if (apps.kind === 'notApplicable') return apps.reason;
  if (apps.kind === 'couldNotCheck') return `could not check: ${apps.reason}`;
  if (apps.value.length === 0) return "checked: none of this app's bundle ids";
  return lines(
    apps.value.map(
      (a) =>
        `${a.name ?? a.bundleId} ${a.version ?? '?'} (${a.bundleVersion ?? '?'}), ${a.bundleId}; ${a.build == null ? 'its build is not among the builds EAS listed, so its runtime is unknown' : `EAS build ${a.build.id} (${a.build.profile ?? 'profile unknown'}), runtime ${a.build.runtime ?? 'unknown'}`}`,
    ),
  );
}

function screenWords(screen: DeviceValue['macScreen']): string {
  return screen.state === 'unlocked'
    ? 'unlocked (a local signing build can run)'
    : `${screen.state}: ${screen.reason}`;
}

/** An app without eas.json: its Xcode project and the scripts that get it out. */
function nativeBlock(
  native: NativeApp,
  /** Null when the Mac app's part, below it, prints it. */
  screen: DeviceValue['macScreen'] | null,
  style: OutputStyle,
): string {
  const {scripts, shipsWith, xcodeProjects} = native;
  const named = (group: string): string[] =>
    scripts.kind === 'checked'
      ? scripts.value.map((s) => s.name).filter((n) => n.startsWith(group))
      : [];
  const installs = named('install:');
  const builds = named('build:');
  return spacedList([
    title('How this app ships', style),
    fields(
      [
        {
          label: 'Xcode project',
          value:
            xcodeProjects.length === 0
              ? 'none at the top level'
              : lines(xcodeProjects),
        },
        {
          label: 'ships with',
          value:
            shipsWith.kind === 'checked'
              ? lines(shipsWith.value)
              : `could not tell: ${shipsWith.reason}`,
        },
        ...(installs.length === 0
          ? []
          : [{label: 'installs with', value: lines(installs)}]),
        ...(builds.length === 0
          ? []
          : [{label: 'builds with', value: lines(builds)}]),
        {
          label: 'EAS',
          value: 'no eas.json: no EAS builds and no over-the-air updates',
        },
        ...(screen == null
          ? []
          : [{label: 'screen', value: screenWords(screen)}]),
      ],
      style,
    ),
    scripts.kind === 'checked' && scripts.value.length > 0
      ? body('These are package.json scripts. None of them was run.', style)
      : '',
  ]);
}

function deviceBlock(v: DeviceValue, style: OutputStyle): string {
  const runtime =
    v.runtime.kind === 'checked'
      ? `${v.runtime.value.value} (${v.runtime.value.source})${v.runtime.value.note == null ? '' : `\n${v.runtime.value.note}`}`
      : (partWords(v.runtime) ?? '');
  const head = fields(
    [
      {
        label: 'bundle ids',
        value: v.bundleIds.length === 0 ? 'none known' : lines(v.bundleIds),
      },
      {label: 'Apple team', value: v.appleTeamId ?? 'not set in app.json'},
      {label: 'runtime', value: runtime},
      {
        label: 'workflows',
        value:
          v.workflows == null
            ? 'could not read .eas/workflows'
            : v.workflows.length === 0
              ? 'none in .eas/workflows'
              : lines(v.workflows),
      },
      {label: 'build quota', value: v.quota},
    ],
    style,
    0,
  );

  const profiles = spacedList([
    title('Build profiles (eas.json)', style),
    partWords(v.profiles) == null && v.profiles.kind === 'checked'
      ? fields(
          v.profiles.value.map((p) => ({
            label: p.name,
            value: `${p.distribution ?? 'store (eas default)'}${p.simulator ? ', simulator' : ''}${p.developmentClient ? ', dev client' : ''}; channel ${channelWords(p)}`,
          })),
          style,
        )
      : body(partWords(v.profiles) ?? '', style),
  ]);

  let builds: string;
  if (v.builds.kind === 'checked') {
    const value = v.builds.value;
    const byProfile = new Map<string, EasBuildItem[]>();
    for (const b of value.builds) {
      const key = b.profile ?? '(no profile)';
      byProfile.set(key, [...(byProfile.get(key) ?? []), b]);
    }
    builds = spacedList([
      title(
        `EAS builds: the last ${value.limit} iOS builds (${seconds(value.tookMs)})`,
        style,
      ),
      value.builds.length === 0
        ? body('Checked: none.', style)
        : fields(
            [...byProfile.entries()].map(([profile, list]) => ({
              label: profile,
              value: lines(list.map(buildLine)),
            })),
            style,
          ),
      fields([{label: 'more', value: command(value.command, style)}], style),
    ]);
  } else {
    builds = spacedList([
      title('EAS builds', style),
      body(partWords(v.builds) ?? '', style),
    ]);
  }

  let devices: string;
  if (v.devices.kind === 'checked') {
    devices = spacedList([
      title(
        `Paired devices: ${v.devices.value.length} (${v.deviceOwner})`,
        style,
      ),
      v.devices.value.length === 0
        ? body('Checked: none paired with this Mac.', style)
        : spacedList(
            v.devices.value.map((d) =>
              [
                title(deviceName(d), style, 1),
                fields(
                  [
                    {label: 'model', value: d.model},
                    {label: 'iOS', value: d.osVersion ?? 'unknown'},
                    {
                      label: 'state',
                      value: `${d.available === true ? 'available' : d.available === false ? 'unavailable' : 'unknown'} (devicectl: ${d.state ?? 'no state'}, ${d.pairingState ?? 'pairing unknown'})`,
                    },
                    {label: 'this app', value: deviceAppsWords(d)},
                  ],
                  style,
                  2,
                ),
              ].join('\n'),
            ),
          ),
    ]);
  } else {
    devices = spacedList([
      title('Paired devices', style),
      body(partWords(v.devices) ?? '', style),
    ]);
  }

  const mac = spacedList([
    title('Mac app (mac-build)', style),
    v.mac.kind === 'checked'
      ? fields(
          [
            ...v.mac.value.map((m) => ({
              label: m.variant,
              value: `${m.scheme} (${m.bundleId}): ${m.installed.kind === 'absent' ? `not installed at ${m.installed.path}` : m.installed.kind === 'unreadable' ? `installed at ${m.installed.path}, version unreadable: ${m.installed.reason}` : `installed, version ${m.installed.version ?? '?'} (${m.installed.build ?? '?'})`}`,
            })),
            {
              label: 'screen',
              value: screenWords(v.macScreen),
            },
          ],
          style,
        )
      : body(partWords(v.mac) ?? '', style),
  ]);

  // Without eas.json the EAS parts hold nothing, and nativeBlock says so once.
  if (v.native != null) {
    const macPart = v.mac.kind === 'notApplicable' ? '' : mac;
    return spacedList([
      nativeBlock(v.native, macPart === '' ? v.macScreen : null, style),
      devices,
      macPart,
    ]);
  }
  return spacedList([head, profiles, builds, devices, mac]);
}

type BlockName = keyof RepoState['sections'];

/**
 * The sections' order (home-base-5igc3.116 M1): what decides whether to start
 * comes first; the branch detail comes last, next to the ledger.
 */
const STATUS_ORDER: readonly BlockName[] = [
  'main',
  'sessions',
  'beads',
  'device',
  'pullRequests',
  'worktrees',
  'branches',
];

/** One repo: READ FIRST, then each section. */
export function repoBlock(
  repo: RepoState,
  about: readonly string[],
  style: OutputStyle,
): string {
  const {sections} = repo;
  const out: string[] = [
    paint(
      `━━ ${repo.input} ━━  ${repo.input === repo.path ? '' : `${repo.path}  `}(${seconds(repo.tookMs)})`,
      ['bold', 'accent'],
      style.color,
    ),
  ];

  out.push(
    spacedList([
      sectionHeader('READ FIRST', {color: style.color, emoji: '📌'}),
      repo.readFirst.length === 0
        ? body(
            'Nothing here would change what you do: main matches origin, and no section failed.',
            style,
          )
        : spacedList(
            repo.readFirst.map((item, i) => readFirstItem(item, i, style)),
          ),
      coverageBlock(repo, about, style),
    ]),
  );

  const blocks = new Map<BlockName, string>();
  blocks.set(
    'main',
    spacedList([
      sectionHeader('MAIN', {color: style.color, emoji: '🏠'}),
      notChecked(sections.main, style) ??
        (sections.main.kind === 'checked'
          ? mainBlock(sections.main.value, repo.fetch, style)
          : ''),
    ]),
  );

  const branches = sections.branches;
  blocks.set(
    'branches',
    spacedList([
      sectionHeader('BRANCHES', {color: style.color, emoji: '🌿'}),
      notChecked(branches, style) ??
        (branches.kind === 'checked'
          ? spacedList([
              body(
                `${plural(branches.value.total, 'branch')} (local, origin-only and archive/ included, at any age): ${branches.value.listed.length} with work not on main or more of it on origin, listed below; ${branches.value.merged} merged and ${branches.value.mirrored} mirrored, counted and not listed.`,
                style,
              ),
              branches.value.prsNotChecked == null
                ? ''
                : body(
                    paint(
                      `PRs not checked: ${branches.value.prsNotChecked}`,
                      ['yellow'],
                      style.color,
                    ),
                    style,
                  ),
              branches.value.listed.length === 0
                ? body('Checked: none.', style)
                : spacedList(
                    branches.value.listed.map((b) =>
                      branchBlock(b, about, style),
                    ),
                  ),
            ])
          : ''),
    ]),
  );

  const prs = sections.pullRequests;
  blocks.set(
    'pullRequests',
    spacedList([
      sectionHeader('PULL REQUESTS', {color: style.color, emoji: '🔃'}),
      notChecked(prs, style) ??
        (prs.kind === 'checked'
          ? spacedList([
              body(
                `${plural(prs.value.prs.length, 'open PR')}, drafts included (gh listed ${prs.value.indexCount} of at most ${prs.value.indexLimit} PRs${prs.value.indexCount >= prs.value.indexLimit ? ': older PRs, open ones included, may be missing' : ''}).`,
                style,
              ),
              prs.value.prs.length === 0
                ? body('Checked: none.', style)
                : spacedList(
                    prs.value.prs.map((p) => prBlock(p, about, style)),
                  ),
            ])
          : ''),
    ]),
  );

  const worktrees = sections.worktrees;
  blocks.set(
    'worktrees',
    spacedList([
      sectionHeader('WORKTREES', {color: style.color, emoji: '🗂️'}),
      notChecked(worktrees, style) ??
        (worktrees.kind === 'checked'
          ? spacedList([
              worktrees.value.failures.length === 0
                ? ''
                : body(
                    `Could not read: ${worktrees.value.failures.join('; ')}`,
                    style,
                  ),
              worktreesBlock(worktrees.value.checkouts, sections, about, style),
            ])
          : ''),
    ]),
  );

  const sessions = sections.sessions;
  blocks.set(
    'sessions',
    spacedList([
      sectionHeader('SESSIONS', {color: style.color, emoji: '🧵'}),
      notChecked(sessions, style) ??
        (sessions.kind === 'checked'
          ? sessionsBlock(sessions.value, about, style)
          : ''),
    ]),
  );

  const beads = sections.beads;
  blocks.set(
    'beads',
    spacedList([
      sectionHeader('BEADS AND QUESTIONS', {color: style.color, emoji: '❓'}),
      notChecked(beads, style) ??
        (beads.kind === 'checked' ? beadsBlock(beads.value, about, style) : ''),
    ]),
  );

  const device = sections.device;
  blocks.set(
    'device',
    spacedList([
      sectionHeader('REACHING THE DEVICE', {color: style.color, emoji: '📱'}),
      notChecked(device, style) ??
        (device.kind === 'checked' ? deviceBlock(device.value, style) : ''),
    ]),
  );

  return spacedList([
    ...out,
    ...STATUS_ORDER.map((name) => blocks.get(name) ?? ''),
  ]);
}

/**
 * V8 (home-base-5igc3.113.12): the output's first lines when a test-only
 * fixture variable is set; empty otherwise.
 */
export function fixtureHeader(
  state: ProjectState,
  style: OutputStyle,
): string[] {
  if (state.fixtureData.length === 0) return [];
  return [
    paint(
      `FIXTURE DATA: this output is not real. ${state.fixtureData.join('; ')}`,
      ['bold', 'red'],
      style.color,
    ),
  ];
}

/** How many items of one kind, and files of one item, the short form prints. */
const SHORT_ITEMS = 5;
const SHORT_FILES = 8;
/** The kinds a busy repo can have dozens of, and where the full output has them. */
const SHORTENED: Partial<Record<ReadFirstItem['kind'], [string, string]>> = {
  bead: ['matching bead', 'BEADS AND QUESTIONS'],
  match: ['match', 'READ FIRST'],
  question: ['open question', 'BEADS AND QUESTIONS'],
  session: ['session', 'SESSIONS'],
};

/**
 * READ FIRST cut to a screen or two: it is the first command an agent runs, and
 * in home-base the whole of it was 65,000 characters (2026-12-21). Each cut is
 * counted where it was made; the items keep their numbers; an item that could
 * not be checked is never cut.
 */
function shortItems(
  items: readonly ReadFirstItem[],
  style: OutputStyle,
): string {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const [i, item] of items.entries()) {
    const words = SHORTENED[item.kind];
    const n = (seen.get(item.kind) ?? 0) + 1;
    seen.set(item.kind, n);
    if (words == null || n <= SHORT_ITEMS) {
      const cut = item.files.length - SHORT_FILES;
      out.push(
        readFirstItem(
          cut <= 0
            ? item
            : {
                ...item,
                files: [
                  ...item.files.slice(0, SHORT_FILES),
                  `and ${plural(cut, 'more file')}`,
                ],
              },
          i,
          style,
        ),
      );
    } else if (n === SHORT_ITEMS + 1) {
      const left =
        items.filter((other) => other.kind === item.kind).length - SHORT_ITEMS;
      out.push(
        body(
          `${plural(left, `more ${words[0]}`)} not shown here: see ${words[1]} in the full output`,
          style,
        ),
      );
    }
  }
  return spacedList(out);
}

/**
 * READ FIRST only, per repo, with the command for everything else.
 * `rest` starts that command: the repo and --about are added to it.
 */
export function renderReadFirstOnly(
  state: ProjectState,
  header: string,
  style: OutputStyle,
  rest: string,
): string {
  const about =
    state.about.length === 0
      ? ''
      : ` --about ${state.about.map((a) => JSON.stringify(a)).join(' --about ')}`;
  return `${spacedList([
    ...fixtureHeader(state, style),
    `${header}: READ FIRST, generated ${localTime(state.generatedAt)}`,
    ...state.repos.map((repo) =>
      spacedList([
        paint(
          `━━ ${repo.input} ━━  READ FIRST (${seconds(repo.tookMs)})`,
          ['bold'],
          style.color,
        ),
        repo.readFirst.length === 0
          ? body('Nothing here would change what you do.', style)
          : shortItems(repo.readFirst, style),
        coverageBlock(repo, state.about, style),
        body(
          `Everything else: ${command(`${rest} ${repo.input}${about}`, style)}`,
          style,
        ),
      ]),
    ),
  ])}\n`;
}

/** The first lines: the version, the times and what was asked. */
export function factsHeader(
  state: ProjectState,
  header: string,
  style: OutputStyle,
): string {
  const took = state.repos
    .map((r) => `${r.input} ${seconds(r.tookMs)}`)
    .join(', ');
  const top = [
    `${header}: generated ${localTime(state.generatedAt)}; took ${took}`,
    `${pad(HEADER_COLUMN)}about: ${state.about.length === 0 ? 'none given' : state.about.map((a) => `"${a}"`).join(', ')}`,
    ...state.beadsAt.map(
      (b) => `${pad(HEADER_COLUMN)}beads of ${b.path} read at ${b.rev}`,
    ),
  ].join('\n');
  return spacedList([...fixtureHeader(state, style), top]);
}
