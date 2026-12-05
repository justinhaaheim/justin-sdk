/**
 * The exit-code contract of `beads-rebuild-dryrun` is the whole product.
 *
 * 0 = compared, nothing would be lost. 1 = compared, content would be DESTROYED. 2 = the check could not run. The dangerous confusion is between 1 and 2: a failed measurement wearing a finding's clothes, or worse, wearing an all-clear's. The tool's own control set caught exactly that once — an unspawnable `br` threw and the process exited 1 — so both "could not measure" shapes are pinned here.
 *
 * Fixtures are REAL beads workspaces built by a REAL `br`, because the behavior under test IS br's: what `br sync --import-only` reconstructs from a JSONL, and what it therefore silently drops. A mocked `br` would only test this file's idea of br.
 *
 * `br` is resolved once at MODULE LOAD so `test.skipIf` can use it: a machine without br must report these as SKIPPED, never as green (critical rule 6 — silence must be a claim).
 *
 * The two blocks that compare `beads-dryrun-*` folders before and after a dry run ("catch-all" and "leaves nothing behind") run with TMPDIR set to a folder only this file writes to (`usePrivateTmpdir`, home-base-spann D1). In the shared temp folder that comparison failed whenever another process removed its own folder between the two listings: it failed sdk:publish's suite at frozen b6d507a88ac1, which refused the release, and again in an sdk:publish --dry-run at 694b2162. Negative controls, run 2026-12-05 on bun 1.4.5 with br 0.7.6, each a scratch edit that was then removed, with TMPDIR for the run set to a folder of the controller's own so no other session's runs could see them:
 *
 *   (c) Without the fix: a `beads-dryrun-*` folder made in the run's original temp folder before the first listing and removed from `onStagedForTest`, mid dry run, failed both tests on `expect(strayTempDirs()).toEqual(strayBefore)`, before ["beads-dryrun-7r5ep4"] and after []: the shape sdk:publish hit.
 *
 *   (a) With the fix, the same edit: both tests pass (20 pass, 1 skip, 0 fail).
 *
 *   (b) With the fix, `runBeadsRebuildDryRun` edited to skip its `rmSync` of the scratch folder: both tests fail on that same line, before [] and after ["beads-dryrun-meZEf1"], and the leaked folder sat inside the private folder, so the dry run follows the TMPDIR the test sets (D2).
 *
 *   (d) With the fix, the last block's afterAll edited to leave TMPDIR set: every test of tests/doctor-ts-pin.test.ts, run after this file in the same process, failed with ENOENT on mkdtemp inside the removed private folder. Restored, the same pair passes, so the restore is what keeps later files working.
 */

import {Database} from 'bun:sqlite';
import {afterAll, afterEach, beforeAll, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {homedir, tmpdir} from 'os';
import {dirname, join, resolve} from 'path';

import {
  BEADS_REBUILD_DRYRUN_EXIT,
  runBeadsRebuildDryRun,
} from '../src/beads-rebuild-dryrun';
import {createSandbox, type Sandbox} from './sandbox';

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

/**
 * The ONE `br` these tests use: the concrete binary this repo's mise.toml pins, asked for by path.
 *
 * Never the bare name. `br` on PATH is a mise SHIM that resolves its version from the CURRENT DIRECTORY's config, and both halves of every test here run outside this repo — the fixture is built in a temp sandbox, and the dry run deliberately rebuilds in another one. So a bare `br` silently resolved to whatever the machine's fallback br was (measured 2026-09-18: `br 0.5.12` from ~/.local/bin, against the pinned `br 0.1.37`), which made the fixture writer and the rebuilder two different schema generations and turned the cross-version test below into a DOWNGRADE. That reported a true finding (`issues.prerequisites` exists in 0.5.12 and not in 0.4.1) against a test that asserts safety — a red suite caused entirely by which br the shim felt like handing over.
 *
 * `mise which br` only, so there is no path by which this drifts again: a machine that cannot resolve it reports these tests as SKIPPED with a reason, never as green (critical rule 6 — silence must be a claim).
 */
function resolveBrBinary(): string | null {
  const viaMise = Bun.spawnSync(['mise', 'which', 'br'], {
    cwd: resolve(import.meta.dirname, '..'),
    stderr: 'pipe',
    stdout: 'pipe',
  });
  if (viaMise.exitCode !== 0) return null;
  const path = (viaMise.stdout?.toString() ?? '').trim();
  return path !== '' && existsSync(path) ? path : null;
}

function brVersion(bin: string): string | null {
  const proc = Bun.spawnSync([bin, '--version'], {
    cwd: tmpdir(),
    stderr: 'pipe',
    stdout: 'pipe',
  });
  if (proc.exitCode !== 0) return null;
  const text = (proc.stdout?.toString() ?? '').trim();
  return text === '' ? null : text;
}

/** The X.Y.Z triple out of a `br --version` line, or null when it does not look like one. */
function brSemver(bin: string): [number, number, number] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(brVersion(bin) ?? '');
  return match != null
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : null;
}

