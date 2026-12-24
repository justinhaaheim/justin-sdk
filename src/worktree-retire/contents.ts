/**
 * C7, C9 and C10: what lies in the worktree's folder, beyond what git tracks.
 *
 * C9 puts every ignored path in exactly one class, in the design's order:
 * tmp/ (deletable in a worktree Claude Code made, a hold anywhere else),
 * rebuildable by the evidence beside it (what a person may have written in one is
 * copied first), identical to the main checkout,
 * declared in the user config, beads. Anything else is a hold that names it. A NAME ALONE IS NEVER
 * ENOUGH: `build/` was once a cache by name, and a folder of that name can hold
 * the only copy of a working app (home-base-7omom.1.39). So each rebuildable
 * folder is also searched in full for built things (src/built-things.ts).
 */

import type {Measured} from '../worktree-salvage/status';
import type {
  BeadsFile,
  CopiedFile,
  FolderFacts,
  Hold,
  IgnoredClasses,
  ListedFile,
} from './evidence-types';

import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from 'fs';
import {basename, dirname, join, relative, resolve} from 'path';

import {builtThings, scanEntry, SWIFTPM_CLONE} from '../built-things';
import {commitsNoRemoteHas} from '../repo-status/branch-safety';
import {isRealDir, listDir, walkTree} from '../tree-walk';
import {formatBytes, formatCount, sha256OfFile} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {commandText} from './command-text';
import {
  acceptableHold,
  CHANGE_LIMIT_BYTES,
  hold,
  keyOf,
} from './evidence-types';
import {ownGitDir, readStatuses} from './statuses';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function withoutSlash(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

export function isUnder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

// ── The walk of the whole folder (C7, C10) ───────────────────────────────────

export interface TreeSurvey {
  /** Folders (relative; never '') that are a git repository or checkout. */
  repos: string[];
  /** Folders and files that a removal could not delete, each with why. */
  undeletable: string[];
}

/** uchg, uappnd, schg, sappnd: a file carrying one of these cannot be deleted. */
const LOCK_FLAGS = 0x2 | 0x4 | 0x20000 | 0x40000;
const STAT_BATCH = 500;

function readFlags(paths: readonly string[]): Measured<Set<string>> {
  const locked = new Set<string>();
  for (let at = 0; at < paths.length; at += STAT_BATCH) {
    const batch = paths.slice(at, at + STAT_BATCH);
    const out = commandText(['/usr/bin/stat', '-f', '%f', '--', ...batch]);
    if (!out.ok) return out;
    const flags = out.value.trim().split('\n');
    if (flags.length !== batch.length) {
      return {error: 'stat gave another number of answers', ok: false};
    }
    batch.forEach((path, index) => {
      const value = Number(flags[index]);
      if (!Number.isInteger(value) || (value & LOCK_FLAGS) !== 0) {
        locked.add(path);
      }
    });
  }
  return {ok: true, value: locked};
}

/** An access list that forbids deleting the item, or anything in it. */
const DENIES_DELETION = /^ \d+: .*\bdeny\b.*\bdelete/mu;

/** Which of `paths` an access list (ACL) keeps from being deleted. */
function deniedByAcl(paths: readonly string[]): Measured<string[]> {
  const denied: string[] = [];
  for (let at = 0; at < paths.length; at += STAT_BATCH) {
    const batch = paths.slice(at, at + STAT_BATCH);
    const all = commandText(['/bin/ls', '-lde', '--', ...batch]);
    if (!all.ok) return all;
    if (!DENIES_DELETION.test(all.value)) continue;
    for (const path of batch) {
      const one = commandText(['/bin/ls', '-lde', '--', path]);
      if (!one.ok) return one;
      if (DENIES_DELETION.test(one.value)) denied.push(path);
    }
  }
  return {ok: true, value: denied};
}

/**
 * One `find` over everything, node_modules included, on this volume only. It
 * fails when one folder cannot be read. That matters twice: a removal would
 * stop there half done, and `git status` skips such a folder with only a
 * warning and exit 0, so its files would be reported nowhere.
 */
export function surveyTree(root: string): Measured<TreeSurvey> {
  const uid = process.getuid?.() ?? 0;
  const out = commandText([
    '/usr/bin/find',
    '-x',
    root,
    '(',
    // -iname: git follows a `.GIT` too on a disk that ignores case.
    ...['-iname', '.git', '-o'],
    ...['-type', 'd', '-iname', 'objects', '-o'],
    ...['-acl', '-o'],
    ...['-type', 'd', '!', '-perm', '-0200', '-o'],
    ...['-type', 'd', '!', '-user', String(uid), '-o'],
    ...['-flags', '+uchg,schg,uappnd,sappnd'],
    ')',
    '-print0',
  ]);
  if (!out.ok) return out;
  const found = out.value.split('\0').filter((path) => path !== '');
  const locked = readFlags(found);
  if (!locked.ok) return locked;
  const denied = deniedByAcl(found);
  if (!denied.ok) return denied;
  const repos = new Set<string>();
  const undeletable: string[] = denied.value.map(
    (path) =>
      `an access list keeps ${path === root ? 'the worktree folder' : relative(root, path)} from being deleted`,
  );
  for (const path of found) {
    const rel = relative(root, path);
    const name = basename(path).toLowerCase();
    if (locked.value.has(path)) {
      undeletable.push(`${rel === '' ? '.' : rel} is locked (uchg or like it)`);
    }
    try {
      const stat = lstatSync(path);
      if (stat.isDirectory() && (stat.mode & 0o200) === 0) {
        undeletable.push(`${rel === '' ? '.' : rel}/ is read-only`);
      }
      if (stat.isDirectory() && stat.uid !== uid) {
        undeletable.push(`${rel === '' ? '.' : rel}/ belongs to another user`);
      }
    } catch (error) {
      return {error: `${path}: ${messageOf(error)}`, ok: false};
    }
    const parent = dirname(rel);
    if (name === '.git' && parent !== '.') repos.add(parent);
    // A bare repository has no `.git`: HEAD, refs/ and objects/pack side by side.
    // Two of them are enough, or one that lost its HEAD would be no repository (M2).
    if (
      name === 'objects' &&
      !rel.toLowerCase().split('/').includes('.git') &&
      ['HEAD', 'refs', 'objects/pack'].filter((sign) =>
        existsSync(join(root, parent, sign)),
      ).length > 1
    ) {
      repos.add(parent);
    }
  }
  return {ok: true, value: {repos: [...repos].sort(), undeletable}};
}

/** C10 for the two folders outside the worktree that a removal also writes. */
export function parentProblems(folders: readonly string[]): string[] {
  return folders.flatMap((folder) => {
    try {
      accessSync(folder, constants.W_OK | constants.X_OK);
      const denied = deniedByAcl([folder]);
      if (!denied.ok)
        return [`${folder} could not be checked: ${denied.error}`];
      return denied.value.map(
        (path) => `an access list keeps what is in ${path} from being deleted`,
      );
    } catch (error) {
      return [`${folder} cannot be written: ${messageOf(error)}`];
    }
  });
}

// ── Files below one path ─────────────────────────────────────────────────────

export interface FoundFile {
  bytes: number;
  /** When the file itself last changed: no tool can set it back (C4). */
  ctimeMs: number;
  isLink: boolean;
  mtimeMs: number;
  /** Relative to the checkout root. */
  rel: string;
}

/** Every file (links and all else that is no folder) at or under `rel`. */
export function listFiles(root: string, rel: string): Measured<FoundFile[]> {
  const files: FoundFile[] = [];
  const add = (path: string, fileRel: string) => {
    const stat = lstatSync(path);
    files.push({
      bytes: stat.size,
      ctimeMs: stat.ctimeMs,
      isLink: stat.isSymbolicLink(),
      mtimeMs: stat.mtimeMs,
      rel: fileRel,
    });
  };
  const abs = join(root, rel);
  try {
    if (!lstatSync(abs).isDirectory()) {
      add(abs, rel);
      return {ok: true, value: files};
    }
    const walked = walkTree(abs, (entry) => {
      if (!entry.dirent.isDirectory()) add(entry.path, join(rel, entry.rel));
      return undefined;
    });
    if (!walked.ok) return walked;
  } catch (error) {
    return {error: messageOf(error), ok: false};
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return {ok: true, value: files};
}

/** `rel`, what is in it, and what is in that: folders as well as files (C14). */
function topEntries(root: string, rel: string): Measured<FoundFile[]> {
  const found: FoundFile[] = [];
  const add = (path: string, depth: number) => {
    const stat = lstatSync(join(root, path), {throwIfNoEntry: false});
    // Gone since it was listed.
    if (stat == null) return;
    found.push({
      bytes: stat.size,
      ctimeMs: stat.ctimeMs,
      isLink: stat.isSymbolicLink(),
      mtimeMs: stat.mtimeMs,
      rel: path,
    });
    if (!stat.isDirectory() || depth === 0) return;
    for (const name of readdirSync(join(root, path))) {
      add(join(path, name), depth - 1);
    }
  };
  try {
    add(rel, 2);
    return {ok: true, value: found};
  } catch (error) {
    return {error: messageOf(error), ok: false};
  }
}

/** What an accept key vouches for in one file. A copied-back mtime does not fool it. */
export function lineOf(file: FoundFile): string {
  return `${file.rel}\t${file.bytes}\t${file.mtimeMs}\t${file.ctimeMs}`;
}

export function listedFile(file: FoundFile): ListedFile {
  return {
    bytes: file.bytes,
    date: new Date(file.mtimeMs).toISOString(),
    path: file.rel,
  };
}

function factsOf(path: string, files: readonly FoundFile[]): FolderFacts {
  return {
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    digest: keyOf(files.map(lineOf)),
    files: files.length,
    path,
  };
}

function sizeText(files: readonly FoundFile[]): string {
  const {bytes, files: total} = factsOf('', files);
  return `${formatCount(total, 'file')}, ${formatBytes(bytes)}`;
}

/** True when the main checkout keeps the same bytes at the same path. */
export function sameAsMain(
  root: string,
  mainRoot: string,
  file: FoundFile,
): boolean {
  const mine = join(root, file.rel);
  const theirs = join(mainRoot, file.rel);
  try {
    if (file.isLink) {
      const target = realpathSync(mine);
      return (
        (isUnder(target, mainRoot) && !isUnder(target, root)) ||
        readlinkSync(mine) === readlinkSync(theirs)
      );
    }
    const stat = lstatSync(theirs);
    if (!stat.isFile() || stat.size !== file.bytes) return false;
    return sha256OfFile(mine) === sha256OfFile(theirs);
  } catch {
    // Not there, or not readable: then it is not proven the same.
    return false;
  }
}

// ── C9: rebuildable, by the evidence beside it ───────────────────────────────

/** What Xcode writes at the top of a derived-data folder. */
const DERIVED_DATA_ITEMS = new Set([
  '.DS_Store',
  'Build',
  'CompilationCache.noindex',
  'Index',
  'Index.noindex',
  'Logs',
  'ModuleCache',
  'ModuleCache.noindex',
  'SDKExplicitPrecompiledModules',
  'SDKStatCaches.noindex',
  'SourcePackages',
  'SymbolCache.noindex',
  'TextIndex',
  'info.plist',
  'scm.plist',
]);
/** At least one of these must be there: a lone Logs/ or Build/ proves nothing. */
const DERIVED_DATA_PROOF = [
  'Index.noindex',
  'ModuleCache.noindex',
  'info.plist',
  'SDKStatCaches.noindex',
];
const DERIVED_DATA_DEPTH = 3;

/** What the repos' own build script writes at the top of a `.detox-build*` folder (F3). */
const DETOX_ITEMS = ['client-stamp.json'];

/**
 * Null when every item is Xcode's derived data, at the top or one level in; else
 * the first that is not. `allowed` names may lie at the top, and prove nothing.
 */
export function derivedDataProblem(
  folder: string,
  depth = DERIVED_DATA_DEPTH,
  allowed: readonly string[] = [],
): string | null {
  const listing = listDir(folder);
  if (listing.kind !== 'listed') return `${folder} could not be listed`;
  const entries = listing.entries.filter(
    (entry) => !(entry.isFile() && allowed.includes(entry.name)),
  );
  const names = entries.map((entry) => entry.name);
  if (names.length === 0) return `${folder} is empty`;
  const strange = names.find((name) => !DERIVED_DATA_ITEMS.has(name));
  if (
    strange == null &&
    DERIVED_DATA_PROOF.some((name) => names.includes(name))
  ) {
    return null;
  }
  if (depth <= 1) return `${folder} is not shaped like Xcode's derived data`;
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      return `${join(folder, entry.name)} is not something Xcode writes there`;
    }
    const inner = derivedDataProblem(join(folder, entry.name), depth - 1);
    if (inner != null) return inner;
  }
  return null;
}

