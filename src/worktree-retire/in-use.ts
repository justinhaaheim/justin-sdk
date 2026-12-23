/**
 * C11, C12, C13 and the mount half of C10: is anything using the worktree, or
 * pointing into it? These read the whole Mac, so `readMachine` reads each fact
 * once for a plan of any size; `run` reads them again before each removal.
 */

import type {PsRunner} from '../claude-process';
import type {RegistryEntry} from '../claude-registry';
import type {Measured} from '../worktree-salvage/status';
import type {ProcessHandle} from './processes';

import {spawnSync} from 'child_process';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'fs';
import {basename, dirname, join, relative, resolve} from 'path';
import {z} from 'zod';

import {listProcessStats, makeProcessPs} from '../claude-process';
import {collapse, readRegistry, registryDir} from '../claude-registry';
import {isAbsent, listDir} from '../tree-walk';
import {commandText} from './command-text';
import {couldNotCheck, type Hold, hold} from './evidence-types';
import {ONLY_UNDER_ENV} from './interlock';
import {folded} from './names';
import {isInside, processesInside, readLsof} from './processes';

/** A file that may name a path, or a link to one, outside every worktree. */
export interface Pointer {
  /** A link's target, resolved; null for a text. */
  target: string | null;
  /** A file's whole text, `folded` (names.ts); null for a link. */
  text: string | null;
  where: string;
}

export interface MachineFacts {
  handles: Measured<ProcessHandle[]>;
  home: string;
  mounts: Measured<string[]>;
  /** This process and every process above it. */
  ownPids: ReadonlySet<number>;
  pointers: Measured<Pointer[]>;
  /** Start time by pid, of every process. */
  processes: Measured<ReadonlyMap<number, string>>;
  registry: Measured<RegistryEntry[]>;
  /** Every linked worktree of every repo in ~/Dev, real paths (K1). */
  worktrees: Measured<{name: string; path: string}[]>;
}

