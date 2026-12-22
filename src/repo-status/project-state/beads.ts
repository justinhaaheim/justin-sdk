/**
 * BEADS AND QUESTIONS (home-base-5igc3.113.4): a repo's beads read from its
 * export with the SDK's readers, never br, so it works for any repo; or, with
 * `--beads-at <repo>=<rev>`, from the export at a past commit (`git show`,
 * read-only), for replays.
 *
 * D9: every open P0 question in the repo is on the first screen with its age,
 * whatever --about says. D6: a bead matches when its title or description
 * contains an --about value, case-insensitively.
 */

import type {TreeIssue} from '../../thread/session-tree';
import type {BeadMatch, BeadsValue, QuestionItem, Section} from './types';

import {existsSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';

import {recordedBeadsJsonl} from '../../beads/jsonl';
import {verdictOf} from '../../thread/blocking-units';
import {parseExport} from '../../thread/session-tree';
import {gitRead} from '../checkouts';
import {matchesAbout} from './read-first';

const DAY_MS = 24 * 60 * 60 * 1000;
const SID = 'sid:';
const ASK = 'ask';
const REQUEST = 'request';

/** At most this many holder lookups per repo; the rest name the command. */
export const HOLDER_LOOKUPS = 10;

export type ExportText =
  | {command: string; kind: 'couldNotCheck'; reason: string}
  | {kind: 'notApplicable'; reason: string}
  | {
      kind: 'read';
      records: TreeIssue[];
      source: BeadsValue['source'];
      unparsed: BeadsValue['unparsed'];
    };

function parsedRecords(
  path: string,
  text: string,
  beadsDir: string,
): {records: TreeIssue[]; unparsed: BeadsValue['unparsed']} {
  const parsed = parseExport(path, text);
  const records: TreeIssue[] = [];
  let count = 0;
  let firstReason: string | null = null;
  for (const line of parsed.lines) {
    if (!line.ok) {
      count += 1;
      firstReason ??= `line ${line.lineNumber}: ${line.reason}`;
      continue;
    }
    if (line.issue.status === 'tombstone') continue;
    records.push({...line.issue, beadsDir, parentIds: line.parentIds});
  }
  return {records, unparsed: {count, firstReason}};
}

/**
 * The repo's export, or the export at `rev` when given. A repo with no
 * `.beads/` is not applicable; a file that cannot be found or read is
 * could-not-check, never "no beads".
 */
export function readRepoBeads(root: string, rev: string | null): ExportText {
  const beadsDir = join(root, '.beads');
  if (rev != null) {
    const spec = `${rev}:.beads/issues.jsonl`;
    const shown = gitRead(root, ['show', spec]);
    if (!shown.ok) {
      return {
        command: `git -C ${root} show ${spec}`,
        kind: 'couldNotCheck',
        reason: shown.error,
      };
    }
    return {
      kind: 'read',
      ...parsedRecords(spec, shown.value, beadsDir),
      source: {kind: 'git', path: '.beads/issues.jsonl', rev},
    };
  }
  if (!existsSync(beadsDir)) {
    return {
      kind: 'notApplicable',
      reason: `no .beads directory in ${root}: this repo has no beads`,
    };
  }
  const located = recordedBeadsJsonl(beadsDir);
  if (located.kind === 'failed') {
    return {
      command: `br --db ${join(beadsDir, 'beads.db')} where`,
      kind: 'couldNotCheck',
      reason: `which export to read is unknown: ${located.reason}`,
    };
  }
  try {
    const text = readFileSync(located.path, 'utf8');
    const modifiedAt = statSync(located.path).mtime.toISOString();
    return {
      kind: 'read',
      ...parsedRecords(located.path, text, beadsDir),
      source: {kind: 'export', modifiedAt, path: located.path},
    };
  } catch (error) {
    return {
      command: `ls -l ${located.path}`,
      kind: 'couldNotCheck',
      reason: `could not read ${located.path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function isQuestion(issue: TreeIssue): boolean {
  return issue.issueType === 'question' || issue.labels.includes(ASK);
}

export function sessionOfBead(issue: TreeIssue): string | null {
  const label = issue.labels.find((l) => l.startsWith(SID));
  return label == null ? null : label.slice(SID.length).toLowerCase();
}

function priorityRank(p: number | null): number {
  return p ?? 9;
}

/**
 * Calendar days from the day it was filed to today, in local time: a
 * question filed on 2026-11-07 is 44 days old on 2026-12-21 at any hour.
 */
export function ageDays(createdAt: string | null, now: Date): number | null {
  if (createdAt == null) return null;
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return null;
  const dayOf = (d: Date): number =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // Rounded: a daylight-saving change makes one day 23 or 25 hours.
  return Math.round((dayOf(now) - dayOf(at)) / DAY_MS);
}

/** Every open question, P0 first, then by priority, oldest first inside one. */
export function openQuestionsOf(
  records: readonly TreeIssue[],
  now: Date,
  sessionTitles: ReadonlyMap<string, string>,
): QuestionItem[] {
  return records
    .filter((r) => isQuestion(r) && r.status !== 'closed')
    .map((r) => {
      const sessionId = sessionOfBead(r);
      return {
        ageDays: ageDays(r.createdAt, now),
        // V5 (home-base-5igc3.113.12): the SDK's blocking rule, as triage
        // reads it (src/triage/blockers.ts, itemBlockingOf), never a P0 test.
        blocking: verdictOf(r),
        createdAt: r.createdAt,
        id: r.id,
        priority: r.priority,
        sessionId,
        sessionTitle:
          sessionId == null ? null : (sessionTitles.get(sessionId) ?? null),
        status: r.status,
        title: r.title,
      };
    })
    .sort((a, b) => {
      const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
      if (byPriority !== 0) return byPriority;
      return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
    });
}

/** The --about values a bead's title or description contains. */
export function beadAbout(
  issue: TreeIssue,
  about: readonly string[],
): string[] {
  return about.filter(
    (value) =>
      matchesAbout(issue.title, value) ||
      (issue.description != null && matchesAbout(issue.description, value)),
  );
}

function matchOrder(m: BeadMatch): number {
  if (m.status === 'in_progress') return 0;
  if (m.isRequest) return 1;
  return 2;
}

/**
 * Every bead not closed whose title or description contains an --about
 * value: in progress first, requests next, then by priority. Holders are
 * filled in later, for the in-progress ones.
 */
export function beadMatches(
  records: readonly TreeIssue[],
  about: readonly string[],
): BeadMatch[] {
  if (about.length === 0) return [];
  return records
    .filter((r) => r.status !== 'closed')
    .map((r) => ({issue: r, matched: beadAbout(r, about)}))
    .filter(({matched}) => matched.length > 0)
    .map(({issue, matched}) => ({
      about: matched,
      holders: null,
      id: issue.id,
      isRequest: issue.labels.includes(REQUEST),
      priority: issue.priority,
      status: issue.status,
      title: issue.title,
    }))
    .sort((a, b) => {
      const byOrder = matchOrder(a) - matchOrder(b);
      if (byOrder !== 0) return byOrder;
      const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
      if (byPriority !== 0) return byPriority;
      return a.id.localeCompare(b.id);
    });
}

/**
 * How a printed command runs br on this repo's beads: from inside the repo, so
 * mise runs the br the repo pins. Never `br --db <path>` from home-base: that
 * runs home-base's br on the other repo's database and can migrate it
 * (home-base-owau7; home-base-5igc3.113.10 F7).
 */
export function brDbFlag(root: string): string {
  return `cd ${root} && br`;
}

/** BEADS AND QUESTIONS, without holders (the collector adds them). */
export function beadsSection(input: {
  about: readonly string[];
  exported: ExportText;
  now: Date;
  root: string;
  sessionTitles: ReadonlyMap<string, string>;
}): Section<BeadsValue> {
  const {about, exported, now, root} = input;
  if (exported.kind === 'notApplicable') {
    return {kind: 'notApplicable', reason: exported.reason};
  }
  if (exported.kind === 'couldNotCheck') {
    return {
      command: exported.command,
      kind: 'couldNotCheck',
      reason: exported.reason,
    };
  }
  const matches = beadMatches(exported.records, about);
  const matched = new Set(matches.map((m) => m.id));
  const unmatched = exported.records.filter(
    (r) =>
      r.status === 'in_progress' &&
      r.labels.includes(REQUEST) &&
      !matched.has(r.id),
  ).length;
  return {
    kind: 'checked',
    value: {
      matches,
      openQuestions: openQuestionsOf(
        exported.records,
        now,
        input.sessionTitles,
      ),
      source: exported.source,
      unmatchedInProgressRequests: {
        command: `${brDbFlag(root)} list --status in_progress --label request`,
        count: unmatched,
      },
      unparsed: exported.unparsed,
    },
  };
}
