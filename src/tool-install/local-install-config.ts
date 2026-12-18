/**
 * `componentConfig["local-install"]`: how a tool repo says it is installed
 * (home-base-5igc3.100 D3), read from that repo's own justin-sdk.config.json.
 *
 *   "local-install": {
 *     "name": "ynab-mcp-deluxe",                       // optional: the repo name from origin
 *     "branch": "main",                                // optional, default "main"
 *     "setup": [["bun", "install", "--frozen-lockfile"]], // optional: argv lists, run in order
 *     "check": [["bun", "run", "smoke:mcp"]]           // optional: argv lists, run after setup
 *   }
 *
 * The block is read twice by `tool install`: from the dev repo's working tree,
 * for the name and branch (which folder, which branch), and again from the
 * commit being installed, whose own setup and check run (D3). `tool upgrade`
 * reads it only from the new commit. A repo without the block is refused,
 * with the block to add: nothing is guessed.
 *
 * Read by hand, like mac-build-config.ts, and only this block: a problem
 * elsewhere in the file must not stop an install. The block itself is checked
 * with zod and STRICTLY: an unknown key (a typo such as "setpu") is refused,
 * because a misspelt setup would otherwise install a copy that was never set
 * up. sdk-config.ts documents the same keys as a loose object for
 * `justin-sdk config schema`, built from the same `LOCAL_INSTALL_SHAPE`.
 *
 * Every value is restricted because each lands somewhere a stray character
 * changes meaning: the name is a folder under the data folder (so `..` or a
 * `/` could reach outside it), and the branch is a git argument.
 */

import {readFileSync} from 'fs';
import {join} from 'path';
import {z} from 'zod';

export const LOCAL_INSTALL_CONFIG_KEY = 'local-install';

/** D3: the branch an install follows when the block names none. */
export const LOCAL_INSTALL_DEFAULT_BRANCH = 'main';

export const SDK_CONFIG_FILE = 'justin-sdk.config.json';

/**
 * A safe folder name: letters, digits, `.`, `_`, `-`, starting with a letter
 * or digit (so never `.`, `..` or a hidden folder).
 */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/**
 * A plain branch name. Starts with a letter or digit (never `-`, so it cannot
 * be read as a git option); no `..`, `//`, `@{`, trailing `/`, `.` or `.lock`.
 */
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u;

export function isSafeInstallName(name: string): boolean {
  return NAME_PATTERN.test(name) && name.length <= 100;
}

export function isSafeBranchName(branch: string): boolean {
  return (
    BRANCH_PATTERN.test(branch) &&
    !branch.includes('..') &&
    !branch.includes('//') &&
    !branch.endsWith('/') &&
    !branch.endsWith('.') &&
    !branch.endsWith('.lock')
  );
}

/**
 * The default name (D3): the last path part of the origin URL, without
 * `.git`. `git@github.com:me/tool.git`, `https://github.com/me/tool` and
 * `/tmp/x/tool.git` all give "tool". Null when nothing usable is left.
 */
export function nameFromRemoteUrl(url: string): string | null {
  const trimmed = url.trim().replace(/[/\\]+$/u, '');
  const last = trimmed.split(/[/:\\]/u).pop() ?? '';
  const name = last.endsWith('.git') ? last.slice(0, -4) : last;
  return isSafeInstallName(name) ? name : null;
}

const ARGV_LIST = z.array(z.array(z.string()).min(1));

/** The keys, once: strict for reading, loose for `config schema` (sdk-config.ts). */
export const LOCAL_INSTALL_SHAPE = {
  branch: z
    .string()
    .optional()
    .describe(
      'The branch the install follows: `tool install` clones origin/<branch>, and `tool upgrade` brings the install to it. Default "main". A plain branch name.',
    ),
  check: ARGV_LIST.optional().describe(
    'Commands run in the new copy after setup, each an argv list such as ["bun", "run", "smoke:mcp"]. Any that exits non-zero stops the install before the swap: the installed copy is unchanged. Run with the caller\'s environment and terminal, so a check may wait on Touch ID. Absent: no check.',
  ),
  name: z
    .string()
    .optional()
    .describe(
      'The install\'s folder name under the data folder: `<data>/<name>/current`. Letters, digits, ".", "_" and "-", starting with a letter or digit. Absent: the repository name from the origin URL (its last path part, without .git).',
    ),
  setup: ARGV_LIST.optional().describe(
    'Commands run in the new copy before the check, in order, each an argv list such as ["bun", "install", "--frozen-lockfile"]. Run with the caller\'s environment and terminal. Absent: no setup.',
  ),
} as const;

