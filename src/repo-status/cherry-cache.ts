/**
 * `git cherry -v <baseline> <tip>`, remembered between runs
 * (home-base-5igc3.113.2).
 *
 * WHY. On home-base one `git cherry` against an old branch took 35 s, and a
 * `status` run spent 107 of its 127 s in three of them (measured 2026-12-21).
 * The cost is git's own: a branch commit that changes only
 * `.beads/issues.jsonl` (22 MB) has the same file list as about 2,500 commits on
 * main, so git computes the full patch-id of every one of them, one 22 MB diff
 * each, and it does that again in every process. Nothing about the answer
 * changes between two runs except what main gained in between.
 *
 * WHAT IS KEPT, AND WHY IT STAYS EXACT. Per tip commit: the baseline commit it
 * was measured against and git's own output lines. A commit is immutable, so
 * when the baseline is the same commit the answer is the same answer. When the
 * new baseline DESCENDS from the old one, the answer is derived without
 * recomputing it, from two facts that hold for any history:
 *
 *   1. The commits `git cherry` lists are the non-merge commits of
 *      `<baseline>..<tip>`. A newer baseline can only take commits out of that
 *      list (a branch merged into main), never add one, so the list is read
 *      fresh with `git rev-list --no-merges --reverse`, git cherry's own walk,
 *      and every listed commit must already be in the kept answer.
 *   2. A `-` means some commit in `<tip>..<baseline>` has the same patch-id.
 *      A newer baseline only adds commits to that side, so a `-` stays a `-`,
 *      and a `+` becomes a `-` exactly when one of the ADDED commits matches
 *      it. git answers that for the added commits only:
 *      `git rev-list --cherry-mark --right-only --no-merges <new>...<tip>
 *      ^<old>`, whose patch-id equivalence is the same code as git cherry's.
 *
 * Anything else, a baseline that moved sideways (a rewritten main), a listed
 * commit missing from the kept answer, any git call or line that does not
 * read, runs the real `git cherry` exactly as before. So the cache can only
 * save time; it never supplies an answer git did not give.
 *
 * Only answers that took a while (`minCostMs`, default 1 s) are written, so
 * the cache holds the handful of slow branches and not every test repo's.
 *
 * Off switch: `JUSTIN_SDK_CHERRY_CACHE=off` runs every `git cherry` fresh.
 */

import {execFileSync} from 'child_process';
import {createHash} from 'crypto';
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'fs';
import {homedir} from 'os';
import {dirname, join} from 'path';

import {gitEnv, gitTimeLimitMs} from '../git-env';

const CACHE_VERSION = 1;

/** Entries unused for this long are dropped when the file is next written. */
const MAX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** One `git cherry -v` line: its mark, and the text after "<mark> ". */
const CHERRY_LINE = /^([+-]) ([0-9a-f]{40}(?:[0-9a-f]{24})?)(?: |$)/;

interface CherryLine {
  mark: '+' | '-';
  /** Everything after "<mark> ": the sha, a space, the subject, as git printed it. */
  rest: string;
  sha: string;
}

interface CacheEntry {
  baseline: string;
  lines: CherryLine[];
  usedAt: string;
}

interface CacheFile {
  entries: Record<string, CacheEntry>;
  gitVersion: string;
  version: number;
}

export interface CherryCacheOptions {
  /** Where cache files live; defaults to `$XDG_CACHE_HOME/justin-sdk/repo-status/cherry`. */
  dir?: string;
  env?: Record<string, string | undefined>;
  /** Only a fresh answer that took at least this long is written. */
  minCostMs?: number;
}

/** How the last call was answered, for tests and timing. */
export type CherrySource = 'cache' | 'derived' | 'git';

/**
 * `git cherry -v <upstream> <head>`: "- sha subject" when an equivalent patch is
 * already upstream, "+ sha subject" when it is not.
 *
 * ONE invocation shape, shared by the content proof and by
 * `countUnmergedByPatchId` in content.ts, which answer questions at different
 * scales (a per-commit verdict for a row that is SHOWN, a single count for a
 * branch that is HIDDEN) and must not drift into measuring subtly different
 * things (home-base-qyu1.33.9, D4). It lives here so content.ts can import it
 * without a cycle.
 */
export function cherryArgv(baselineRev: string, branchRev: string): string[] {
  return ['cherry', '-v', baselineRev, branchRev];
}

/**
 * Run git with exactly the options content.ts always used (no maxBuffer of its
 * own), so a fresh answer, or its failure, is what it was before this module.
 */
function git(argv: string[], cwd: string): string | null {
  try {
    return execFileSync('git', argv, {
      cwd,
      encoding: 'utf-8',
      env: gitEnv(),
      stdio: 'pipe',
      timeout: gitTimeLimitMs(),
    });
  } catch {
    return null;
  }
}