export interface MachineSeams {
  outside?: OutsideHome;
  readProcesses?: () => Measured<ProcessHandle[]>;
  runPs?: PsRunner;
  selfPid?: number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function realOrSame(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// ── What points into a worktree (C13) ────────────────────────────────────────

function linkPointer(path: string): Pointer {
  return {
    target: realOrSame(resolve(dirname(path), readlinkSync(path))),
    text: null,
    where: path,
  };
}

function textPointer(path: string): Pointer {
  // What is no UTF-8 in a binary plist reads as another sign, and the rest as it is.
  return {target: null, text: folded(readFileSync(path, 'utf-8')), where: path};
}

/** The folder itself when it is a link, and every link directly in it. */
function linksIn(folder: string): Pointer[] {
  if (isAbsent(folder)) return [];
  const own = lstatSync(folder).isSymbolicLink() ? [linkPointer(folder)] : [];
  return [
    ...own,
    ...readdirSync(folder, {withFileTypes: true})
      .filter((entry) => entry.isSymbolicLink())
      .map((entry) => linkPointer(join(folder, entry.name))),
  ];
}

/** `linksIn`, and the same for each folder in it, a linked one too. */
function linksTwoDeep(folder: string): Pointer[] {
  if (isAbsent(folder)) return [];
  return [
    ...linksIn(folder),
    ...readdirSync(folder)
      .map((name) => join(folder, name))
      .filter(
        (path) =>
          statSync(path, {throwIfNoEntry: false})?.isDirectory() === true,
      )
      .flatMap(linksIn),
  ];
}

/** One file: its text, and where it leads when it is a link. */
function fileAt(path: string): Pointer[] {
  if (isAbsent(path)) return [];
  const isLink = lstatSync(path).isSymbolicLink();
  return [...(isLink ? [linkPointer(path)] : []), textPointer(path)];
}

function textsIn(folder: string, name: RegExp): Pointer[] {
  if (isAbsent(folder)) return [];
  return readdirSync(folder, {recursive: true, withFileTypes: true})
    .filter((entry) => entry.isFile() && name.test(entry.name))
    .map((entry) => textPointer(join(entry.parentPath, entry.name)));
}

/** Only the MCP servers: the rest of ~/.claude.json lists every folder ever used. */
function mcpServers(path: string): Pointer[] {
  if (isAbsent(path)) return [];
  const config = JSON.parse(readFileSync(path, 'utf-8')) as {
    mcpServers?: unknown;
    projects?: Record<string, {mcpServers?: unknown}>;
  };
  const own = Object.values(config.projects ?? {}).map((p) => p.mcpServers);
  return [
    {
      target: null,
      text: folded(JSON.stringify([config.mcpServers ?? null, ...own])),
      where: `${path} (mcpServers)`,
    },
  ];
}

/** What may point into a worktree and is not below HOME. */
export interface OutsideHome {
  /** Folders of commands. */
  bins: readonly string[];
  /** This user's crontab; '' when there is none. */
  crontab: () => Measured<string>;
}

function readCrontab(): Measured<string> {
  const read = spawnSync('/usr/bin/crontab', ['-l'], {
    encoding: 'utf-8',
    env: {...process.env, LC_ALL: 'C'},
    timeout: 10_000,
  });
  if (read.status === 0) return {ok: true, value: read.stdout};
  return /\bno crontab for\b/u.test(read.stderr ?? '')
    ? {ok: true, value: ''}
    : {
        error: `crontab -l failed: ${read.error?.message ?? read.stderr.trim()}`,
        ok: false,
      };
}

/** Under the test interlock a seam alone gives any, so no test reads the real Mac. */
function outsideHome(): OutsideHome {
  return process.env[ONLY_UNDER_ENV] == null
    ? {bins: ['/opt/homebrew/bin', '/usr/local/bin'], crontab: readCrontab}
    : {bins: [], crontab: () => ({ok: true, value: ''})};
}

const CLAUDE_FOLDERS = [
  ...['agents', 'commands', 'hooks', 'output-styles', 'rules', 'skills'],
];
const DOT_FILES = [
  ...['.bash_profile', '.bashrc', '.config/git/config', '.gitconfig'],
  ...['.profile', '.zprofile', '.zshenv', '.zshrc'],
  // Where each marketplace was installed from; for the plugins, see pluginsAt.
  '.claude/plugins/known_marketplaces.json',
];

/** What Claude Code 2.1 writes there. */
const PluginsSchema = z.looseObject({
  plugins: z.record(
    z.string(),
    z.array(
      z.looseObject({
        installPath: z.string(),
        projectPath: z.string().optional(),
      }),
    ),
  ),
  version: z.literal(2),
});

/**
 * The list of installed plugins without each `projectPath` (M7). That is Claude
 * Code's note of where a plugin was turned on, and nothing is loaded from there. Every
 * other field counts: `installPath`, and `sourceProducerPath` too, the folder it was
 * made from. A file that does not parse, or has another shape, is read whole.
 */
function pluginsAt(path: string): Pointer[] {
  return fileAt(path).map((pointer) => {
    if (pointer.text == null) return pointer;
    try {
      const list = PluginsSchema.parse(JSON.parse(readFileSync(path, 'utf-8')));
      const plugins = Object.values(list.plugins)
        .flat()
        .map((plugin) => ({...plugin, projectPath: null}));
      return {...pointer, text: folded(JSON.stringify({...list, plugins}))};
    } catch {
      return pointer;
    }
  });
}

export function readPointers(
  home: string,
  outside: OutsideHome = outsideHome(),
): Measured<Pointer[]> {
  const crontab = outside.crontab();
  if (!crontab.ok) return crontab;
  try {
    return {
      ok: true,
      value: [
        ...textsIn(join(home, 'Library', 'LaunchAgents'), /\.plist$/u),
        ...linksIn(join(home, 'Library', 'LaunchAgents')),
        ...fileAt(join(home, '.claude', 'settings.json')),
        ...mcpServers(join(home, '.claude.json')),
        ...textsIn(join(home, '.hammerspoon'), /\.(?:lua|json)$/u),
        ...linksIn(join(home, '.hammerspoon')),
        ...linksIn(join(home, '.local', 'bin')),
        ...linksIn(join(home, 'bin')),
        ...linksIn(join(home, '.bun', 'bin')),
        ...linksIn(join(home, '.bun', 'install', 'global', 'node_modules')),
        ...linksIn(join(home, 'Applications')),
        ...CLAUDE_FOLDERS.flatMap((name) =>
          linksTwoDeep(join(home, '.claude', name)),
        ),
        ...DOT_FILES.flatMap((name) => fileAt(join(home, name))),
        ...pluginsAt(join(home, '.claude/plugins/installed_plugins.json')),
        ...outside.bins.flatMap(linksIn),
        {target: null, text: folded(crontab.value), where: 'the crontab'},
      ],
    };
  } catch (error) {
    return {error: messageOf(error), ok: false};
  }
}

/**
 * The repo's own pointers: its shared git config (a hooks path may name a
 * worktree), and each link in the main checkout. Its worktrees are left out.
 */
export function linksArgv(repoRoot: string): string[] {
  return [
    '/usr/bin/find',
    '-x',
    repoRoot,
    '(',
    ...['-path', join(repoRoot, '.claude', 'worktrees'), '-o'],
    ...['-name', '.git'],
    ')',
    ...['-prune', '-o', '-type', 'l', '-print0'],
  ];
}

export function readRepoPointers(
  repoRoot: string,
  commonDir: string,
  readAhead?: Measured<string>,
): Measured<Pointer[]> {
  const found = readAhead ?? commandText(linksArgv(repoRoot));
  if (!found.ok) return found;
  try {
    return {
      ok: true,
      value: [
        textPointer(join(commonDir, 'config')),
        // A worktree has no hooks of its own: all of them run these.
        ...linksIn(join(commonDir, 'hooks')),
        ...found.value
          .split('\0')
          .filter((path) => path !== '')
          .map(linkPointer),
      ],
    };
  } catch (error) {
    return {error: messageOf(error), ok: false};
  }
}

/** True when `text` has `path`, or something below it, and not a longer sibling. */
function names(text: string, path: string): boolean {
  for (
    let at = text.indexOf(path);
    at !== -1;
    at = text.indexOf(path, at + 1)
  ) {
    if (!/[\w.-]/u.test(text[at + path.length] ?? '')) return true;
  }
  return false;
}

/**
 * How a text names the worktree: `<repo>/.claude/worktrees/<name>`, and for one
 * outside its repo the path below the home folder. What stands before that can be
 * written in too many ways to list: `~`, a variable, `"$HOME"/Dev`, another case (L9).
 */
function writtenAs(root: string, repoRoot: string, home: string): string {
  if (isInside(root, repoRoot)) {
    return folded(join(basename(repoRoot), relative(repoRoot, root)));
  }
  return folded(isInside(root, home) ? relative(home, root) : root);
}

/**
 * C13. NOT READ, and said so in the help and on the page: files that the files here
 * load, and links in other repos.
 */
export function pointerHolds(
  machine: MachineFacts,
  repoPointers: Measured<Pointer[]>,
  root: string,
  repoRoot: string,
): Hold[] {
  const holds: Hold[] = [];
  const path = writtenAs(root, repoRoot, machine.home);
  for (const read of [machine.pointers, repoPointers]) {
    if (!read.ok) {
      holds.push(couldNotCheck('C13', read.error));
      continue;
    }
    for (const pointer of read.value) {
      const {target, text} = pointer;
      const points =
        (target != null && isInside(target, root)) ||
        (text != null && names(text, path));
      if (points) holds.push(hold('C13', `${pointer.where} points into it`));
    }
  }
  return holds;
}

// ── The whole Mac, once ──────────────────────────────────────────────────────

/** Folders something is mounted on, from `mount` (`<what> on <folder> (<options>)`). */
export function parseMounts(text: string): Measured<string[]> {
  const mounts: string[] = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const match = / on (\/.*) \([^()]*\)$/u.exec(line);
    if (match?.[1] == null) {
      return {error: `unreadable mount line: ${line}`, ok: false};
    }
    mounts.push(match[1]);
  }
  return mounts.length === 0
    ? {error: '`mount` listed nothing', ok: false}
    : {ok: true, value: mounts};
}

function readProcessTable(
  run: PsRunner,
  selfPid: number,
): Measured<ReadonlyMap<number, string>> {
  const table = listProcessStats(run, selfPid);
  if (table.kind === 'failed') return {error: table.why, ok: false};
  // `ps -ax` always lists launchd. Without it the list is not the whole Mac's,
  // and a live process missing from it would read as dead.
  if (!table.byPid.has(1)) {
    return {error: 'ps did not list pid 1, so it does not see all', ok: false};
  }
  return {
    ok: true,
    value: new Map([...table.byPid].map(([pid, at]) => [pid, at.startedAt])),
  };
}

/** This process and every process above it. */
function ownAncestors(
  handles: readonly ProcessHandle[],
  selfPid: number,
): Set<number> {
  const parents = new Map(handles.map((h) => [h.pid, h.ppid]));
  const own = new Set<number>();
  let pid: number | undefined = selfPid;
  while (pid != null && !own.has(pid)) {
    own.add(pid);
    pid = parents.get(pid);
  }
  return own;
}

/**
 * The linked worktrees of every repo in ~/Dev, from git's private folder for each:
 * one of them can lie inside a worktree of another repo, also when its .git file is
 * gone. One whose private folder has no `gitdir` is no worktree to git either.
 */
export function readWorktreesInDev(home: string): MachineFacts['worktrees'] {
  const dev = join(home, 'Dev');
  const repos = listDir(dev);
  if (repos.kind === 'missing') return {ok: true, value: []};
  if (repos.kind === 'failed') return {error: repos.reason, ok: false};
  const found: {name: string; path: string}[] = [];
  for (const repo of repos.entries.filter((entry) => entry.isDirectory())) {
    const admin = join(dev, repo.name, '.git', 'worktrees');
    const listed = listDir(admin);
    if (listed.kind === 'missing') continue;
    if (listed.kind === 'failed') return {error: listed.reason, ok: false};
    for (const {name: id} of listed.entries) {
      const file = join(admin, id, 'gitdir');
      try {
        const link = readFileSync(file, 'utf-8').trim();
        const path = realOrSame(dirname(resolve(dirname(file), link)));
        found.push({name: `${repo.name}/${basename(path)}`, path});
      } catch (error) {
        const {code} = error as {code?: unknown};
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          return {error: `${file}: ${messageOf(error)}`, ok: false};
        }
      }
    }
  }
  return {ok: true, value: found};
}