function isNewer(
  a: [number, number, number],
  b: [number, number, number],
): boolean {
  // Literal indices: a tuple read with a plain `number` is `number |
  // undefined`, while `0 | 1 | 2` reads the three slots the type guarantees.
  for (const i of [0, 1, 2] as const) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

/**
 * A SECOND br, NEWER than the pinned one — the direction the fleet migration actually runs: a workspace written by the old line, rebuilt by the new one. Found by asking each installed mise build for its own `--version`, never by trusting a directory name. Absent on a machine that has only one br, in which case the cross-version test skips rather than pretending to have run.
 *
 * NEWER, not "the 0.4 line", is the load-bearing part. A rebuild by an OLDER br is not the migration and is not safe: measured 2026-09-18, a 0.5.12 workspace rebuilt by 0.4.1 really does lose `issues.prerequisites`, and the dry run correctly says so. Pinning this to a version number instead of a direction is what silently inverted once already.
 */
function resolveNewerBr(pinned: string): string | null {
  const pinnedVersion = brSemver(pinned);
  if (pinnedVersion == null) return null;
  const root = join(
    homedir(),
    '.local/share/mise/installs/github-dicklesworthstone-beads-rust',
  );
  if (!existsSync(root)) return null;
  for (const name of readdirSync(root).sort().reverse()) {
    const candidate = join(root, name, 'br');
    if (!existsSync(candidate)) continue;
    const version = brSemver(candidate);
    if (version != null && isNewer(version, pinnedVersion)) return candidate;
  }
  return null;
}

const BR = resolveBrBinary();
const hasBr = BR != null;

function requireBr(): string {
  if (BR == null) throw new Error('no br binary resolved');
  return BR;
}

const BR_NEWER = BR == null ? null : resolveNewerBr(BR);
const hasCrossVersionBr = hasBr && BR_NEWER != null;

function requireNewerBr(): string {
  if (BR_NEWER == null) throw new Error('no newer br binary resolved');
  return BR_NEWER;
}

// A skip must SAY it skipped and why. Silence here would read exactly like a green run.
if (!hasBr) {
  console.warn(
    '[beads-rebuild-dryrun] SKIPPING every test: `mise which br` resolved no binary in pkg/justin-sdk. Install the pinned br (`mise install`) to run them.',
  );
} else if (!hasCrossVersionBr) {
  console.warn(
    `[beads-rebuild-dryrun] SKIPPING the cross-version test: no installed br is newer than the pinned ${brVersion(requireBr()) ?? '?'}. A rebuild by an OLDER br is a downgrade, not the migration, and would fail for a real reason. It did NOT run: this run proves nothing about rebuilding an older br's workspace with a newer br.`,
  );
}

const sandboxes: Sandbox[] = [];
function track(sb: Sandbox): Sandbox {
  sandboxes.push(sb);
  return sb;
}

afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function runBr(cwd: string, args: string[]): string {
  const proc = Bun.spawnSync([requireBr(), ...args], {
    cwd,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `fixture setup failed: br ${args.join(' ')} exited ${proc.exitCode}\n${proc.stdout?.toString() ?? ''}${proc.stderr?.toString() ?? ''}`,
    );
  }
  return (proc.stdout?.toString() ?? '').trim();
}

/**
 * The ids `br` minted for the fixture. They are random per workspace, so every test that names an issue reads them from here rather than hard-coding a prefix that would silently match nothing.
 */
interface FixtureIds {
  /** Two comments, two labels, depends on BETA, and is depended on BY gamma — the one issue that exercises every compared table at once, in both dependency directions. */
  alpha: string;
  /** One comment, one label. */
  beta: string;
  /** Deliberately bare: no comments, dependencies or labels, so dropping it from the JSONL loses exactly ONE thing and the count in the report stays readable. */
  delta: string;
  /** Depends on ALPHA. No content of its own. */
  gamma: string;
}

let ids: FixtureIds | null = null;

function requireIds(): FixtureIds {
  if (ids == null) throw new Error('no fixture ids');
  return ids;
}

/**
 * One real workspace WITH CONTENT, built once and copied per test.
 *
 * The original fixture here was two issues carrying no comments, dependencies or labels. Those three tables were compared by code that never ran against anything, so the suite proved the tool detects a lost ISSUE and proved nothing whatsoever about a lost COMMENT, DEPENDENCY or LABEL — which is the content most likely to live in a database and not in the JSONL, i.e. the entire reason this gate exists (home-base-97lo). Content here also makes the clean-workspace cases mean something: they now show that comment/dependency/label comparison does not FALSE-positive either.
 */
let template: Sandbox | null = null;

beforeAll(() => {
  if (!hasBr) return;
  const sb = createSandbox();
  runBr(sb.path, ['init', '--prefix', 'fx']);
  // `br q` is quick-capture: it creates the issue and prints ONLY its id.
  const alpha = runBr(sb.path, ['q', 'Alpha fixture issue']);
  const beta = runBr(sb.path, ['q', 'Beta fixture issue']);
  const gamma = runBr(sb.path, ['q', 'Gamma fixture issue']);
  const delta = runBr(sb.path, ['q', 'Delta fixture issue']);

  runBr(sb.path, ['comments', 'add', alpha, 'alpha first comment']);
  runBr(sb.path, ['comments', 'add', alpha, 'alpha second comment']);
  runBr(sb.path, ['comments', 'add', beta, 'beta only comment']);
  // Both directions through alpha: alpha depends on beta, gamma depends on alpha.
  runBr(sb.path, ['dep', 'add', alpha, beta]);
  runBr(sb.path, ['dep', 'add', gamma, alpha]);
  runBr(sb.path, ['label', 'add', alpha, 'alpha-label']);
  runBr(sb.path, ['label', 'add', alpha, 'shared-label']);
  runBr(sb.path, ['label', 'add', beta, 'beta-label']);
  runBr(sb.path, ['sync', '--flush-only']);

  // Assert the fixture is the shape the tests assume, in the DATABASE and in the JSONL. A workspace that quietly failed to attach its content would make every "would be LOST" assertion below vacuous, and a workspace that failed to flush would make "nothing would be lost" mean nothing.
  const lines = readFileSync(join(sb.path, '.beads', 'issues.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '');
  if (lines.length !== 4) {
    throw new Error(
      `fixture setup failed: expected 4 issues in issues.jsonl, found ${lines.length}`,
    );
  }
  const db = new Database(join(sb.path, '.beads', 'beads.db'), {
    readonly: true,
  });
  const counts: Record<string, number> = {};
  for (const table of ['issues', 'comments', 'dependencies', 'labels']) {
    counts[table] =
      db.query<{n: number}, []>(`select count(*) as n from ${table}`).get()
        ?.n ?? -1;
  }
  db.close();
  const expected = {comments: 3, dependencies: 2, issues: 4, labels: 3};
  for (const [table, want] of Object.entries(expected)) {
    if (counts[table] !== want) {
      throw new Error(
        `fixture setup failed: expected ${want} rows in ${table}, found ${counts[table]}`,
      );
    }
  }

  ids = {alpha, beta, delta, gamma};
  template = sb;
});

/** A fresh copy of the template workspace. Returns the path to its `.beads`. */
function workspace(): string {
  if (template == null) throw new Error('no template workspace');
  const sb = track(createSandbox());
  cpSync(join(template.path, '.beads'), join(sb.path, '.beads'), {
    recursive: true,
  });
  return join(sb.path, '.beads');
}

/**
 * Every JSONL record, in file order. The exporter writes one issue per line with its labels, dependencies and comments nested inside — so removing a nested entry here, and leaving the issue itself in place, is exactly the drift shape where an issue survives the rebuild and a piece of its content does not.
 */
interface JsonlIssue {
  [key: string]: unknown;
  comments?: {text: string}[];
  dependencies?: {depends_on_id: string}[];
  id: string;
  labels?: string[];
}

function readJsonl(beadsDir: string): JsonlIssue[] {
  return readFileSync(join(beadsDir, 'issues.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as JsonlIssue);
}

function writeJsonl(beadsDir: string, records: JsonlIssue[]): void {
  writeFileSync(
    join(beadsDir, 'issues.jsonl'),
    `${records.map((r) => JSON.stringify(r)).join('\n')}\n`,
  );
}

/**
 * Edit ONE issue's JSONL record in place. Throws when the id is not there, so a fixture that silently changed shape fails loudly here instead of producing a test that asserts nothing.
 */
function editJsonlIssue(
  beadsDir: string,
  id: string,
  edit: (record: JsonlIssue) => void,
): void {
  const records = readJsonl(beadsDir);
  const target = records.find((r) => r.id === id);
  if (target == null) {
    throw new Error(`no issue ${id} in the fixture JSONL`);
  }
  edit(target);
  writeJsonl(beadsDir, records);
}

/** Remove an issue from the JSONL entirely, leaving it in the database only — content the rebuild DESTROYS. */
function dropJsonlIssue(beadsDir: string, id: string): void {
  const records = readJsonl(beadsDir);
  const kept = records.filter((r) => r.id !== id);
  if (kept.length === records.length) {
    throw new Error(`no issue ${id} in the fixture JSONL`);
  }
  writeJsonl(beadsDir, kept);
}

function captureOutput(fn: () => number): {exitCode: number; output: string} {
  const lines: string[] = [];
  const collect =
    () =>
    (...args: unknown[]): void => {
      lines.push(args.map(String).join(' '));
    };
  const originalLog = console.log;
  const originalError = console.error;
  console.log = collect();
  console.error = collect();
  try {
    const exitCode = fn();
    return {exitCode, output: lines.join('\n')};
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

/**
 * Temp working copies the tool has left behind, by name.
 *
 * Every caller runs inside `usePrivateTmpdir`, so `tmpdir()` here is a folder only this file writes to (home-base-spann D1), and a `beads-dryrun-*` folder another process makes or removes in the shared temp folder cannot change the listing.
 */
function strayTempDirs(): string[] {
  return readdirSync(tmpdir())
    .filter((name) => name.startsWith('beads-dryrun-'))
    .sort();
}

/**
 * Run the enclosing describe block with TMPDIR set to a fresh folder that only this file writes to (home-base-spann D1).
 *
 * `strayTempDirs` compares the `beads-dryrun-*` folders in `tmpdir()` before and after a dry run. In the shared temp folder that comparison also sees every other process running a dry run at the same moment (another test run, sdk:publish's suite), and it failed when one of them removed its own folder between the two listings: before ["beads-dryrun-tPZ3Ue"], after []. Bun's `os.tmpdir()` reads TMPDIR at each call (measured on bun 1.4.5), and the dry run makes its scratch folder with `mkdtempSync(join(tmpdir(), …))` at call time, so with TMPDIR pointed here the dry run and the listing use the same private folder, and a scratch folder the dry run fails to remove still shows up in it (D2).
 *
 * TMPDIR is restored exactly in afterAll, deleted when it was unset and set back otherwise, because a serial run shares one process across files: a later file would otherwise make its temp folders in a folder that no longer exists.
 */
function usePrivateTmpdir(): void {
  let undo: (() => void) | null = null;

  beforeAll(() => {
    const original = process.env.TMPDIR;
    // Never a `beads-dryrun-` prefix: an older copy of this file running at the same moment lists the shared folder, and would see this one.
    const dir = mkdtempSync(join(tmpdir(), 'justin-sdk-dryrun-private-tmp-'));
    undo = () => {
      if (original === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = original;
      rmSync(dir, {force: true, recursive: true});
    };
    process.env.TMPDIR = dir;

    // The fix rests on bun reading TMPDIR at each call. A bun that snapshots it would leave every listing below reading a folder the dry run never writes to, and passing whatever the dry run leaves behind, so it is checked here rather than assumed.
    const seen = tmpdir();
    if (seen !== dir) {
      undo();
      undo = null;
      throw new Error(
        `os.tmpdir() did not follow TMPDIR: set ${dir}, read ${seen}. The temp-folder comparisons below would be vacuous.`,
      );
    }
  });

  afterAll(() => {
    undo?.();
    undo = null;
  });
}

/** Every file under a directory, mapped to a hash of its bytes. Recursive because `br init` leaves a `.br_history/` subtree in `.beads/`, and "the live workspace is only ever read" is a claim about all of it. */
function fileHashes(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir, {withFileTypes: true}).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      Object.assign(out, fileHashes(join(dir, entry.name), rel));
    } else {
      out[rel] = Bun.hash(readFileSync(join(dir, entry.name))).toString();
    }
  }
  return out;
}

describe('beads-rebuild-dryrun exit-code contract', () => {
  test.skipIf(!hasBr)(
    'a workspace whose JSONL covers the database is safe (0)',
    () => {
      const beadsDir = workspace();
      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('issues        : 4 now -> 4 after the rebuild');
      // The fixture carries comments, dependencies and labels, so this is also the no-FALSE-positive case for all three: a gate that cried loss on clean content would be as useless as one that missed it.
      expect(output).not.toContain('would be LOST');
      expect(output).toContain('dependency or label would be lost');
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
    },
  );

  /**
   * The migration this gate exists for: the workspace was written by the pinned br line and is rebuilt by a NEWER one. Only here does `content_hash` get recomputed differently, which is why it sits in NOT_COMPARED — with it compared, this clean workspace reports one FATAL per issue and the gate blocks a migration that loses nothing.
   */
  test.skipIf(!hasCrossVersionBr)(
    'a rebuild by a NEWER br version is safe, and the recomputed content_hash is not mistaken for loss',
    () => {
      const beadsDir = workspace();
      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireNewerBr()}),
      );

      // Proof the other br really did the rebuild rather than declining it.
      expect(output).toContain('Imported from JSONL');
      expect(output).toContain('issues        : 4 now -> 4 after the rebuild');
      expect(output).not.toContain('content_hash');
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
    },
  );

  test.skipIf(!hasBr)(
    'a row that exists only in the database would be LOST (1)',
    () => {
      const beadsDir = workspace();
      dropJsonlIssue(beadsDir, requireIds().delta);

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('WOULD BE LOST (1)');
      expect(output).toContain('would NOT survive the rebuild');
      expect(output).toContain('NOT SAFE to delete beads.db');
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
    },
  );

  test.skipIf(!hasBr)(
    'a br that cannot be spawned is COULD NOT RUN (2), never a finding',
    () => {
      const beadsDir = workspace();
      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({
          beadsDir,
          brBin: join(beadsDir, 'no-such-br-binary'),
        }),
      );

      expect(output).toContain('CHECK COULD NOT RUN');
      expect(output).toContain('This is NOT an all-clear');
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.cannotCheck);
      expect(exitCode).not.toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
      expect(exitCode).not.toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
    },
  );

  test.skipIf(!hasBr)(
    'a br that exits 0 without writing a database is COULD NOT RUN (2)',
    () => {
      const beadsDir = workspace();
      const fakeBr = join(beadsDir, '..', 'fake-br.sh');
      writeFileSync(fakeBr, '#!/bin/sh\necho "pretending to import"\nexit 0\n');
      chmodSync(fakeBr, 0o755);

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: fakeBr}),
      );

      expect(output).toContain('reported success but produced no database');
      expect(output).toContain('This is NOT an all-clear');
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.cannotCheck);
      expect(exitCode).not.toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
    },
  );

  test('a workspace that is not there is COULD NOT RUN (2)', () => {
    const sb = track(createSandbox());
    const {exitCode, output} = captureOutput(() =>
      runBeadsRebuildDryRun({beadsDir: join(sb.path, '.beads')}),
    );

    expect(output).toContain('CHECK COULD NOT RUN — no database at');
    expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.cannotCheck);
  });
});