const SMALL_GENERATED =
  /^(?:\.DS_Store|\.eslintcache|dynamic-version\.local\.(?:d\.ts|json)|worktree-stamp\.local\.json|.+\.tsbuildinfo)$/u;
const EXPO_OUTPUT = new Set(['.expo', 'android', 'expo-env.d.ts', 'ios']);

export interface IgnoredTask {
  /** `.beads/` files are copied by `run`; false inside a submodule, where they are not. */
  beadsAreCopied: boolean;
  /** True only for a worktree under `<repo>/.claude/worktrees/`. */
  claudeMade: boolean;
  /** The user config's folders for this repo, or why the config could not be read. */
  declared: Measured<string[]>;
  /** Read what C14 needs too: the top of every folder that can be made again (R11). */
  forIdle?: boolean;
  /** Git's ignored paths; a folder keeps its trailing slash. */
  ignored: readonly string[];
  /** The main checkout (of this repo, or of the submodule); null when there is none. */
  mainRoot: string | null;
  root: string;
  /** Every tracked path. */
  tracked: ReadonlySet<string>;
}

function tracksUnder(tracked: ReadonlySet<string>, folder: string): boolean {
  for (const path of tracked) {
    if (path.startsWith(`${folder}/`)) return true;
  }
  return false;
}