export function readMachine(
  env: Record<string, string | undefined>,
  home: string,
  seams: MachineSeams = {},
): MachineFacts {
  const selfPid = seams.selfPid ?? process.pid;
  const registry = readRegistry(registryDir({...env, HOME: home}));
  const mounts = commandText(['/sbin/mount']);
  const handles = (seams.readProcesses ?? (() => readLsof()))();
  return {
    handles,
    home: realOrSame(home),
    mounts: mounts.ok ? parseMounts(mounts.value) : mounts,
    ownPids: ownAncestors(handles.ok ? handles.value : [], selfPid),
    pointers: readPointers(home, seams.outside),
    processes: readProcessTable(seams.runPs ?? makeProcessPs(), selfPid),
    registry:
      registry.kind === 'unreadable'
        ? {error: registry.reason, ok: false}
        : registry.problems.length > 0
          ? {
              error: `Claude Code's session registry: ${registry.problems.join('; ')}`,
              ok: false,
            }
          : {ok: true, value: registry.entries},
    worktrees: readWorktreesInDev(home),
  };
}

export function mountHolds(machine: MachineFacts, root: string): Hold[] {
  if (!machine.mounts.ok) return [couldNotCheck('C10', machine.mounts.error)];
  return machine.mounts.value
    .filter((folder) => isInside(folder, root))
    .map((folder) => hold('C10', `something is mounted at ${folder}`));
}