/**
 * The three drift shapes this gate was actually built for.
 *
 * A whole issue vanishing from the JSONL is the easy case, and the exit-code contract above already pins it. The dangerous case is the quiet one: the issue is in the JSONL, so the counts match and every count-based check (`br doctor`, `sync --status`) reports a clean workspace — but a comment, a dependency or a label lives only in the database and the rebuild would erase it. Each test below removes exactly ONE nested entry from the JSONL and leaves everything else intact, then insists the tool names the thing that would go.
 *
 * Each also asserts the ISSUE was NOT reported lost. That is the discriminator: without it a test could pass on the already-covered "issue missing" branch and prove nothing about the branch it is named for.
 */
describe('beads-rebuild-dryrun detects content lost from inside an issue', () => {
  test.skipIf(!hasBr)('a COMMENT that exists only in the database (1)', () => {
    const beadsDir = workspace();
    const {alpha} = requireIds();
    editJsonlIssue(beadsDir, alpha, (record) => {
      const before = record.comments?.length ?? 0;
      record.comments = (record.comments ?? []).filter(
        (c) => c.text !== 'alpha second comment',
      );
      if (record.comments.length !== before - 1) {
        throw new Error('fixture drift: alpha had no "alpha second comment"');
      }
    });

    const {exitCode, output} = captureOutput(() =>
      runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
    );

    // The SPECIFIC missing comment, by its text — asserted before the exit code so a broken comment comparison fails here, on the thing it failed to see, rather than on a bare number.
    expect(output).toContain(`issue ${alpha}: a comments entry would be LOST`);
    expect(output).toContain('alpha second comment');
    expect(output).not.toContain('would NOT survive the rebuild');
    expect(output).toContain('WOULD BE LOST (1)');
    expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
  });

  test.skipIf(!hasBr)(
    'a DEPENDENCY that exists only in the database (1)',
    () => {
      const beadsDir = workspace();
      const {alpha, gamma} = requireIds();
      // Gamma depends on alpha. Removing it from gamma's record leaves both issues present and only the edge missing.
      editJsonlIssue(beadsDir, gamma, (record) => {
        const before = record.dependencies?.length ?? 0;
        record.dependencies = (record.dependencies ?? []).filter(
          (d) => d.depends_on_id !== alpha,
        );
        if (record.dependencies.length !== before - 1) {
          throw new Error(`fixture drift: ${gamma} did not depend on ${alpha}`);
        }
      });

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain(`issue ${gamma}: a deps entry would be LOST`);
      // Naming the other END of the edge: a report that says "a dependency" without saying which is not actionable.
      expect(output).toContain(alpha);
      expect(output).not.toContain('would NOT survive the rebuild');
      expect(output).toContain('WOULD BE LOST (1)');
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
    },
  );

  test.skipIf(!hasBr)('a LABEL that exists only in the database (1)', () => {
    const beadsDir = workspace();
    const {alpha} = requireIds();
    editJsonlIssue(beadsDir, alpha, (record) => {
      const before = record.labels?.length ?? 0;
      record.labels = (record.labels ?? []).filter((l) => l !== 'shared-label');
      if (record.labels.length !== before - 1) {
        throw new Error('fixture drift: alpha did not carry "shared-label"');
      }
    });

    const {exitCode, output} = captureOutput(() =>
      runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
    );

    expect(output).toContain(`issue ${alpha}: a labels entry would be LOST`);
    expect(output).toContain('shared-label');
    expect(output).not.toContain('would NOT survive the rebuild');
    expect(output).toContain('WOULD BE LOST (1)');
    expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
  });
});