/** Whether `ancestor` is an ancestor of (or equal to) `descendant`. */
function isAncestor(
  ancestor: string,
  descendant: string,
  cwd: string,
): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd,
      env: gitEnv(),
      stdio: 'pipe',
      timeout: gitTimeLimitMs(),
    });
    return true;
  } catch {
    return false;
  }
}

export function cherryCacheDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const xdg = env.XDG_CACHE_HOME;
  const root = xdg != null && xdg !== '' ? xdg : join(homedir(), '.cache');
  return join(root, 'justin-sdk', 'repo-status', 'cherry');
}

/** Parse git cherry's output; null when any line is not one this can keep. */
export function parseCherryOutput(out: string): CherryLine[] | null {
  const lines: CherryLine[] = [];
  for (const line of out.split('\n')) {
    if (line.length === 0) continue;
    const match = CHERRY_LINE.exec(line);
    if (match == null) return null;
    const [, mark, sha] = match;
    if ((mark !== '+' && mark !== '-') || sha == null) return null;
    lines.push({mark, rest: line.slice(2), sha});
  }
  return lines;
}

export function renderCherryLines(lines: CherryLine[]): string {
  return lines.map((l) => `${l.mark} ${l.rest}\n`).join('');
}

function isCacheEntry(value: unknown): value is CacheEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.baseline === 'string' &&
    typeof entry.usedAt === 'string' &&
    Array.isArray(entry.lines) &&
    entry.lines.every((l: unknown) => {
      if (typeof l !== 'object' || l === null) return false;
      const line = l as Record<string, unknown>;
      return (
        (line.mark === '+' || line.mark === '-') &&
        typeof line.sha === 'string' &&
        typeof line.rest === 'string' &&
        line.rest.startsWith(line.sha)
      );
    })
  );
}

/** A file this version wrote for this git, or null; never throws. */
function readCacheFile(path: string, expectedGit: string): CacheFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const file = parsed as Record<string, unknown>;
  if (file.version !== CACHE_VERSION || file.gitVersion !== expectedGit) {
    return null;
  }
  if (typeof file.entries !== 'object' || file.entries === null) return null;
  const entries: Record<string, CacheEntry> = {};
  for (const [tip, entry] of Object.entries(file.entries)) {
    if (FULL_SHA.test(tip) && isCacheEntry(entry)) entries[tip] = entry;
  }
  return {entries, gitVersion: expectedGit, version: CACHE_VERSION};
}

function writeCacheFile(path: string, file: CacheFile, now: Date): void {
  const cutoff = now.getTime() - MAX_IDLE_MS;
  const entries: Record<string, CacheEntry> = {};
  for (const [tip, entry] of Object.entries(file.entries)) {
    if (Date.parse(entry.usedAt) >= cutoff) entries[tip] = entry;
  }
  try {
    mkdirSync(dirname(path), {recursive: true});
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({...file, entries}));
    renameSync(tmp, path);
  } catch {
    // A cache that cannot be written costs the next run time, nothing else.
  }
}

interface RepoCache {
  file: CacheFile;
  path: string;
}

/** Loaded once per cache file per process; keyed by file path. */
const loaded = new Map<string, RepoCache>();

let gitVersionMemo: string | null | undefined;

function gitVersion(): string | null {
  if (gitVersionMemo === undefined) {
    gitVersionMemo = git(['--version'], process.cwd())?.trim() ?? null;
  }
  return gitVersionMemo;
}

const commonDirMemo = new Map<string, string | null>();

function repoCache(cwd: string, opts: CherryCacheOptions): RepoCache | null {
  const version = gitVersion();
  if (version == null) return null;
  let commonDir = commonDirMemo.get(cwd);
  if (commonDir === undefined) {
    commonDir =
      git(
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        cwd,
      )?.trim() ?? null;
    commonDirMemo.set(cwd, commonDir);
  }
  if (commonDir == null || commonDir === '') return null;
  const key = createHash('sha256').update(commonDir).digest('hex').slice(0, 16);
  const path = join(opts.dir ?? cherryCacheDir(opts.env), `${key}.json`);
  let cache = loaded.get(path);
  if (cache == null) {
    cache = {
      file: readCacheFile(path, version) ?? {
        entries: {},
        gitVersion: version,
        version: CACHE_VERSION,
      },
      path,
    };
    loaded.set(path, cache);
  }
  return cache;
}

/** Forget what this process loaded, so a test reads the files again. */
export function resetCherryCacheMemo(): void {
  loaded.clear();
  commonDirMemo.clear();
  gitVersionMemo = undefined;
}