/** The tracked Expo app config beside it, or null. */
function expoConfig(task: IgnoredTask, parent: string): string | null {
  const scripted = ['app.config.ts', 'app.config.js', 'app.config.mjs'].find(
    (name) => task.tracked.has(join(parent, name)),
  );
  if (scripted != null) return scripted;
  if (!task.tracked.has(join(parent, 'app.json'))) return null;
  try {
    const config: unknown = JSON.parse(
      readFileSync(join(task.root, parent, 'app.json'), 'utf-8'),
    );
    return config != null && typeof config === 'object' && 'expo' in config
      ? 'app.json'
      : null;
  } catch {
    // An app.json that does not parse is no evidence, so the folder holds.
    return null;
  }
}

/** Why `path` can be made again, from what is beside it; null when nothing says so. */
export function rebuildableWhy(task: IgnoredTask, path: string): string | null {
  const rel = withoutSlash(path);
  const parent = dirname(rel) === '.' ? '' : dirname(rel);
  const name = basename(rel);
  const abs = join(task.root, rel);
  const beside = (file: string) => task.tracked.has(join(parent, file));
  const folder = isRealDir(abs);
  if (!folder && SMALL_GENERATED.test(name)) return `a generated file, ${name}`;
  if (/(?:^|\/)\.husky\/_(?:\/|$)/u.test(rel)) return 'written by husky';
  if (name === 'node_modules' && beside('package.json')) {
    return 'installed from the tracked package.json';
  }
  if (EXPO_OUTPUT.has(name) && !tracksUnder(task.tracked, rel)) {
    const config = expoConfig(task, parent);
    if (config != null) return `written by Expo from the tracked ${config}`;
  }
  if (!folder) return null;
  if (name === '.build' && beside('Package.swift')) {
    return 'built from the tracked Package.swift';
  }
  if (name.endsWith('.xcodeproj') && beside('project.yml')) {
    return 'written by XcodeGen from the tracked project.yml';
  }
  if (name === 'target' && beside('Cargo.toml')) {
    return 'built from the tracked Cargo.toml';
  }
  if (name === '__pycache__') {
    const files = listFiles(task.root, rel);
    return files.ok && files.value.every((file) => file.rel.endsWith('.pyc'))
      ? 'compiled Python files'
      : null;
  }
  if (
    (name === 'build' ||
      name === '.xcode-derived-data' ||
      name.startsWith('.detox-build')) &&
    derivedDataProblem(
      abs,
      DERIVED_DATA_DEPTH,
      name.startsWith('.detox-build') ? DETOX_ITEMS : [],
    ) == null
  ) {
    return "every item in it is Xcode's derived data";
  }
  return null;
}

// ── C9: what a person can leave in a folder a tool writes ────────────────────

/**
 * What a tool writes at the TOP of its folder, by exact name (R8). FILES of
 * .expo/ are copied, and packages are what node_modules is for, so those two are
 * null. The folders were read from every worktree on this Mac on 2026-12-22.
 */