/**
 * Two things the tool must never do quietly: pass off a row-COUNT comparison as a row comparison, and treat `''` and `NULL` as the same value.
 */
describe('beads-rebuild-dryrun states the limits of its own comparison', () => {
  test.skipIf(!hasBr)(
    'names the row-compared and the count-only tables, on the all-clear too',
    () => {
      const beadsDir = workspace();
      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
      expect(output).toContain(
        'compared row-by-row : issues, comments, dependencies, labels',
      );
      // Named, not merely counted — a content table this tool does not know about has to be visible by name rather than waved through as "no change".
      expect(output).toContain('compared by COUNT ONLY');
      expect(output).toContain('events');
      expect(output).toContain('metadata');
      expect(output).toContain(
        'This all-clear covers the row-by-row tables named above',
      );
    },
  );

  test.skipIf(!hasBr)(
    'reports an empty-string field that becomes NULL instead of calling them equal',
    () => {
      const beadsDir = workspace();
      const {beta} = requireIds();
      // `assignee` is NULL in a fresh row and is not carried in the JSONL, so the rebuild restores it as NULL. Setting it to "" in the database — the one place the two states can be made to differ, since the JSONL has no spelling for either — leaves the pair "" now / NULL after: no content on either side, but not the same state. Under the previous `norm`, which folded both to null, this compared EQUAL and was never reported at all.
      const db = new Database(join(beadsDir, 'beads.db'));
      db.run('update issues set assignee = ? where id = ?', ['', beta]);
      db.close();

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('EMPTY-STATE CHANGES (1)');
      expect(output).toContain(
        `issue ${beta} field assignee: "" now, NULL after the rebuild`,
      );
      expect(output).toContain('both empty, but NOT the same state');
      // Reported, but not loss: nothing moved, so the gate must not block the migration over it.
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
    },
  );
});