// ── C11 ──────────────────────────────────────────────────────────────────────

const CC_WRITES = /(?:^|\/)\.claude\/\.cc-writes(?:\/|$)/u;

function isFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** True when `.claude/.cc-writes` is all the process has open inside. */
function keptOnlyWrites(
  handles: readonly ProcessHandle[],
  root: string,
): boolean {
  return handles.every(
    (h) => h.fd !== 'cwd' && CC_WRITES.test(h.path.slice(root.length)),
  );
}

/** True only when the registry has this live process, with a folder that is not inside. */
function worksElsewhere(
  machine: MachineFacts,
  pid: number,
  root: string,
): boolean {
  if (!machine.registry.ok || !machine.processes.ok) return false;
  if (!machine.processes.value.has(pid)) return false;
  const entries = machine.registry.value.filter((entry) => entry.pid === pid);
  return (
    entries.length > 0 &&
    entries.every(({cwd}) => cwd != null && !isInside(realOrSame(cwd), root))
  );
}

/**
 * Processes with a cwd or an open file inside. Two are not "use": watchman when
 * it only watches folders, and the Claude Code process this command runs under
 * when all it kept is `.claude/.cc-writes`, which it holds after leaving a
 * worktree. ANOTHER Claude process that kept only that is `parked` when the
 * session registry has it live with its folder elsewhere: whether it holds then
 * depends on how long the worktree has been idle, which evidence.ts reads (F2).
 * With no such registry entry it holds.
 */