const TOP_ITEMS: Record<
  string,
  {files: RegExp | null; folders: RegExp | null}
> = {
  '.build': {
    files:
      /^(?:\.DS_Store|\.buildSystem_(?:debug|release)|\.lock|CACHEDIR\.TAG|build\.db(?:-shm|-wal)?|manifest\.pif|(?:debug|plugin-tools|release)\.yaml|workspace-state\.json)$/u,
    // debug and release are links to a folder of the platform.
    folders:
      /^(?:\w+-apple-macosx[\d.]*|artifacts|checkouts|debug|index-build|out|plugins|prebuilts|release|repositories)$/u,
  },
  '.expo': {
    files: null,
    folders: /^(?:cache|dev|prebuild|static-tmp|types|web)$/u,
  },
  node_modules: {
    files:
      /^\.(?:DS_Store|modules\.yaml|package-lock\.json|pnpm-workspace-state(?:-v1)?\.json|yarn-integrity|yarn-state\.yml)$/u,
    folders: null,
  },
  target: {
    files:
      /^(?:\.DS_Store|\.rustc_info\.json|\.rustdoc_fingerprint\.json|CACHEDIR\.TAG)$/u,
    folders: /^(?:debug|doc|release)$/u,
  },
};

/** The first item in a rebuildable path that its tool did not write; null when none. */
function strangerIn(task: IgnoredTask, path: string): string | null {
  const rel = withoutSlash(path);
  const abs = join(task.root, rel);
  const own = TOP_ITEMS[basename(rel)];
  if (own == null || !isRealDir(abs)) return null;
  const listing = listDir(abs);
  if (listing.kind !== 'listed') return 'an unreadable folder';
  return (
    listing.entries.find((entry) => {
      const known = entry.isFile() ? own.files : own.folders;
      return known != null && !known.test(entry.name);
    })?.name ?? null
  );
}

/**
 * The only folders of ios/ and android/ that a build writes, below each. A `build`
 * anywhere deeper is somebody's, such as a Java package of that name (L5).
 */
const NATIVE_OUTPUT: Record<string, RegExp> = {
  android: /^(?:[^/]+\/)?build$/u,
  ios: /^(?:build|Pods)$/u,
};

/**
 * NATIVE FILES (R2 of home-base-qxz04.31.7): what a person can have written or
 * changed in a folder that a tool makes again. Each is copied before the
 * worktree goes: in ios/ and android/ every file outside their build output, in
 * .husky/_ every file that is not byte for byte the main checkout's, and the
 * plain files at the top of .expo/.
 */
function nativeFiles(task: IgnoredTask, path: string): Measured<FoundFile[]> {
  const rel = withoutSlash(path);
  const {mainRoot, root} = task;
  if (/(?:^|\/)\.husky\/_(?:\/|$)/u.test(rel)) {
    const listed = listFiles(root, rel);
    return listed.ok
      ? {
          ok: true,
          value: listed.value.filter(
            (file) => mainRoot == null || !sameAsMain(root, mainRoot, file),
          ),
        }
      : listed;
  }
  const name = basename(rel);
  if (!['.expo', 'android', 'ios'].includes(name)) return {ok: true, value: []};
  const abs = join(root, rel);
  if (!isRealDir(abs)) return listFiles(root, rel);
  const files: FoundFile[] = [];
  let problem: string | null = null;
  const walked = walkTree(abs, ({dirent, rel: inner}) => {
    if (dirent.isDirectory()) {
      return name === '.expo' || NATIVE_OUTPUT[name]?.test(inner) === true
        ? 'skip'
        : undefined;
    }
    const listed = listFiles(root, join(rel, inner));
    if (listed.ok) files.push(...listed.value);
    else problem = listed.error;
    return undefined;
  });
  if (!walked.ok) return walked;
  return problem == null
    ? {ok: true, value: files}
    : {error: problem, ok: false};
}

/** The bytes of each, read now: a copy is checked against them, and so is a later look. */
function readForCopy(
  root: string,
  files: readonly FoundFile[],
): Measured<CopiedFile[]> {
  const copied: CopiedFile[] = [];
  for (const {bytes, isLink, rel} of files) {
    const path = join(root, rel);
    try {
      if (!isLink && !lstatSync(path).isFile()) {
        return {error: `${rel} is no file that can be copied`, ok: false};
      }
      copied.push({
        bytes,
        link: isLink ? readlinkSync(path) : null,
        path: rel,
        sha256: isLink ? null : sha256OfFile(path),
      });
    } catch (error) {
      return {error: `${rel}: ${messageOf(error)}`, ok: false};
    }
  }
  return {ok: true, value: copied};
}

/** The test results in a rebuildable folder, which the record names. */
function testResults(
  task: IgnoredTask,
  results: readonly string[],
): Measured<ListedFile[]> {
  const tests: ListedFile[] = [];
  for (const result of results) {
    const listed = listFiles(task.root, relative(task.root, result));
    if (!listed.ok) return listed;
    tests.push({
      bytes: listed.value.reduce((sum, file) => sum + file.bytes, 0),
      date: new Date(
        Math.max(0, ...listed.value.map((file) => file.mtimeMs)),
      ).toISOString(),
      path: relative(task.root, result),
    });
  }
  return {ok: true, value: tests};
}

// ── C9: tmp/, and what to say about it ───────────────────────────────────────

/** The tmp/ folder that `path` is or is in, at any depth. */
function tmpRootOf(task: IgnoredTask, path: string): string | null {
  const parts = withoutSlash(path).split('/');
  const at = parts.indexOf('tmp');
  if (at === -1) return null;
  const root = [...parts.slice(0, at), 'tmp'].join('/');
  return isRealDir(join(task.root, root)) ? root : null;
}