/**
 * The catch-all in `runBeadsRebuildDryRun` is the last thing standing between an unforeseen throw and an exit code that means "I measured, and there is loss". It was only ever proven by hand-editing the source, which protects nothing — hence the injectable seam.
 */
describe('beads-rebuild-dryrun catch-all', () => {
  usePrivateTmpdir();

  test.skipIf(!hasBr)(
    'an unforeseen throw is COULD NOT RUN (2), never a finding, and the temp copy is still removed',
    () => {
      const beadsDir = workspace();
      const strayBefore = strayTempDirs();

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({
          beadsDir,
          brBin: requireBr(),
          onStagedForTest: () => {
            throw new Error('injected fault');
          },
        }),
      );

      // "unexpected failure" is the catch-all's own wording — proof the throw went through it rather than through a `cannotCheck`, which is the branch the other exit-2 tests already cover.
      expect(output).toContain('unexpected failure: Error: injected fault');
      expect(output).toContain('This is NOT an all-clear');
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.cannotCheck);
      expect(exitCode).not.toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
      expect(exitCode).not.toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
      expect(strayTempDirs()).toEqual(strayBefore);
    },
  );
});

describe('beads-rebuild-dryrun leaves nothing behind', () => {
  usePrivateTmpdir();

  test.skipIf(!hasBr)(
    'the source workspace is byte-identical afterwards and the temp copy is gone',
    () => {
      const beadsDir = workspace();
      const before = fileHashes(beadsDir);
      const strayBefore = strayTempDirs();

      const {exitCode} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
      expect(fileHashes(beadsDir)).toEqual(before);
      expect(strayTempDirs()).toEqual(strayBefore);
    },
  );

  test.skipIf(!hasBr)(
    '--keep prints WHERE it kept the working copy, and the copy is there',
    () => {
      const beadsDir = workspace();
      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr(), keep: true}),
      );

      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
      const match = /kept the working copy at (\S+)/.exec(output);
      // A working copy nobody can find is not kept, it is leaked.
      expect(match).not.toBeNull();
      const kept = match?.[1] ?? '';
      expect(existsSync(join(kept, '.beads', 'beads.db'))).toBe(true);
      rmSync(kept, {force: true, recursive: true});
    },
  );
});