export function processHolds(
  machine: MachineFacts,
  root: string,
): {holds: Hold[]; parked: string[]} {
  if (!machine.handles.ok) {
    return {holds: [couldNotCheck('C11', machine.handles.error)], parked: []};
  }
  const inside = machine.handles.value.filter((h) => isInside(h.path, root));
  const byPid = Map.groupBy(inside, (handle) => handle.pid);
  const using = [...byPid.values()].filter((handles) => {
    const [first] = handles;
    if (first == null) return false;
    if (first.command === 'watchman') {
      return !handles.every((h) => isFolder(h.path));
    }
    return !(machine.ownPids.has(first.pid) && keptOnlyWrites(handles, root));
  });
  const parked = using.filter(
    ([first, ...others]) =>
      first != null &&
      keptOnlyWrites([first, ...others], root) &&
      worksElsewhere(machine, first.pid, root),
  );
  return {
    holds: processesInside(
      using.filter((handles) => !parked.includes(handles)).flat(),
      root,
    ).map((line) => hold('C11', `in use: ${line}`)),
    parked: processesInside(parked.flat(), root),
  };
}

// ── C12 ──────────────────────────────────────────────────────────────────────

export type LockState =
  | {detail: string; kind: 'held'}
  | {detail: string; kind: 'stale'}
  | {kind: 'none'};

const CLAUDE_LOCK = /^claude (?:session|agent) .+ \(pid (\d+) start (.+)\)$/u;

/**
 * What a lock means. Claude Code locks a worktree with its pid and start time
 * (UTC); a subagent's lock carries its PARENT's pid, and is the only sign that
 * the subagent works there. A lock is stale ONLY when a trusted listing has no
 * process with that pid. A pid that exists with another start time is held too:
 * on 2026-12-22 a probe called live locks dead over one extra space.
 */
export function lockState(
  reason: string | null,
  processes: Measured<ReadonlyMap<number, string>>,
): LockState {
  if (reason == null) return {kind: 'none'};
  const shown = reason === '' ? 'locked, with no reason given' : reason;
  const match = CLAUDE_LOCK.exec(reason);
  if (match?.[1] == null || match[2] == null) {
    return {detail: `git has it locked: ${shown}`, kind: 'held'};
  }
  if (!processes.ok) {
    return {
      detail: `git has it locked, and whether that process lives is unknown: ${shown}: ${processes.error}`,
      kind: 'held',
    };
  }
  const startedAt = processes.value.get(Number(match[1]));
  if (startedAt == null) return {detail: shown, kind: 'stale'};
  return {
    detail:
      startedAt === collapse(match[2])
        ? `a live Claude process has it locked: ${shown}`
        : `git has it locked, and a process with that pid exists (started ${startedAt}): ${shown}`,
    kind: 'held',
  };
}

/** C12: live sessions whose folder is inside, and the lock. */
export function sessionHolds(
  machine: MachineFacts,
  root: string,
  lock: LockState,
): Hold[] {
  const holds: Hold[] = [];
  if (lock.kind === 'held') holds.push(hold('C12', lock.detail));
  if (!machine.processes.ok) {
    holds.push(couldNotCheck('C12', machine.processes.error));
  }
  if (!machine.registry.ok) {
    holds.push(couldNotCheck('C12', machine.registry.error));
  }
  if (!machine.processes.ok || !machine.registry.ok) return holds;
  for (const entry of machine.registry.value) {
    if (!machine.processes.value.has(entry.pid)) continue;
    if (entry.cwd == null) {
      holds.push(
        hold(
          'C12',
          `a live Claude session (pid ${entry.pid}) does not say which folder it works in`,
        ),
      );
    } else if (isInside(realOrSame(entry.cwd), root)) {
      holds.push(
        hold('C12', `a live Claude session (pid ${entry.pid}) works in it`),
      );
    }
  }
  return holds;
}