/** Files macOS marked as downloaded or received: a person may have put them there. */
function receivedFiles(
  folder: string,
  /** What a package manager downloaded is no person's file. */
  packagesToo: boolean,
): Measured<string[]> {
  const marked = commandText([
    '/usr/bin/find',
    folder,
    ...(packagesToo
      ? []
      : ['(', '-name', 'node_modules', '-o', '-name', 'Pods', ')']),
    ...(packagesToo ? [] : ['-prune', '-o']),
    '(',
    ...['-xattrname', 'com.apple.quarantine', '-o'],
    ...['-xattrname', 'com.apple.metadata:kMDItemWhereFroms'],
    ')',
    '-print0',
  ]);
  if (!marked.ok) return marked;
  const found = marked.value
    .split('\0')
    .filter((path) => path !== '')
    .map((path) => relative(folder, path));
  return {ok: true, value: found};
}

const SHOWN = 3;

export function firstFew(items: readonly string[]): string {
  const rest = items.length - SHOWN;
  return `${items.slice(0, SHOWN).join(', ')}${rest > 0 ? `, and ${rest} more` : ''}`;
}

interface Guarded {
  /** What holds the folder, each with the facts its accept key vouches for. */
  problems: {detail: string; found: string[]}[];
  results: string[];
  /** Why the folder could not be searched whole. */
  unread: string | null;
}

const PACKED_DETAIL = 'holds archives';

/**
 * THE GUARD on every folder that may go because something can make it again: it
 * is searched whole for built things, archives, signing files, and files that macOS
 * marked as downloaded or received.
 */
function guard(root: string, rel: string): Guarded {
  const abs = join(root, rel);
  const found: Guarded = {problems: [], results: [], unread: null};
  if (!isRealDir(abs)) return found;
  const {packed, problem, results, scan, signing} = scanEntry(abs);
  if (problem != null) {
    return {...found, unread: `could not be searched for apps: ${problem}`};
  }
  const received = ['node_modules', 'Pods'].includes(basename(rel))
    ? ({ok: true, value: []} as const)
    : receivedFiles(abs, false);
  if (!received.ok) {
    return {
      ...found,
      unread: `could not be searched for downloaded files: ${received.error}`,
    };
  }
  const say = (what: string, items: readonly string[]) => {
    if (items.length === 0) return;
    found.problems.push({
      detail: `${what}: ${firstFew(items)}`,
      found: items.flatMap((item) => {
        const files = listFiles(root, join(rel, item));
        return files.ok ? files.value.map(lineOf) : [item, files.error];
      }),
    });
  };
  const below = (paths: readonly string[]) =>
    paths.map((path) => relative(abs, path)).sort();
  const built = builtThings(scan);
  say('holds built things', below(built));
  say(
    PACKED_DETAIL,
    below(packed.filter((path) => !built.some((one) => isUnder(path, one)))),
  );
  say('holds signing files', below(signing));
  say('holds downloaded or received files', [...received.value].sort());
  return {...found, results};
}

// ── C9 as a whole ────────────────────────────────────────────────────────────

