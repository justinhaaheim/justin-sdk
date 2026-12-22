/**
 * One run over every repo: the fetch, the git sections, the device, the
 * sessions and beads, and, when asked, the branch ledger's own report.
 *
 * WHAT RUNS AT THE SAME TIME. git, gh, eas and devicectl are read with
 * synchronous calls, so each such part runs in a child process of its own
 * (part.ts), at most MAX_PARTS at once, while this process reads the sessions
 * and beads. For one repo: the fetch first, because both reports compare with
 * origin; then the branches, the checkouts (in slices when there are many) and
 * the ledger side by side; the device beside all of them.
 *
 * TWO REPORTS PER REPO, on purpose (home-base-5igc3.116.1). The sections need
 * every branch at any age, and each one's files; the ledger drops old and
 * archive/ branches BEFORE it measures, and its counts, its overlaps and its
 * submodule audit are claims about the branches left. One report cannot carry
 * both without rebuilding those from outside report.ts, and the ledger must not
 * change (M4). They share the proof cache on disk.
 */

import type {EnvLike} from '../../thread/paths';
import type {CheckoutsReport} from '../checkouts';
import type {ReportOptions} from '../report';
import type {PartAnswer, PartRequest} from './part';
import type {
  FetchOutcome,
  ProjectState,
  RepoSections,
  RepoState,
} from './types';

import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import {readFetchAge} from '../fetch-age';
import {brDbFlag} from './beads';
import {
  everySection,
  listCheckouts,
  openRepo,
  worktreesSection,
} from './collect';
import {collectSessionsAndBeads, startSources} from './collect-sessions';
import {readFirstCoverage} from './coverage';
import {buildReadFirst} from './read-first';
import {
  childFailure,
  fixtureSources,
  realSources,
  runChild,
  type SourcesFixture,
} from './sources';
import {JSON_VERSION} from './types';

/** Parts at once. Each one runs git processes of its own, so not one per repo. */
const MAX_PARTS = 5;
/** A repo with more checkouts than this has them read in CHECKOUT_SLICES parts. */
const MANY_CHECKOUTS = 40;
const CHECKOUT_SLICES = 3;
/** No part takes this long; past it, the part is stuck. */
const PART_TIMEOUT_MS = 600_000;

export type FetchPlan = 'run' | Extract<FetchOutcome, {kind: 'skipped'}>['why'];

export type LedgerRead =
  | PartAnswer<'ledger'>
  | {kind: 'failed'; reason: string};

export interface GatherInput {
  about: readonly string[];
  beadsAt: readonly {path: string; rev: string}[];
  env: EnvLike;
  fetch: FetchPlan;
  /** The ledger's report options for a repo path; null builds no ledger. */
  ledger: ((path: string) => ReportOptions) | null;
  repos: readonly {input: string; path: string}[];
}

export interface Gathered {
  /** One per repo, in order; null when no ledger was asked for. */
  ledgers: (LedgerRead | null)[];
  state: ProjectState;
}

/**
 * Each test-only fixture variable that is set, and what it replaces. The
 * output's first lines name them (FIXTURE DATA), so a variable left set in a
 * shell never passes invented data as real (home-base-5igc3.113.12 V8).
 */
export function fixtureDataOf(env: EnvLike): string[] {
  const out: string[] = [];
  const sources = env.PROJECT_STATE_SOURCES_FIXTURE;
  if (sources != null && sources !== '') {
    out.push(
      `PROJECT_STATE_SOURCES_FIXTURE=${sources}: the sessions (scan, threads --json, live processes, triage live, transcripts), the holders and the br versions are canned test data`,
    );
  }
  const device = env.PROJECT_STATE_DEVICE_FIXTURE;
  if (device != null && device !== '') {
    out.push(
      `PROJECT_STATE_DEVICE_FIXTURE=${device}: every devicectl and eas answer is canned test data`,
    );
  }
  return out;
}

type RunPart = <K extends PartRequest['kind']>(
  request: Extract<PartRequest, {kind: K}>,
) => Promise<PartAnswer<K> | {kind: 'failed'; reason: string}>;

