/**
 * Tab titles that follow the handoff chain (epic home-base-mbnjv D8, C7;
 * built by home-base-mbnjv.3 item 5).
 *
 * - A SUCCESSOR's tab (a session bead with a `continues:` label, or since
 *   home-base-ej8ag.5 I5 one with `compactions:` of 1 or more) is titled
 *   after its session, sessionName(repoTag, title, marks), the same name its
 *   workspace, its --name and its --remote-control name use (item 6). The
 *   marks come from its labels (home-base-6n7my.2 D9). The tab is the bead's
 *   own `cmux-surface:` label, never a guess: no label, no rename.
 * - The PREDECESSOR's tab is marked handed off by `thread handoff` right after
 *   the successor's tab opened, on the caller's own CMUX_SURFACE_ID
 *   (handoff-successor.ts), with handedOffTabTitle below. A session that
 *   handed off (handedOffByLabels) is never renamed here, so the mark stays;
 *   one whose handoff was refused or deferred never got the mark, and is.
 *
 * IDEMPOTENT WITHOUT READING cmux. tab-titles.jsonl records every title this
 * module set, AFTER the rename succeeded. A tab whose newest record already
 * equals the title is left alone, so a sync costs no cmux call until the
 * session's name changes, and a name Justin gives the tab by hand stays until
 * then.
 *
 * KNOB. Only when componentConfig.thread.nameWorkspaces AND
 * componentConfig.thread.handoff.successor are on in the session's checkout
 * (feature-knobs rule: new behaviour, default off). The caller passes the
 * result as `enabled`.
 */

import type {CmuxRunner} from './cmux';
import type {HandoffNumber} from './handoff-number';
import type {EnvLike} from './paths';
import type {WorkspaceSession} from './workspace-name';

import {appendFileSync, mkdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {z} from 'zod';

import {readCmuxTree, renameTab, workspaceOfSurface} from './cmux';
import {hasCountedCompaction} from './compaction-count';
import {threadsStateDir} from './paths';
import {
  AUTO_TITLE_LABEL,
  CMUX_SURFACE_LABEL_PREFIX,
  CONTINUES_LABEL_PREFIX,
  handedOffByLabels,
  labelValue,
} from './session-bead';
import {handoffNumberText, sessionMarksOf, sessionName} from './session-name';

/** What the predecessor's tab title starts with once it handed off. */
export const HANDED_OFF_TAB_MARK = '↪ ';

/**
 * The predecessor's tab title (home-base-9ihcl.10): the mark, its OWN place in
 * the chain and its successor's, then its own name without the number, for
 * example `↪ #2 handed off to #3: [MAYOR][HOME] <title>`. The original of a
 * chain (number 0) reads `↪ handed off to #1: …`; an unknown number reads
 * `↪ #? handed off to #?: …`, never a guess (rule 7). The numbers are spelled
 * by handoffNumberText, as in the session name (home-base-1rxt0.2 D4); until
 * 2026-11-12 they were `H2` and `H3`.
 *
 * Before 2026-11-10 the title was `↪ handed off: ` plus the SUCCESSOR's name,
 * so every handed-off tab showed the next session's number and two tabs in
 * one workspace could carry the same one.
 */
export function handedOffTabTitle(input: {
  /**
   * The chain's name (home-base-l2ejg.11), shown after the tag as in every
   * name: `[TAG][Moe] <title>`. Absent or null: no name, as before.
   */
  chain?: null | string;
  mayor: boolean;
  /** This session's own number (handoffNumberOf), the one its successor's name adds 1 to. */
  own: HandoffNumber;
  repoTag: string | null;
  /** This session's title, as its successor's name uses it. */
  title: string;
}): string {
  const {own} = input;
  const unknown = handoffNumberText('unknown');
  const chain =
    own.kind === 'unknown'
      ? `${unknown} handed off to ${unknown}`
      : own.number === 0
        ? `handed off to ${handoffNumberText(1)}`
        : `${handoffNumberText(own.number)} handed off to ${handoffNumberText(own.number + 1)}`;
  const name = sessionName(input.repoTag, input.title, {
    chain: input.chain ?? null,
    handoff: null,
    mayor: input.mayor,
  });
  return `${HANDED_OFF_TAB_MARK}${chain}: ${name}`;
}

/**
 * Whether a tab title is one handedOffTabTitle wrote, in either spelling: `#2`
 * since home-base-1rxt0.2, `H2` before it (old tabs keep their titles).
 */
export function isHandedOffTabTitle(title: string): boolean {
  return /^↪ (?:[H#](?:\d+|\?) )?handed off to [H#](?:\d+|\?): /u.test(title);
}

export function tabTitlesPath(env: EnvLike = process.env): string {
  return join(threadsStateDir(env), 'tab-titles.jsonl');
}

const recordSchema = z.object({
  at: z.string(),
  beadId: z.string(),
  surfaceId: z.string(),
  title: z.string(),
});

export type TabTitleRecord = z.infer<typeof recordSchema>;

export type TabTitlesRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'read'; records: TabTitleRecord[]};

/** Every record; a missing file is none, an unparseable line is a failure. */
export function readTabTitles(env: EnvLike): TabTitlesRead {
  const path = tabTitlesPath(env);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {kind: 'read', records: []};
    }
    return {kind: 'failed', reason: `${path}: ${String(error)}`};
  }
  const records: TabTitleRecord[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue;
    let json: unknown;
    try {
      json = JSON.parse(line) as unknown;
    } catch {
      json = undefined;
    }
    const parsed = recordSchema.safeParse(json);
    if (!parsed.success) {
      return {
        kind: 'failed',
        reason: `${path} line ${index + 1} is not a tab-title record`,
      };
    }
    records.push(parsed.data);
  }
  return {kind: 'read', records};
}

