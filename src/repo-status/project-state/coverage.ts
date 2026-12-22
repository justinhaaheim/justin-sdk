/**
 * What READ FIRST was built from, for its closing lines: how many branches,
 * open PRs and checkouts were read, how many match --about, and everything
 * that was not read (home-base-5igc3.116.2). Without it, readers of the short
 * form said that nothing had been fetched, and ran git again to learn whether
 * another checkout edits the file.
 *
 * `unknown` decides what may be claimed. Only an empty one lets the output say
 * that nothing else matches, so every way a match could have been missed puts
 * an entry in it: a section that failed, one item of it that failed, a fetch
 * that was not made, and what this tool never compares (commits of origin's
 * main that main lacks, the files inside an untracked folder, the commits of a
 * detached HEAD). A pure function over the sections, like READ FIRST itself.
 */

import type {
  BranchItem,
  FetchOutcome,
  ReadFirstCoverage,
  RepoSections,
} from './types';

import {aboutHits, plural} from './read-first';

/** How many branches, PRs or paths one entry of `unknown` names. */
const NAMED = 3;

function named(values: readonly string[]): string {
  const rest = values.length - NAMED;
  return `(${values.slice(0, NAMED).join(', ')}${rest > 0 ? ` and ${rest} more` : ''})`;
}

function branchMatches(branch: BranchItem, about: readonly string[]): boolean {
  if (branch.hits.length > 0) return true;
  const files = branch.origin.kind === 'differs' ? branch.origin.files : null;
  return aboutHits(about, {files, name: null, title: null}).length > 0;
}

function branchCoverage(
  section: RepoSections['branches'],
  about: readonly string[],
  unknown: string[],
): ReadFirstCoverage['branches'] {
  if (section.kind !== 'checked') {
    unknown.push('every branch');
    return null;
  }
  const {listed, merged, mirrored} = section.value;
  const read = listed.filter((b) => b.changedFiles != null);
  const unread = listed.filter((b) => b.changedFiles == null);
  if (unread.length > 0) {
    unknown.push(
      `the changed files of ${plural(unread.length, 'branch')} ${named(unread.map((b) => b.name))}`,
    );
  }
  const copies = listed.filter(
    (b) =>
      b.origin.kind === 'unknown' ||
      (b.origin.kind === 'differs' && b.origin.files == null),
  );
  if (copies.length > 0) {
    unknown.push(
      `what origin's copy adds to ${plural(copies.length, 'branch')} ${named(copies.map((b) => b.name))}`,
    );
  }
  return {
    archived: read.filter((b) => b.hiddenByDefault === 'archive').length,
    copiedInArchive: mirrored,
    matching:
      about.length === 0
        ? null
        : listed.filter((b) => branchMatches(b, about)).length,
    merged,
    old: read.filter(
      (b) => b.hiddenByDefault != null && b.hiddenByDefault !== 'archive',
    ).length,
    read: read.length,
    remoteOnly: read.filter((b) => b.where === 'remote-only').length,
  };
}

function pullRequestCoverage(
  section: RepoSections['pullRequests'],
  about: readonly string[],
  unknown: string[],
): ReadFirstCoverage['pullRequests'] {
  if (section.kind !== 'checked') {
    unknown.push('the open PRs');
    return null;
  }
  const {indexCount, indexLimit, prs} = section.value;
  const unread = prs.filter((pr) => pr.files == null);
  if (unread.length > 0) {
    unknown.push(
      `the changed files of ${plural(unread.length, 'open PR')} ${named(unread.map((pr) => `#${pr.number}`))}`,
    );
  }
  if (indexCount >= indexLimit) {
    unknown.push(`open PRs older than the ${indexLimit} PRs gh listed`);
  }
  return {
    matching:
      about.length === 0 ? null : prs.filter((p) => p.hits.length > 0).length,
    read: prs.length - unread.length,
  };
}

function checkoutCoverage(
  section: RepoSections['worktrees'],
  about: readonly string[],
  unknown: string[],
): ReadFirstCoverage['checkouts'] {
  if (section.kind !== 'checked') {
    unknown.push('the uncommitted paths of every checkout');
    return null;
  }
  const {checkouts} = section.value;
  const unread = checkouts.filter((wt) => wt.uncommitted == null);
  if (unread.length > 0) {
    unknown.push(
      `the uncommitted paths of ${plural(unread.length, 'checkout')} ${named(unread.map((wt) => wt.path))}`,
    );
  }
  if (about.length > 0) {
    // `git status` names an untracked folder once, not the files inside it.
    const folders = checkouts.flatMap((wt) =>
      (wt.uncommitted ?? [])
        .filter((path) => path.endsWith('/'))
        .map((path) => `${wt.path}/${path}`),
    );
    if (folders.length > 0) {
      unknown.push(
        `the files inside ${plural(folders.length, 'untracked folder')} ${named(folders)}`,
      );
    }
    const detached = checkouts.filter((wt) => wt.exists && wt.branch == null);
    if (detached.length > 0) {
      unknown.push(
        `the commits of ${plural(detached.length, 'checkout')} on a detached HEAD ${named(detached.map((wt) => wt.path))}`,
      );
    }
  }
  return {
    matching:
      about.length === 0
        ? null
        : checkouts.filter((wt) => wt.hits.length > 0).length,
    read: checkouts.length - unread.length,
  };
}

export function readFirstCoverage(input: {
  about: readonly string[];
  fetch: FetchOutcome | null;
  sections: RepoSections;
}): ReadFirstCoverage {
  const {about, fetch, sections} = input;
  const unknown: string[] = [];
  if (fetch?.kind !== 'checked') unknown.push('what origin holds now');
  const {main} = sections;
  if (main.kind !== 'checked') {
    unknown.push('how the default branch compares with origin');
  } else if (about.length > 0 && main.value.upstream !== 'none') {
    const {behind, ref} = main.value.upstream;
    if (behind > 0) {
      unknown.push(
        `${plural(behind, 'commit')} on ${ref} that ${main.value.branch} lacks`,
      );
    }
  }
  const branches = branchCoverage(sections.branches, about, unknown);
  const pullRequests = pullRequestCoverage(
    sections.pullRequests,
    about,
    unknown,
  );
  const checkouts = checkoutCoverage(sections.worktrees, about, unknown);
  return {branches, checkouts, pullRequests, unknown};
}
