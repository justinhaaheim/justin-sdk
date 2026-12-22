/**
 * The test fixture of D2: a bare origin, a clone with two extra worktrees, a
 * local-only branch, a remote-only branch, archive/ branches (one local, one on
 * origin only), a branch with an uncommitted change in its worktree, main one
 * commit ahead of origin and (after a fetch) one behind, and a branch whose copy
 * on origin holds a commit the local branch lacks. Plus a fake `gh` on PATH, so
 * no test reaches GitHub.
 *
 * Everything lives under one mkdtemp directory; `cleanup` removes it.
 */

import type {ProjectState} from './types';

import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

import {spacedList} from '../../cli-style';
import {factsHeader, repoBlock} from './render';

const REPO_STATUS_CLI = join(import.meta.dir, '..', 'repo-status.ts');
export const SDK_CLI = join(import.meta.dir, '..', '..', 'cli.ts');

export function git(cwd: string, args: readonly string[]): string {
  const run = spawnSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_AUTHOR_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_OPTIONAL_LOCKS: '0',
    },
  });
  if (run.status !== 0) {
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr}`);
  }
  return run.stdout.trim();
}

function write(repo: string, file: string, body: string): void {
  mkdirSync(dirname(join(repo, file)), {recursive: true});
  writeFileSync(join(repo, file), body);
}

function commit(repo: string, file: string, body: string, msg: string): void {
  write(repo, file, body);
  git(repo, ['add', '--', file]);
  git(repo, ['commit', '-q', '-m', msg]);
}

export interface Fixture {
  cleanup: () => void;
  clone: string;
  ghBin: string;
  origin: string;
  root: string;
  seed: string;
  wtDirty: string;
  wtPr: string;
}

export const PRS_JSON = JSON.stringify([
  {
    baseRefName: 'main',
    headRefName: 'pr-branch',
    isDraft: false,
    mergedAt: null,
    number: 7,
    state: 'OPEN',
    title: 'Tighten the rules',
    url: 'https://github.com/owner/fixture/pull/7',
  },
  {
    baseRefName: 'pr-branch',
    headRefName: 'stacked-elsewhere',
    isDraft: true,
    mergedAt: null,
    number: 10,
    state: 'OPEN',
    title: 'Stacked: house-style wording',
    url: 'https://github.com/owner/fixture/pull/10',
  },
  {
    baseRefName: 'pr-branch',
    headRefName: 'stacked-in-clone',
    isDraft: true,
    mergedAt: null,
    number: 11,
    state: 'OPEN',
    title: 'Stacked in this clone',
    url: 'https://github.com/owner/fixture/pull/11',
  },
  {
    baseRefName: 'main',
    headRefName: 'local-only',
    isDraft: false,
    mergedAt: null,
    number: 3,
    state: 'CLOSED',
    title: 'An abandoned attempt',
    url: 'https://github.com/owner/fixture/pull/3',
  },
]);

/** Point the fixture's fake gh at a PR list, or make it fail like gh in the sandbox. */
export function setGh(fx: Fixture, json: string | null): void {
  const out = join(fx.root, 'prs.json');
  writeFileSync(out, json ?? '');
  writeFileSync(
    join(fx.ghBin, 'gh'),
    json == null
      ? '#!/bin/sh\necho "x509: certificate signed by unknown authority" >&2\nexit 1\n'
      : `#!/bin/sh\ncat '${out}'\n`,
  );
  chmodSync(join(fx.ghBin, 'gh'), 0o755);
}