function appendTabTitle(
  record: TabTitleRecord,
  env: EnvLike,
): {error: string; kind: 'failed'} | {kind: 'ok'} {
  const path = tabTitlesPath(env);
  try {
    mkdirSync(dirname(path), {recursive: true});
    appendFileSync(path, `${JSON.stringify(record)}\n`);
    return {kind: 'ok'};
  } catch (error) {
    return {error: `${path}: ${String(error)}`, kind: 'failed'};
  }
}

export type TabTitleOutcome =
  | {kind: 'off'}
  /** Not a successor, still auto-titled, or already handed off. */
  | {kind: 'skipped'; reason: string}
  | {kind: 'unchanged'; surfaceId: string; title: string}
  | {kind: 'failed'; reason: string}
  | {
      kind: 'renamed';
      /** Set when the record could not be written after the rename. */
      recordFailed: string | null;
      surfaceId: string;
      title: string;
    };

/** Title a successor's own tab after its session (see the header). */
export async function syncTabTitle(input: {
  enabled: boolean;
  env: EnvLike;
  now?: Date;
  run: CmuxRunner;
  session: WorkspaceSession;
}): Promise<TabTitleOutcome> {
  const {env, session} = input;
  if (!input.enabled) return {kind: 'off'};
  const {labels} = session;
  // home-base-ej8ag.5 I5: a session whose number counts a compaction is titled
  // like a successor, so a chain's first session that compacts shows [#1].
  if (
    !labels.some((label) => label.startsWith(CONTINUES_LABEL_PREFIX)) &&
    !hasCountedCompaction(labels)
  ) {
    return {
      kind: 'skipped',
      reason:
        'not a successor (no continues: label) and no compaction counted (no compactions: label)',
    };
  }
  // home-base-dfilh.10: handedOffByLabels, not the handed-off label alone.
  // The handed-off mark is written only after the successor's tab opened
  // (handoff-successor.ts step 7, exit 0). A handoff the gate refused or
  // deferred wrote `handed-off` and never reached step 7, so its tab still
  // carries its own name and the session is still the live one: its tab keeps
  // following its name. With the label alone, a renamed refused session's tab
  // kept its old name.
  if (handedOffByLabels(labels)) {
    return {
      kind: 'skipped',
      reason: 'the session handed off, so its tab keeps the handed-off mark',
    };
  }
  if (labels.includes(AUTO_TITLE_LABEL)) {
    return {
      kind: 'skipped',
      reason: `the session still carries ${AUTO_TITLE_LABEL}`,
    };
  }
  const surfaceId = labelValue(labels, CMUX_SURFACE_LABEL_PREFIX);
  if (surfaceId == null) {
    return {
      kind: 'skipped',
      reason: `the session bead has no ${CMUX_SURFACE_LABEL_PREFIX} label, so its tab is not known`,
    };
  }
  const title = sessionName(
    session.repoTag,
    session.title,
    sessionMarksOf(labels, {chainNames: session.chainNames === true}),
  );
  const read = readTabTitles(env);
  if (read.kind === 'failed') return {kind: 'failed', reason: read.reason};
  const want = surfaceId.toUpperCase();
  const newest = read.records
    .filter((record) => record.surfaceId.toUpperCase() === want)
    .at(-1);
  if (newest?.title === title) return {kind: 'unchanged', surfaceId, title};
  const tree = await readCmuxTree(input.run);
  if (tree.kind === 'unreadable') {
    return {kind: 'failed', reason: tree.reason};
  }
  const workspaceId = workspaceOfSurface(tree.tree, surfaceId);
  if (workspaceId == null) {
    return {
      kind: 'failed',
      reason: `the session's tab ${surfaceId} is not open in cmux`,
    };
  }
  const renamed = await renameTab(input.run, workspaceId, surfaceId, title);
  if (renamed.kind === 'failed') {
    return {kind: 'failed', reason: `the rename failed: ${renamed.reason}`};
  }
  const appended = appendTabTitle(
    {
      at: (input.now ?? new Date()).toISOString(),
      beadId: session.beadId,
      surfaceId,
      title,
    },
    env,
  );
  return {
    kind: 'renamed',
    recordFailed: appended.kind === 'failed' ? appended.error : null,
    surfaceId,
    title,
  };
}

/** One line for a person or a log. */
export function describeTabTitle(outcome: TabTitleOutcome): string {
  switch (outcome.kind) {
    case 'off':
      return 'tab title: off (componentConfig.thread.nameWorkspaces and componentConfig.thread.handoff.successor are not both true)';
    case 'skipped':
      return `tab title not set: ${outcome.reason}`;
    case 'unchanged':
      return `tab title already "${outcome.title}"`;
    case 'failed':
      return `tab title not set: ${outcome.reason}`;
    case 'renamed':
      return outcome.recordFailed == null
        ? `renamed tab ${outcome.surfaceId} to "${outcome.title}"`
        : `renamed tab ${outcome.surfaceId} to "${outcome.title}"\n⚠️ the record could not be written, so the next sync renames it again: ${outcome.recordFailed}`;
  }
}