const STRICT_SCHEMA = z.strictObject(LOCAL_INSTALL_SHAPE);

/** The block, checked, with its defaults filled in. */
export interface LocalInstallBlock {
  branch: string;
  check: string[][];
  /** Null when the block names none: the caller derives it from the remote. */
  name: string | null;
  setup: string[][];
}

/**
 * Four outcomes (rule 7): no block, a usable block, a block that is wrong,
 * and a file that could not be read. None of the failures reads as absent.
 */
export type LocalInstallConfigRead =
  | {block: LocalInstallBlock; source: string; status: 'ok'}
  | {reason: string; source: string; status: 'invalid'}
  | {reason: string; source: string; status: 'unreadable'}
  | {source: string; status: 'absent'};

/** The block to add, for every refusal that names it. */
export const LOCAL_INSTALL_EXAMPLE = `"componentConfig": {
  "${LOCAL_INSTALL_CONFIG_KEY}": {
    "branch": "main",
    "setup": [["bun", "install", "--frozen-lockfile"]],
    "check": [["bun", "run", "smoke"]]
  }
}`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Check the block of a config file's text. `source` names it in messages. */
export function parseLocalInstallConfig(
  text: string,
  source: string,
): LocalInstallConfigRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      reason: `not valid JSON: ${errorText(error)}`,
      source,
      status: 'unreadable',
    };
  }
  if (!isRecord(parsed)) {
    return {reason: 'not a JSON object', source, status: 'unreadable'};
  }
  const componentConfig = parsed.componentConfig;
  if (componentConfig == null) return {source, status: 'absent'};
  if (!isRecord(componentConfig)) {
    return {
      reason: '"componentConfig" is not an object',
      source,
      status: 'invalid',
    };
  }
  const raw = componentConfig[LOCAL_INSTALL_CONFIG_KEY];
  if (raw == null) return {source, status: 'absent'};
  const result = STRICT_SCHEMA.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const where = [LOCAL_INSTALL_CONFIG_KEY, ...issue.path.map(String)].join(
        '.',
      );
      return `${where}: ${issue.message}`;
    });
    return {reason: issues.join('; '), source, status: 'invalid'};
  }
  const block = result.data;
  const problems: string[] = [];
  if (block.name != null && !isSafeInstallName(block.name)) {
    problems.push(
      `"name" is ${JSON.stringify(block.name)}: use letters, digits, ".", "_" and "-", starting with a letter or digit`,
    );
  }
  const branch = block.branch ?? LOCAL_INSTALL_DEFAULT_BRANCH;
  if (!isSafeBranchName(branch)) {
    problems.push(
      `"branch" is ${JSON.stringify(branch)}, not a plain branch name`,
    );
  }
  for (const key of ['setup', 'check'] as const) {
    (block[key] ?? []).forEach((argv, index) => {
      if ((argv[0] ?? '').trim() === '') {
        problems.push(`"${key}[${index}]" starts with an empty command`);
      }
    });
  }
  if (problems.length > 0) {
    return {reason: problems.join('; '), source, status: 'invalid'};
  }
  return {
    block: {
      branch,
      check: block.check ?? [],
      name: block.name ?? null,
      setup: block.setup ?? [],
    },
    source,
    status: 'ok',
  };
}

/** Read and check the block in `<repoRoot>/justin-sdk.config.json`. Never throws. */
export function readLocalInstallConfig(
  repoRoot: string,
): LocalInstallConfigRead {
  const path = join(repoRoot, SDK_CONFIG_FILE);
  let text: string;
  try {
    text = readFileSync(path, 'utf-8');
  } catch (error) {
    if ((error as {code?: unknown}).code === 'ENOENT') {
      return {source: path, status: 'absent'};
    }
    return {reason: errorText(error), source: path, status: 'unreadable'};
  }
  return parseLocalInstallConfig(text, path);
}

/** The name an install uses: the block's, else the remote's last path part. */
export function resolveInstallName(
  block: LocalInstallBlock,
  remoteUrl: string,
): {error: string; name: null} | {name: string} {
  if (block.name != null) return {name: block.name};
  const derived = nameFromRemoteUrl(remoteUrl);
  if (derived == null) {
    return {
      error: `no "name" in the ${LOCAL_INSTALL_CONFIG_KEY} block, and none can be taken from the remote ${remoteUrl}: add "name"`,
      name: null,
    };
  }
  return {name: derived};
}