export function buildFixture(): Fixture {
  // Real path: git prints /private/tmp/… for macOS's /tmp/… symlink.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'project-state-')));
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const clone = join(root, 'clone');
  const wtDirty = join(root, 'wt-dirty');
  const wtPr = join(root, 'wt-pr');
  const ghBin = join(root, 'bin');
  mkdirSync(ghBin);

  git(root, ['init', '-q', '--bare', '-b', 'main', origin]);
  mkdirSync(seed);
  git(seed, ['init', '-q', '-b', 'main']);
  git(seed, ['remote', 'add', 'origin', origin]);
  commit(seed, 'README.md', 'fixture\n', 'initial');
  commit(seed, 'src/rules/house-style.md', 'be brief\n', 'rule');
  commit(seed, 'src/other.md', 'other\n', 'other');
  git(seed, ['push', '-q', '-u', 'origin', 'main']);

  git(seed, ['checkout', '-q', '-b', 'pr-branch']);
  commit(seed, 'src/rules/house-style.md', 'be brief, first\n', 'pr work');
  git(seed, ['push', '-q', 'origin', 'pr-branch']);
  // A PR stacked on pr-branch (F2): its own footprint is one file; measured
  // against main it would also carry pr-branch's house-style.md.
  git(seed, ['checkout', '-q', '-b', 'stacked-in-clone', 'pr-branch']);
  commit(seed, 'docs/stacked-only.md', 'stacked\n', 'stacked work');
  git(seed, ['push', '-q', 'origin', 'stacked-in-clone']);
  git(seed, ['checkout', '-q', '-b', 'remote-feature', 'main']);
  commit(seed, 'docs/house-style-faq.md', 'faq\n', 'faq');
  git(seed, ['push', '-q', 'origin', 'remote-feature']);
  git(seed, ['checkout', '-q', '-b', 'archive/old-try', 'main']);
  commit(seed, 'src/rules/house-style.md', 'an old try\n', 'old try');
  git(seed, ['push', '-q', 'origin', 'archive/old-try']);
  git(seed, ['checkout', '-q', 'main']);

  git(root, ['clone', '-q', origin, clone]);
  git(clone, ['config', 'user.email', 'test@example.com']);
  git(clone, ['config', 'user.name', 'Test']);
  git(clone, ['checkout', '-q', '-b', 'local-only']);
  commit(clone, 'src/local.md', 'local\n', 'local work');
  git(clone, ['checkout', '-q', '-b', 'archive/local-backup', 'main']);
  commit(clone, 'src/rules/house-style.md', 'a backup\n', 'backup');
  git(clone, ['checkout', '-q', 'main']);
  commit(clone, 'notes.md', 'unpushed\n', 'unpushed on main');
  git(clone, ['worktree', 'add', '-q', '-b', 'wt-dirty', wtDirty, 'main']);
  write(wtDirty, 'src/rules/house-style.md', 'uncommitted edit\n');
  git(clone, ['worktree', 'add', '-q', wtPr, 'pr-branch']);
  // A first fetch, so FETCH_HEAD exists (a clone writes none).
  git(clone, ['fetch', '-q', 'origin']);

  // After the clone: origin moves on main and on pr-branch, so a fetch has
  // something to bring, and origin's pr-branch holds a commit the local lacks.
  commit(seed, 'later.md', 'later\n', 'later on main');
  git(seed, ['push', '-q', 'origin', 'main']);
  git(seed, ['checkout', '-q', 'pr-branch']);
  commit(seed, 'src/rules/house-style-extra.md', 'extra\n', 'pushed later');
  git(seed, ['push', '-q', 'origin', 'pr-branch']);

  // Same content, new mtime, in two checkouts: a `git status` that may take
  // optional locks refreshes the stat cache and rewrites their index.
  const later = new Date(Date.now() + 120_000);
  utimesSync(join(clone, 'README.md'), later, later);
  utimesSync(join(wtPr, 'README.md'), later, later);

  const fx: Fixture = {
    cleanup: () => rmSync(root, {force: true, recursive: true}),
    clone,
    ghBin,
    origin,
    root,
    seed,
    wtDirty,
    wtPr,
  };
  setGh(fx, PRS_JSON);
  return fx;
}

/**
 * Everything the read-only promise covers (D2): every ref but
 * refs/remotes/origin/*, every worktree's HEAD and index bytes, the git config,
 * the worktree list, and the origin's refs.
 */