/** Put every ignored path in its class, and make the holds. */
export function classifyIgnored(task: IgnoredTask): {
  classes: IgnoredClasses;
  holds: Hold[];
  /** The newest file read here, for C14 (A7). */
  newest: {ms: number; what: string} | null;
  notes: string[];
} {
  const classes: IgnoredClasses = {
    beads: [],
    copied: [],
    declared: [],
    empty: [],
    held: [],
    identical: [],
    rebuildable: [],
    tmp: [],
  };
  const holds: Hold[] = [];
  const notes: string[] = [];
  const keep = (path: string, detail: string, found: readonly string[]) => {
    const read = listFiles(task.root, withoutSlash(path));
    const facts = read.ok ? factsOf(path, read.value) : null;
    classes.held.push({
      bytes: facts?.bytes ?? null,
      detail,
      ...(facts == null ? {} : {digest: facts.digest}),
      files: facts?.files ?? null,
      path,
    });
    holds.push(acceptableHold('C9', `${path}: ${detail}`, found));
  };
  /** A path whose content could not be read is held and cannot be accepted. */
  const unread = (path: string, detail: string) => {
    classes.held.push({bytes: null, detail, files: null, path});
    holds.push(hold('C9', `${path}: could not check: ${detail}`));
  };
  let newest: {ms: number; what: string} | null = null;
  // ctime too: a file moved in from elsewhere keeps its old mtime.
  const seen = (files: readonly FoundFile[]) => {
    for (const file of files) {
      const ms = Math.max(file.mtimeMs, file.ctimeMs);
      if (newest == null || ms > newest.ms) newest = {ms, what: file.rel};
    }
  };
  const natives: FoundFile[] = [];
  const tmpRoots = new Map<string, string[]>();
  for (const path of task.ignored) {
    if (task.beadsAreCopied && isUnder(withoutSlash(path), '.beads')) {
      classes.beads.push(path);
      // One that does not read holds by itself (readBeadsFiles).
      const read = task.forIdle === true ? listFiles(task.root, path) : null;
      if (read?.ok === true) seen(read.value);
      continue;
    }
    const tmpRoot = tmpRootOf(task, path);
    if (tmpRoot != null) {
      tmpRoots.set(tmpRoot, [...(tmpRoots.get(tmpRoot) ?? []), path]);
      continue;
    }
    const why = rebuildableWhy(task, path);
    if (why != null) {
      const {
        problems,
        results,
        unread: error,
      } = guard(task.root, withoutSlash(path));
      if (error != null) {
        unread(path, error);
        continue;
      }
      const stranger = strangerIn(task, path);
      if (stranger != null) {
        const files = listFiles(task.root, withoutSlash(path));
        problems.push({
          detail: `holds ${stranger}, which its tool did not write`,
          found: files.ok ? files.value.map(lineOf) : [files.error],
        });
      }
      const list = testResults(task, results);
      const own = nativeFiles(task, path);
      if (!list.ok || !own.ok) {
        unread(path, !list.ok ? list.error : own.ok ? '' : own.error);
        continue;
      }
      seen(own.value);
      // Also from a folder that holds: whoever accepts that hold deletes it.
      natives.push(...own.value);
      if (task.forIdle === true) {
        const entries = topEntries(task.root, withoutSlash(path));
        if (!entries.ok) {
          unread(path, entries.error);
          continue;
        }
        seen(entries.value);
      }
      if (problems.length === 0) {
        classes.rebuildable.push({list: list.value, path, why});
      }
      for (const {detail, found} of problems) keep(path, detail, found);
      continue;
    }
    const files = listFiles(task.root, withoutSlash(path));
    if (!files.ok) {
      unread(path, files.error);
      continue;
    }
    if (files.value.length === 0) {
      classes.empty.push(path);
      continue;
    }
    seen(files.value);
    const {mainRoot} = task;
    if (
      mainRoot != null &&
      files.value.every((file) => sameAsMain(task.root, mainRoot, file))
    ) {
      classes.identical.push(path);
      continue;
    }
    const isDeclared =
      task.declared.ok &&
      task.declared.value.some((entry) =>
        isUnder(withoutSlash(path), withoutSlash(entry)),
      );
    const listed = files.value.map(lineOf);
    const {problems, unread: error} = guard(task.root, withoutSlash(path));
    const inside = [
      ...(error == null ? [] : [error]),
      ...problems.map((problem) => problem.detail),
    ];
    if (isDeclared) {
      if (inside.length === 0) {
        classes.declared.push(factsOf(path, files.value));
      } else if (error != null) unread(path, error);
      else keep(path, inside.join('; '), listed);
      continue;
    }
    // Whoever accepts this hold deletes it, so an app inside has to be named.
    keep(
      path,
      `${sizeText(files.value)}, and nothing shows it can be made again${task.declared.ok ? '' : ` (${task.declared.error})`}${inside.map((detail) => `; ${detail}`).join('')}`,
      listed,
    );
  }
  const size = natives.reduce((sum, file) => sum + file.bytes, 0);
  if (natives.length > 0 && !task.beadsAreCopied) {
    holds.push(
      hold(
        'C9',
        `${firstFew(natives.map((file) => file.rel))}: nothing copies files out of a submodule`,
      ),
    );
  } else if (size > CHANGE_LIMIT_BYTES) {
    // In the plan, or every batch would meet it half-way (as F10).
    holds.push(
      hold(
        'C9',
        `${sizeText(natives)} that a tool may not have written, more than the ${formatBytes(CHANGE_LIMIT_BYTES)} that can be copied first, so no key accepts it: ${firstFew(natives.map((file) => file.rel))}`,
      ),
    );
  } else {
    const copied = readForCopy(task.root, natives);
    if (copied.ok) classes.copied = copied.value;
    else unread('files to copy first', copied.error);
  }
  for (const [tmpRoot, paths] of tmpRoots) {
    const shown = `${tmpRoot}/`;
    const abs = join(task.root, tmpRoot);
    const files: FoundFile[] = [];
    let problem: string | null = null;
    for (const path of paths) {
      const read = listFiles(task.root, withoutSlash(path));
      if (read.ok) files.push(...read.value);
      else problem = read.error;
    }
    if (problem != null) {
      unread(shown, problem);
      continue;
    }
    if (files.length === 0) {
      classes.empty.push(shown);
      continue;
    }
    seen(files);
    if (!task.claudeMade) {
      keep(
        shown,
        `${sizeText(files)}, in a worktree that Claude Code did not make`,
        files.map(lineOf),
      );
      continue;
    }
    classes.tmp.push({
      ...factsOf(shown, files),
      list: files.map(listedFile),
    });
    const received = receivedFiles(abs, true);
    if (!received.ok) {
      notes.push(
        `${shown}: could not look for downloaded files: ${received.error}`,
      );
    } else if (received.value.length > 0) {
      notes.push(
        `${shown}: ${formatCount(received.value.length, 'file')} downloaded or received: ${firstFew(received.value)}`,
      );
    }
    const {problems, unread: error} = guard(task.root, tmpRoot);
    if (error != null) notes.push(`${shown}: ${error}`);
    for (const {detail} of problems) {
      // The downloaded ones are named above, with their number.
      // And an archive in tmp/ is nothing a build made.
      if (!/^holds (?:archives|downloaded)/u.test(detail)) {
        notes.push(`${shown}: ${detail}`);
      }
    }
  }
  return {classes, holds, newest, notes};
}

/** A worktree that git's list of some repo has below this one. */
export interface RegisteredInside {
  /** `<repo>/<name>`. */
  name: string;
  path: string;
  sameRepo: boolean;
}

/** The git folder a `.git` FILE names, when that lies outside `root`; else null. */
function outsideGitDir(root: string, repo: string): string | null {
  const link = join(root, repo, '.git');
  try {
    if (!lstatSync(link).isFile()) return null;
    const named = /^gitdir: (.+)$/mu.exec(readFileSync(link, 'utf-8'))?.[1];
    if (named == null) return null;
    const gitDir = realpathSync(resolve(dirname(link), named.trim()));
    return isUnder(gitDir, root) ? null : gitDir;
  } catch {
    // It leads nowhere, so no repository still counts on this folder.
    return null;
  }
}

const SWIFTPM_MIRROR =
  /(?:^|\/)(?:SourcePackages|\.build)\/repositories\/[^/]+\/$/u;