describe('the beads-rebuild-dryrun CLI', () => {
  function runCli(beadsDir: string): {exitCode: number | null; output: string} {
    const proc = Bun.spawnSync(
      [
        'bun',
        CLI,
        'beads-rebuild-dryrun',
        '--beads',
        beadsDir,
        '--br',
        requireBr(),
      ],
      {cwd: tmpdir(), stderr: 'pipe', stdout: 'pipe'},
    );
    return {
      exitCode: proc.exitCode,
      output: `${proc.stdout?.toString() ?? ''}${proc.stderr?.toString() ?? ''}`,
    };
  }

  test.skipIf(!hasBr)('exits 0 on a workspace the JSONL covers', () => {
    const {exitCode, output} = runCli(workspace());
    expect(output).toContain('Safe to delete beads.db');
    expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.safe);
  });

  test.skipIf(!hasBr)('exits 1 when a database-only row would be lost', () => {
    const beadsDir = workspace();
    dropJsonlIssue(beadsDir, requireIds().delta);
    const {exitCode, output} = runCli(beadsDir);
    expect(output).toContain('WOULD BE LOST (1)');
    expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
  });
});

/**
 * The exit-1 REMEDIATION used to print unconditionally: "Recover first: `br sync --flush-only`". That advice is correct only when the database is the newer side, and catastrophic when it is not — and the fleet has the catastrophic shape in it right now.
 *
 * MEASURED (dispatch G, 2026-08-25): nature-sounds exits 1 with a 76-issue database against a 105-issue JSONL, all 13 field differences newer in the JSONL. Following the old advice there would have flushed the stale database over the newer JSONL and destroyed 29 issues, 70 comments and months of closures — the tool talking a person into the exact loss it exists to prevent.
 *
 * So each direction is pinned here with the advice it must and must NOT carry. The exit-1 VERDICT is identical in all four cases and must stay that way (critical rule 6); only the recovery differs, because only the recovery was wrong.
 */