export function snapshot(fx: Fixture): Record<string, string> {
  const snap: Record<string, string> = {};
  snap.refs = git(fx.clone, [
    'for-each-ref',
    '--format=%(refname) %(objectname)',
  ])
    .split('\n')
    .filter((l) => !l.startsWith('refs/remotes/origin/'))
    .join('\n');
  snap.worktrees = git(fx.clone, ['worktree', 'list', '--porcelain']);
  snap.origin = git(fx.origin, [
    'for-each-ref',
    '--format=%(refname) %(objectname)',
  ]);
  const gitDir = join(fx.clone, '.git');
  const files = ['HEAD', 'index', 'config'].map((f) => join(gitDir, f));
  const linked = join(gitDir, 'worktrees');
  if (existsSync(linked)) {
    for (const name of readdirSync(linked).sort()) {
      files.push(join(linked, name, 'HEAD'), join(linked, name, 'index'));
    }
  }
  for (const file of files) {
    snap[file] = existsSync(file)
      ? readFileSync(file).toString('base64')
      : '(missing)';
  }
  return snap;
}

/**
 * Everything a run that must write nothing may not touch: `snapshot`, and also
 * origin's refs in the clone, FETCH_HEAD (bytes and time) and every object file.
 */
export function snapshotAll(fx: Fixture): Record<string, string> {
  const gitDir = join(fx.clone, '.git');
  const fetchHead = join(gitDir, 'FETCH_HEAD');
  return {
    ...snapshot(fx),
    allRefs: git(fx.clone, [
      'for-each-ref',
      '--format=%(refname) %(objectname)',
    ]),
    fetchHead: existsSync(fetchHead)
      ? `${statSync(fetchHead).mtimeMs} ${readFileSync(fetchHead).toString('base64')}`
      : '(missing)',
    objects: readdirSync(join(gitDir, 'objects'), {recursive: true})
      .map(String)
      .sort()
      .join('\n'),
  };
}

export interface CliRun {
  status: number | null;
  stderr: string;
  stdout: string;
}

/**
 * What `status` prints before the ledger, for a state a test built itself.
 * No colour and no wrapping.
 */
export function factsText(state: ProjectState): string {
  const style = {color: false, width: null};
  return spacedList([
    factsHeader(state, 'repo-status test', style),
    ...state.repos.map((repo) => repoBlock(repo, state.about, style)),
  ]);
}

/**
 * Run `repo-status <args>` as Justin would, with the fixture's fake gh first
 * on PATH; `cli` runs another entry with the same stand-ins.
 */
export function runRepoStatus(
  fx: Fixture,
  args: readonly string[],
  extra: {cli?: string; env?: Record<string, string>; input?: string} = {},
): CliRun {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_COLOR: '1',
    PATH: `${fx.ghBin}:${process.env.PATH ?? ''}`,
  };
  // The command must set this itself: a test that set it would hide a
  // command that forgot to (the read-only control relies on that).
  delete env.GIT_OPTIONAL_LOCKS;
  delete env.FORCE_COLOR;
  // No test reads this Mac's sessions: every session and bead source is a
  // stand-in, empty unless the test names its own file.
  const sources = join(fx.root, 'sources.json');
  if (!existsSync(sources)) writeFileSync(sources, '{}');
  env.PROJECT_STATE_SOURCES_FIXTURE = sources;
  // Nor devicectl or eas (home-base-5igc3.113.5): a stand-in runner that logs
  // every argv to device-argv.jsonl and answers only what the test's own
  // device.json scripts.
  const device = join(fx.root, 'device.json');
  if (!existsSync(device)) {
    writeFileSync(
      device,
      JSON.stringify({
        applicationsDir: join(fx.root, 'Applications'),
        argvLog: join(fx.root, 'device-argv.jsonl'),
      }),
    );
  }
  env.PROJECT_STATE_DEVICE_FIXTURE = device;
  const run = spawnSync('bun', [extra.cli ?? REPO_STATUS_CLI, ...args], {
    cwd: fx.clone,
    encoding: 'utf8',
    env: {...env, ...extra.env},
    input: extra.input ?? '',
  });
  return {status: run.status, stderr: run.stderr, stdout: run.stdout};
}