/** Reflog lines that make no commit: what a package manager's clone has. */
const NO_COMMIT_MADE =
  /^(?:branch|checkout|clone|reset): |^(?:fetch|remote)\b|: (?:[Ff]ast-forward|forced-update|storing (?:head|ref))$/u;

/** The commits half of `workInClone`. */
function commitsInClone(
  root: string,
  repo: string,
  read: (args: readonly string[]) => Measured<string>,
): string | null {
  const at = join(root, repo);
  const asked = () => {
    const missing = commitsNoRemoteHas(at, {doomed: [root]});
    if (!Array.isArray(missing)) {
      return `with commits made in it, and ${missing.error}`;
    }
    return missing.length === 0
      ? null
      : `with ${formatCount(missing.length, 'commit')} that no remote has now`;
  };
  if (!existsSync(join(at, '.git'))) {
    const fetched = read(['config', '--get-all', 'remote.origin.fetch']);
    return SWIFTPM_MIRROR.test(`${repo}/`) &&
      fetched.ok &&
      fetched.value.includes('+refs/*:refs/*')
      ? null
      : asked();
  }
  const reflogs = read(['log', '--walk-reflogs', '--all', '--format=%gs']);
  if (!reflogs.ok) return `that could not be read: ${reflogs.error}`;
  const said = reflogs.value.replace(/\n$/u, '');
  if (
    said !== '' &&
    said.split('\n').some((line) => !NO_COMMIT_MADE.test(line))
  ) {
    return asked();
  }
  const only = read([
    ...['rev-list', '--all', '--reflog', '--not', '--remotes'],
  ]);
  if (!only.ok) return `that could not be read: ${only.error}`;
  if (only.value.trim() === '') return null;
  // A tag is on no remote branch. SwiftPM's clone has its mirror beside it, on
  // this disk, which can be asked at once and knows the tags.
  const address = read(['ls-remote', '--get-url']);
  if (address.ok && existsSync(resolve(at, address.value.trim()))) {
    const missing = commitsNoRemoteHas(at, {doomed: []});
    if (Array.isArray(missing) && missing.length === 0) return null;
  }
  return 'with commits that are on no remote branch';
}

/**
 * What would be lost with a repository that a tool cloned into a folder it can
 * make again, all of it and not the first thing found (L11); null when nothing. A clone nobody made a commit in is read from
 * here alone. In one with any other line in a reflog, its remotes are asked NOW,
 * and one that goes with the worktree is no copy (F4). The refs of SwiftPM's own
 * mirrors are what its fetch wrote, so there is nothing to compare; any other
 * bare repository may have been pushed to, so its remotes are asked too (R10).
 */
function workInClone(root: string, repo: string): string | null {
  const at = join(root, repo);
  const read = (args: readonly string[]) => runGit(at, args);
  const own = ownGitDir(at);
  if (!own.ok) return `that could not be read: ${own.error}`;
  if (!existsSync(join(at, '.git'))) return commitsInClone(root, repo, read);
  const status = readStatuses(at);
  if (!status.ok) return `that could not be read: ${status.error}`;
  const {filtered, hidden, nestedRepos, uncommitted} = status.value;
  const changed = [...uncommitted, ...nestedRepos, ...hidden, ...filtered];
  const found = [
    changed.length === 0
      ? null
      : `with ${formatCount(changed.length, 'uncommitted file')}`,
    commitsInClone(root, repo, read),
  ].filter((text) => text != null);
  return found.length === 0 ? null : found.join(', and ');
}

const OWN = 'a git repository of its own';

/** The folder of a C7 hold that a key can accept, so that goes; null for any other hold. */
export function repositoryOf({acceptKey, check, detail}: Hold): string | null {
  return check === 'C7' && acceptKey != null
    ? detail.slice(0, detail.lastIndexOf(`/ is ${OWN}`))
    : null;
}

/**
 * C7: every repository or checkout inside, except a submodule that C8 answers
 * for, what sits in a folder just proven rebuildable (a package's own clone),
 * and SwiftPM's clones in a declared folder. In a deletable tmp/ a repository of
 * its own is a NOTE, and a registered worktree still holds: of this repo, or of
 * another one, whose `.git` file then leads out of here.
 *
 * A REGISTERED one gets no accept key (K1): a key vouches for its files, and not
 * for a branch, a session or a keep verdict of its own. It goes first, by its own
 * checks, or it stays and so does the worktree around it.
 *
 * A repository that git calls UNTRACKED (`untracked`) gets no accept key: git
 * refuses to remove such a worktree without --force, and an accepted C7 is not
 * one of the three cases that may pass it.
 */