describe('beads-rebuild-dryrun classifies WHICH SIDE holds the newer content', () => {
  const FLUSH_ADVICE = 'Recover first: `br sync --flush-only`';
  const FLUSH_REFUSAL = 'DO NOT run `br sync --flush-only`';
  // "Later than the database's own updated_at", which the fixture stamps at
  // run time. A fixed date stops being later once the clock passes it: the
  // literal 2026-12-01T00:00:00Z failed both JSONL-newer tests from that
  // moment on (home-base-13h2s.8, measured on br 0.7.6).
  const LATER_THAN_THE_DATABASE = new Date(
    Date.now() + 24 * 60 * 60 * 1000,
  ).toISOString();

  test.skipIf(!hasBr)(
    'a STALE DATABASE (the JSONL is newer) is told NOT to flush',
    () => {
      const beadsDir = workspace();
      editJsonlIssue(beadsDir, requireIds().alpha, (record) => {
        record.title = 'Retitled later, in the JSONL only';
        record.updated_at = LATER_THAN_THE_DATABASE;
      });

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('[JSONL newer]');
      expect(output).toContain('the database is STALE');
      expect(output).toContain(FLUSH_REFUSAL);
      // The whole point: the dangerous advice must be ABSENT, not merely outweighed.
      expect(output).not.toContain(FLUSH_ADVICE);
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
    },
  );

  test.skipIf(!hasBr)(
    'a database holding work the JSONL never received IS told to flush',
    () => {
      const beadsDir = workspace();
      dropJsonlIssue(beadsDir, requireIds().delta);

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('newer in the DATABASE : 1');
      expect(output).toContain(FLUSH_ADVICE);
      expect(output).not.toContain(FLUSH_REFUSAL);
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
    },
  );

  test.skipIf(!hasBr)(
    'BIDIRECTIONAL drift is sent to a manual merge, not to either single command',
    () => {
      const beadsDir = workspace();
      const {alpha, delta} = requireIds();
      // Newer in the database: a row the JSONL never received.
      dropJsonlIssue(beadsDir, delta);
      // Newer in the JSONL: the same workspace, drifting the other way at once.
      editJsonlIssue(beadsDir, alpha, (record) => {
        record.title = 'Retitled later, in the JSONL only';
        record.updated_at = LATER_THAN_THE_DATABASE;
      });

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('DIRECTION: BIDIRECTIONAL');
      expect(output).toContain('NEITHER single command is safe');
      expect(output).toContain('merged BY HAND');
      expect(output).not.toContain(FLUSH_ADVICE);
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
    },
  );

  test.skipIf(!hasBr)(
    'a direction that cannot be established is never guessed, and never licenses a flush',
    () => {
      const beadsDir = workspace();
      // A field moves while `updated_at` does not, so neither side can be shown to be newer.
      editJsonlIssue(beadsDir, requireIds().alpha, (record) => {
        record.title = 'Retitled with no clock movement at all';
      });

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('[direction ?]');
      expect(output).toContain('direction unknown     : 1');
      expect(output).toContain('could NOT be established');
      expect(output).not.toContain(FLUSH_ADVICE);
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
    },
  );

  test.skipIf(!hasBr)(
    'a bead tombstoned in the database is called out as a RESURRECTION, not as a lost field',
    () => {
      const beadsDir = workspace();
      // DELTA, not a connected issue: `br delete` REFUSES to tombstone an issue that has dependents and says "No changes made (preview mode)" — while exiting 0. Measured 2026-08-25 on br 0.1.37.
      const {delta} = requireIds();
      // The health-logger-rn shape: tombstoned in the database, still live in the JSONL. Built by tombstoning for real and then writing the pre-delete JSONL back, rather than by assuming `br delete` leaves the JSONL alone. It did leave it alone in the one workspace where that was observed, but the fixture must not rest on a once-observed side effect of the command under test's own ecosystem — restoring it explicitly makes the drift the same shape every run.
      const liveJsonl = readJsonl(beadsDir);
      const deleteOutput = runBr(dirname(beadsDir), [
        'delete',
        delta,
        '--reason',
        'testing the resurrection call-out',
      ]);
      // `br delete` exits 0 whether or not it deleted anything, so the fixture asserts the tombstone was actually created rather than trusting the exit code.
      expect(deleteOutput).toContain('Deleted 1');
      writeJsonl(beadsDir, liveJsonl);

      const {exitCode, output} = captureOutput(() =>
        runBeadsRebuildDryRun({beadsDir, brBin: requireBr()}),
      );

      expect(output).toContain('DELETIONS THE REBUILD WOULD UNDO (1)');
      expect(output).toContain(`UNDELETE issue ${delta} was DELETED in the`);
      expect(output).toContain('the rebuild would bring it back');
      // A deletion is the database being NEWER, so this one does get the flush advice.
      expect(output).toContain(FLUSH_ADVICE);
      expect(exitCode).toBe(BEADS_REBUILD_DRYRUN_EXIT.wouldLoseContent);
    },
  );
});