/**
 * The kept answer carried forward to `baseline`, or null when it cannot be
 * derived exactly (see the module header). Every git call here is cheap: a
 * walk of the branch's own commits and a patch-id check against the commits
 * main gained since the kept answer.
 */
function deriveFromEntry(
  entry: CacheEntry,
  baseline: string,
  tip: string,
  cwd: string,
): CherryLine[] | null {
  if (!isAncestor(entry.baseline, baseline, cwd)) return null;
  const walk = git(
    ['rev-list', '--no-merges', '--reverse', `${baseline}..${tip}`],
    cwd,
  );
  if (walk == null) return null;
  const listed = walk.split('\n').filter((l) => l.length > 0);
  const kept = new Map(entry.lines.map((l) => [l.sha, l]));
  const carried: CherryLine[] = [];
  for (const sha of listed) {
    const line = kept.get(sha);
    if (line == null) return null;
    carried.push(line);
  }
  // Same baseline: nothing was added to compare with.
  if (entry.baseline === baseline || !carried.some((l) => l.mark === '+')) {
    return carried;
  }

  const marks = git(
    [
      'rev-list',
      '--cherry-mark',
      '--right-only',
      '--no-merges',
      `${baseline}...${tip}`,
      `^${entry.baseline}`,
    ],
    cwd,
  );
  if (marks == null) return null;
  const matched = new Set<string>();
  const seen = new Set<string>();
  for (const line of marks.split('\n')) {
    if (line.length === 0) continue;
    const mark = line.charAt(0);
    const sha = line.slice(1);
    if ((mark !== '+' && mark !== '=') || !FULL_SHA.test(sha)) return null;
    seen.add(sha);
    if (mark === '=') matched.add(sha);
  }
  // The two walks must list the same commits, or this is not the answer to
  // the question git cherry would have answered.
  if (seen.size !== listed.length || !listed.every((s) => seen.has(s))) {
    return null;
  }
  return carried.map((l) =>
    l.mark === '+' && matched.has(l.sha) ? {...l, mark: '-'} : l,
  );
}

/**
 * What `git cherry -v <baselineRev> <tipRev>` prints, or null when git could
 * not answer: the contract of running it directly, which is what happens
 * whenever either rev is not a full sha, the cache is off, or nothing kept
 * can be carried forward exactly.
 */
export function cherryOutput(
  baselineRev: string,
  tipRev: string,
  cwd: string,
  opts: CherryCacheOptions = {},
): {output: string | null; source: CherrySource} {
  const fresh = (): string | null => git(cherryArgv(baselineRev, tipRev), cwd);
  const env = opts.env ?? process.env;
  if (
    env.JUSTIN_SDK_CHERRY_CACHE === 'off' ||
    !FULL_SHA.test(baselineRev) ||
    !FULL_SHA.test(tipRev)
  ) {
    return {output: fresh(), source: 'git'};
  }
  const cache = repoCache(cwd, opts);
  if (cache == null) return {output: fresh(), source: 'git'};

  const now = new Date();
  const entry = cache.file.entries[tipRev];
  if (entry != null) {
    // Even for the same baseline the kept answer goes through the walks: they
    // read the current object store, so a repo that lost an object since the
    // answer was kept fails them and falls through to git cherry, which fails
    // too, rather than reading as measured (rule 7). They cost ~10 ms each.
    const derived = deriveFromEntry(entry, baselineRev, tipRev, cwd);
    if (derived != null && entry.baseline === baselineRev) {
      // Recorded at most once a day, so an entry in use is not pruned and a
      // run of hits does not rewrite the file each time.
      if (now.getTime() - Date.parse(entry.usedAt) > 24 * 60 * 60 * 1000) {
        entry.usedAt = now.toISOString();
        writeCacheFile(cache.path, cache.file, now);
      }
      return {output: renderCherryLines(derived), source: 'cache'};
    }
    if (derived != null) {
      cache.file.entries[tipRev] = {
        baseline: baselineRev,
        lines: derived,
        usedAt: now.toISOString(),
      };
      writeCacheFile(cache.path, cache.file, now);
      return {output: renderCherryLines(derived), source: 'derived'};
    }
  }

  const started = Date.now();
  const output = fresh();
  const cost = Date.now() - started;
  if (output == null) return {output, source: 'git'};
  const lines = parseCherryOutput(output);
  // Kept only when it re-renders to exactly what git printed, and only when it
  // was slow enough to be worth keeping (or replaces a kept answer).
  if (
    lines != null &&
    renderCherryLines(lines) === output &&
    (cost >= (opts.minCostMs ?? 1000) || entry != null)
  ) {
    cache.file.entries[tipRev] = {
      baseline: baselineRev,
      lines,
      usedAt: now.toISOString(),
    };
    writeCacheFile(cache.path, cache.file, now);
  }
  return {output, source: 'git'};
}