export function repoFindings(
  root: string,
  repos: readonly string[],
  registered: readonly RegisteredInside[],
  classes: IgnoredClasses | null,
  submodules: readonly string[],
  untracked: readonly string[] = [],
): {holds: Hold[]; notes: string[]} {
  const rebuildable = (classes?.rebuildable ?? []).map((entry) =>
    withoutSlash(entry.path),
  );
  const declared = (classes?.declared ?? []).map((entry) =>
    withoutSlash(entry.path),
  );
  const tmp = (classes?.tmp ?? []).map((entry) => withoutSlash(entry.path));
  /** In a folder a tool makes, so its clone, unless somebody worked in it. */
  const cloned = (repo: string) =>
    rebuildable.some((folder) => isUnder(repo, folder)) ||
    (SWIFTPM_CLONE.test(`${repo}/`) &&
      declared.some((folder) => isUnder(repo, folder)));
  const inside = new Set([
    ...registered.map((one) => relative(root, one.path)),
    ...repos.filter(
      (repo) =>
        !submodules.includes(repo) &&
        !(
          cloned(repo) &&
          outsideGitDir(root, repo) == null &&
          workInClone(root, repo) == null
        ),
    ),
  ]);
  const holds: Hold[] = [];
  const notes: string[] = [];
  for (const repo of [...inside].sort()) {
    const elsewhere = outsideGitDir(root, repo);
    const known = registered.find((one) => one.path === join(root, repo));
    const kind =
      known?.sameRepo === true
        ? 'another worktree of this repo'
        : elsewhere != null || known != null
          ? `a worktree of another repo (${elsewhere ?? known?.name ?? ''})`
          : null;
    if (kind == null && tmp.some((folder) => isUnder(repo, folder))) {
      notes.push(`${repo}/ is a git repository of its own, in tmp/`);
      continue;
    }
    const work = cloned(repo) && kind == null ? workInClone(root, repo) : null;
    const detail = `${repo}/ is ${kind ?? OWN}${work == null ? '' : `, ${work}`}`;
    if (untracked.includes(repo)) {
      holds.push(
        hold(
          'C7',
          `${detail}, untracked: move it out of the worktree or remove it first`,
        ),
      );
      continue;
    }
    if (kind != null) {
      holds.push(
        hold('C7', `${detail}. That one goes first, by its own checks`),
      );
      continue;
    }
    const files = listFiles(root, repo);
    holds.push(
      files.ok
        ? acceptableHold('C7', detail, files.value.map(lineOf))
        : hold('C7', `${detail}, and could not be read: ${files.error}`),
    );
  }
  return {holds, notes};
}

// ── Beads files to copy ──────────────────────────────────────────────────────

const DB_FILE = /\.db(-wal|-shm)?$/u;
const HISTORY = '.beads/.br_history';
/** What br names a snapshot, `issues.20261222_133927_1.jsonl`, and its .meta.json. */
const SNAPSHOT = /^(.+?)\.\d+_\d+(?:_\d+)?\.jsonl(\.meta\.json)?$/u;

type UpdatedById = Map<string, number>;
/** Main's exports, each read once until it changes. */
const exportsRead = new Map<
  string,
  {byId: UpdatedById | null; stamp: string}
>();

/** Each bead's id and last update in one JSONL export; null when a line does not read. */
function readExport(path: string): UpdatedById | null {
  try {
    const byId: UpdatedById = new Map();
    for (const line of readFileSync(path, 'utf-8').split('\n')) {
      if (line.trim() === '') continue;
      const issue = JSON.parse(line) as {id?: unknown; updated_at?: unknown};
      const at = Date.parse(String(issue.updated_at));
      if (typeof issue.id !== 'string' || Number.isNaN(at)) return null;
      byId.set(issue.id, at);
    }
    return byId;
  } catch {
    return null;
  }
}

function readMainExport(path: string): UpdatedById | null {
  try {
    const stat = lstatSync(path);
    const stamp = `${stat.mtimeMs} ${stat.size} ${stat.ino}`;
    const known = exportsRead.get(path);
    if (known?.stamp === stamp) return known.byId;
    const byId = readExport(path);
    exportsRead.set(path, {byId, stamp});
    return byId;
  } catch {
    return null;
  }
}

/** True unless both read whole and main has every bead at least as new. */
function addsToMain(snapshot: string, mainExport: string): boolean {
  const main = readMainExport(mainExport);
  const mine = readExport(snapshot);
  if (main == null || mine == null) return true;
  return [...mine].some(([id, at]) => at > (main.get(id) ?? -Infinity));
}

/**
 * The beads files a removal copies first: everything ignored under `.beads/`
 * but br's snapshots (.br_history, 12.3 of 12.7 GB). Of those the newest and the
 * largest are copied when main does not already hold all of them, or when that
 * cannot be told. A file there that br did not name is no snapshot: copied.
 */
export function readBeadsFiles(
  root: string,
  beadsPaths: readonly string[],
  mainRoot: string,
): Measured<BeadsFile[]> {
  const files: BeadsFile[] = [];
  const history: FoundFile[] = [];
  let problem: string | null = null;
  const copyToo = ({bytes, rel}: FoundFile) => {
    try {
      if (!lstatSync(join(root, rel)).isFile()) {
        problem = `${rel} is not a regular file, so it cannot be copied`;
        return;
      }
      files.push({
        bytes,
        path: rel,
        sha256: DB_FILE.test(rel) ? sha256OfFile(join(root, rel)) : null,
      });
    } catch (error) {
      problem = `${rel}: ${messageOf(error)}`;
    }
  };
  for (const path of beadsPaths) {
    const listed = listFiles(root, withoutSlash(path));
    if (!listed.ok) return {error: `${path}: ${listed.error}`, ok: false};
    for (const file of listed.value) {
      if (isUnder(file.rel, HISTORY)) history.push(file);
      else copyToo(file);
    }
  }
  // Whether or not there is a database: one that broke is often why a person, or
  // br itself, went back to a snapshot (A9). Of each kind of file the newest, and
  // the largest, which can hold beads that the newest lost (R6).
  const kinds = new Map<string, FoundFile[]>();
  for (const file of history) {
    const [, kind, meta] = SNAPSHOT.exec(basename(file.rel)) ?? [];
    if (kind == null) copyToo(file);
    else if (meta == null) kinds.set(kind, [...(kinds.get(kind) ?? []), file]);
  }
  const main = join(mainRoot, '.beads', 'issues.jsonl');
  for (const all of kinds.values()) {
    const newest = all.reduce((a, b) =>
      basename(b.rel) > basename(a.rel) ? b : a,
    );
    const largest = all.reduce((a, b) => (b.bytes >= a.bytes ? b : a));
    for (const file of new Set([newest, largest])) {
      if (addsToMain(join(root, file.rel), main)) copyToo(file);
    }
  }
  if (problem != null) return {error: problem, ok: false};
  return {ok: true, value: files.sort((a, b) => (a.path < b.path ? -1 : 1))};
}