/** Runs each part in a child process, at most `max` at once, in the order asked. */
function partRunner(env: EnvLike, max: number): RunPart {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (request) => {
    if (running >= max) await new Promise<void>((go) => waiting.push(go));
    running += 1;
    try {
      const result = await runChild(
        [process.execPath, join(import.meta.dir, 'part.ts')],
        {env, input: JSON.stringify(request), timeoutMs: PART_TIMEOUT_MS},
      );
      if (result.status !== 0) {
        return {
          kind: 'failed',
          reason: childFailure(result, `reading the ${request.kind} part`),
        };
      }
      return JSON.parse(result.stdout) as PartAnswer<typeof request.kind>;
    } catch (error) {
      return {
        kind: 'failed',
        reason: `reading the ${request.kind} part failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

/** The WORKTREES section, read in one part or several; any part failing fails it. */
async function readWorktrees(
  runPart: RunPart,
  root: string,
  about: readonly string[],
): Promise<RepoSections['worktrees']> {
  const paths = listCheckouts(root);
  if (paths == null) return worktreesSection(root, null, about);
  const count = paths.length > MANY_CHECKOUTS ? CHECKOUT_SLICES : 1;
  const slices = Array.from({length: count}, (_, n) =>
    paths.filter((_path, i) => i % count === n),
  );
  const reads = await Promise.all(
    slices.map((slice) => runPart({kind: 'checkouts', paths: slice, root})),
  );
  const checkouts: NonNullable<CheckoutsReport['checkouts']> = [];
  const failures: string[] = [];
  let whole = true;
  for (const read of reads) {
    if (read.kind === 'failed') failures.push(read.reason);
    else failures.push(...read.report.failures);
    if (read.kind === 'failed' || read.report.checkouts == null) whole = false;
    else checkouts.push(...read.report.checkouts);
  }
  const place = new Map(paths.map((path, i) => [path, i]));
  checkouts.sort((a, b) => (place.get(a.path) ?? 0) - (place.get(b.path) ?? 0));
  return worktreesSection(
    root,
    {checkouts: whole ? checkouts : null, failures: [...new Set(failures)]},
    about,
  );
}

export async function gather(input: GatherInput): Promise<Gathered> {
  const {about, beadsAt, repos} = input;
  // Every git command below, here and in the parts, takes no optional lock: a
  // `git status` would otherwise rewrite the index of a checkout another
  // session is working in. The caller's own value was read before this (M3b).
  process.env.GIT_OPTIONAL_LOCKS = '0';
  const env: EnvLike = {...input.env, GIT_OPTIONAL_LOCKS: '0'};
  const startedAt = Date.now();
  // Tests only: canned answers for every session and bead source.
  const fixturePath = env.PROJECT_STATE_SOURCES_FIXTURE;
  const sources =
    fixturePath != null && fixturePath !== ''
      ? fixtureSources(
          JSON.parse(readFileSync(fixturePath, 'utf8')) as SourcesFixture,
        )
      : realSources(env);
  const started = startSources(sources);
  const runPart = partRunner(env, MAX_PARTS);

  const opened = repos.map((repo) => ({...repo, open: openRepo(repo.path)}));
  const roots = opened.flatMap((r) =>
    r.open.kind === 'open' ? [r.open.mainRoot] : [],
  );
  const device =
    roots.length === 0
      ? null
      : runPart({kind: 'device', now: startedAt, roots});

  const readRepo = async ({
    open,
    path,
  }: (typeof opened)[number]): Promise<{
    fetch: FetchOutcome | null;
    ledger: LedgerRead | null;
    sections: RepoSections;
  }> => {
    if (open.kind === 'failed') {
      return {
        fetch: null,
        ledger:
          input.ledger == null ? null : {kind: 'ledger' as const, report: null},
        sections: everySection(
          `not a readable git repository: ${open.reason}`,
          `git -C ${path} rev-parse --show-toplevel`,
        ),
      };
    }
    const {top} = open;
    const fetched: FetchOutcome | {kind: 'failed'; reason: string} =
      input.fetch === 'run'
        ? await runPart({kind: 'fetch', root: top}).then((r) =>
            r.kind === 'failed' ? r : r.outcome,
          )
        : {kind: 'skipped', lastFetch: readFetchAge(top), why: input.fetch};
    const fetch: FetchOutcome =
      fetched.kind === 'failed'
        ? {
            command: `git -C ${top} fetch origin`,
            fetchHead: 'not known: the fetch step stopped',
            kind: 'couldNotCheck',
            lastFetch: readFetchAge(top),
            ranAt: null,
            reason: fetched.reason,
            refused: false,
          }
        : fetched;
    const [ledger, read, worktrees] = await Promise.all([
      input.ledger == null
        ? null
        : runPart({kind: 'ledger', options: input.ledger(path)}),
      runPart({about: [...about], fetch, kind: 'sections', root: top}),
      readWorktrees(runPart, top, about),
    ]);
    const sections: RepoSections =
      read.kind === 'failed'
        ? everySection(
            read.reason,
            `bun run justin-sdk repo-status status --ledger-only --repo ${top}`,
          )
        : {...read.sections, worktrees};
    return {fetch, ledger, sections};
  };
  const runs = opened.map((repo) => ({...repo, read: readRepo(repo)}));

  const halves = await collectSessionsAndBeads({
    about,
    beadsAt: new Map(
      beadsAt.flatMap(({path, rev}) => {
        const repo = opened.find((r) => r.path === path);
        return repo?.open.kind === 'open'
          ? [[repo.open.mainRoot, rev] as const]
          : [];
      }),
    ),
    now: new Date(),
    repos: runs.flatMap(({open, read}) =>
      open.kind === 'open'
        ? [{root: open.mainRoot, sections: read.then((r) => r.sections)}]
        : [],
    ),
    sources,
    started,
  });
  const done = await Promise.all(
    runs.map(async (run) => ({...run, ...(await run.read)})),
  );
  const devices = await device;

  let next = 0;
  const states = done.map((run): RepoState => {
    const {fetch, input: name, open, path, sections} = run;
    const root = open.kind === 'open' ? open.mainRoot : null;
    if (root != null) {
      const at = next;
      next += 1;
      const half = halves[at];
      if (half != null) {
        sections.sessions = half.sessions;
        sections.beads = half.beads;
      }
      sections.device =
        devices?.kind === 'device' && devices.sections[at] != null
          ? devices.sections[at]
          : {
              command: null,
              kind: 'couldNotCheck',
              reason:
                devices?.kind === 'failed' ? devices.reason : 'it was not read',
            };
    }
    return {
      fetch,
      input: name,
      path,
      readFirst: buildReadFirst({
        about,
        brDb: root == null ? undefined : brDbFlag(root),
        fetch,
        root: root ?? undefined,
        sections,
      }),
      readFirstCoverage: readFirstCoverage({about, fetch, sections}),
      root,
      sections,
      tookMs: Date.now() - startedAt,
    };
  });
  return {
    ledgers: done.map((d) => d.ledger),
    state: {
      about: [...about],
      beadsAt: [...beadsAt],
      fetch: input.fetch === 'run',
      fixtureData: fixtureDataOf(env),
      generatedAt: new Date().toISOString(),
      repos: states,
      version: JSON_VERSION,
    },
  };
}
