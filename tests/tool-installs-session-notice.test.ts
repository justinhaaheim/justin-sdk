/**
 * The first-prompt installs section (home-base-5igc3.100 D9, dispatch
 * home-base-5igc3.100.4), as narrowed by the fix round home-base-5igc3.100.7
 * (F3): one line per install this repo's `.mcp.json` runs when (a) it is
 * behind, (b) it was behind as of its last good check, (c) something is
 * structurally wrong, or (d) it has had no successful check for 24 hours or
 * more. Every other state is quiet on purpose; vitals and the tool-fetch chore
 * report those.
 *
 * Every fixture is under $TMPDIR: XDG_DATA_HOME holds the installs (built by
 * hand: a `.git/HEAD` naming a commit and a `.installed.json`, which is all
 * the reader looks at), XDG_STATE_HOME holds the records, XDG_CONFIG_HOME the
 * user config, and a project folder holds the `.mcp.json`. Nothing reads or
 * writes the real ~/.local/share, ~/.local/state or ~/.config.
 *
 * NEGATIVE CONTROLS: `bun run test:tool-installs-session-notice:controls`
 * (scripts/tool-installs-session-notice-controls.ts) breaks each rule in
 * session-notice.ts, requires the test tagged [NC-…] that guards it to fail,
 * and restores the file. Dispatch .4's two hand-run controls ("current prints
 * nothing", "unknown is never silent") are retired with the rule they
 * guarded: unknown is now quiet in the cases listed above.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {mkdirSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

import {composeRepoState} from '../src/first-prompt';
import {
  composeToolInstallsSection,
  installsNamedIn,
  type ToolInstallsSectionOptions,
  UNCHECKED_SPEAKS_AFTER_MS,
} from '../src/tool-install/session-notice';
import {
  type InstallsWithStatus,
  listInstallsWithStatus,
  type ToolInstallRecord,
  writeToolInstallRecord,
} from '../src/tool-install/tool-installs';
import {createSandbox, type Sandbox} from './sandbox';

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

const NOW = new Date('2026-12-18T12:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms);
}

interface Rig {
  config: string;
  data: string;
  env: Record<string, string>;
  project: string;
  recordDir: string;
  root: string;
}

function rig(): Rig {
  const sandbox = createSandbox();
  sandboxes.push(sandbox);
  const root = sandbox.path;
  const r: Rig = {
    config: join(root, 'config'),
    data: join(root, 'data'),
    env: {
      HOME: join(root, 'home'),
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_DATA_HOME: join(root, 'data'),
      XDG_STATE_HOME: join(root, 'state'),
    },
    project: join(root, 'project'),
    recordDir: join(root, 'state', 'justin-sdk', 'tool-installs'),
    root,
  };
  mkdirSync(r.project, {recursive: true});
  mkdirSync(r.data, {recursive: true});
  return r;
}

/**
 * An install as the reader sees one: `.git/HEAD` naming `head`, and a marker.
 * Installed 36 hours before NOW unless `installedAt` says otherwise.
 */
function install(
  r: Rig,
  name: string,
  options: {head?: string; installedAt?: Date} = {},
): string {
  const head = options.head ?? SHA_A;
  const current = join(r.data, name, 'current');
  mkdirSync(join(current, '.git'), {recursive: true});
  writeFileSync(join(current, '.git', 'HEAD'), `${head}\n`);
  writeFileSync(
    join(current, '.installed.json'),
    JSON.stringify({
      installedAt: (
        options.installedAt ?? new Date('2026-12-17T00:00:00.000Z')
      ).toISOString(),
      sha: head,
    }),
  );
  return current;
}

/** A successful check of HEAD SHA_A, half an hour before NOW by default. */
function checked(
  name: string,
  fields: {
    behind: number;
    behindSince?: string | null;
    checkedAt?: Date;
    headSha?: string;
  },
): ToolInstallRecord {
  return {
    ahead: 0,
    behind: fields.behind,
    behindSince: fields.behind > 0 ? (fields.behindSince ?? null) : null,
    checkedAt: (fields.checkedAt ?? ago(HOUR / 2)).toISOString(),
    dirty: false,
    headSha: fields.headSha ?? SHA_A,
    name,
    remoteSha: SHA_B,
    result: 'checked',
    version: 1,
  };
}

/** A fetch that failed, half an hour before NOW by default. */
function failed(
  name: string,
  fields: {
    behindSince: string | null;
    checkedAt?: Date;
    headSha?: string | null;
  },
): ToolInstallRecord {
  return {
    behindSince: fields.behindSince,
    checkedAt: (fields.checkedAt ?? ago(HOUR / 2)).toISOString(),
    error: 'git fetch failed: could not resolve host github.com',
    headSha: fields.headSha === undefined ? SHA_A : fields.headSha,
    name,
    result: 'failed',
    version: 1,
  };
}

function record(r: Rig, value: ToolInstallRecord): void {
  const written = writeToolInstallRecord(r.recordDir, value);
  if (written.kind !== 'written') throw new Error(written.error);
}

/** The `.mcp.json` ynab's install is run from (the life repo's shape). */
function mcpRunning(r: Rig, ...names: string[]): void {
  const mcpServers = Object.fromEntries(
    names.map((name) => [
      name,
      {
        args: ['run', '--cwd', join(r.data, name, 'current'), 'start'],
        command: 'bun',
      },
    ]),
  );
  writeFileSync(
    join(r.project, '.mcp.json'),
    JSON.stringify({mcpServers}, null, 2),
  );
}

function section(r: Rig, options: ToolInstallsSectionOptions = {}): string {
  return composeToolInstallsSection(r.project, {
    env: r.env,
    now: NOW,
    timeZone: 'UTC',
    ...options,
  });
}

describe('(a) behind', () => {
  test('behind: one line naming the install, the count, since when and the upgrade command', () => {
    const r = rig();
    install(r, 'ynab-mcp-deluxe');
    record(
      r,
      checked('ynab-mcp-deluxe', {
        behind: 3,
        behindSince: '2026-12-17T03:10:00.000Z',
      }),
    );
    mcpRunning(r, 'ynab-mcp-deluxe');
    expect(section(r)).toBe(
      "⚠️ Tool install ynab-mcp-deluxe, which this repo's .mcp.json runs, is 3 commits behind its remote since 2026-12-17 03:10: run `justin-sdk tool upgrade ynab-mcp-deluxe`.",
    );
  });

  test('behind for under a minute still gets the line (any age, D9)', () => {
    const r = rig();
    install(r, 'tool');
    record(
      r,
      checked('tool', {
        behind: 1,
        behindSince: ago(30_000).toISOString(),
      }),
    );
    mcpRunning(r, 'tool');
    expect(section(r)).toContain('is 1 commit behind its remote since');
  });

  test('a current install prints nothing', () => {
    const r = rig();
    install(r, 'tool');
    record(r, checked('tool', {behind: 0}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('only the behind install of two gets a line', () => {
    const r = rig();
    install(r, 'fresh');
    install(r, 'stale-one');
    record(r, checked('fresh', {behind: 0}));
    record(
      r,
      checked('stale-one', {
        behind: 2,
        behindSince: '2026-12-18T09:00:00.000Z',
      }),
    );
    mcpRunning(r, 'fresh', 'stale-one');
    const lines = section(r).split('\n\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Tool install stale-one,');
    expect(section(r)).not.toContain('fresh');
  });
});

describe('(b) behind as of the last good check of this HEAD', () => {
  test('[NC-b-stale] a stale record of this HEAD that said behind: the line says "as of" that check', () => {
    const r = rig();
    install(r, 'tool');
    record(
      r,
      checked('tool', {
        behind: 3,
        behindSince: '2026-12-17T03:10:00.000Z',
        checkedAt: ago(5 * HOUR),
      }),
    );
    mcpRunning(r, 'tool');
    expect(section(r)).toBe(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, was 3 commits behind its remote since 2026-12-17 03:10, as of its last check at 2026-12-18 07:00: run `justin-sdk tool upgrade tool`.",
    );
  });

  test('whatever its age: a 30-hour-old behind record still says behind as of that check', () => {
    const r = rig();
    install(r, 'tool');
    record(
      r,
      checked('tool', {
        behind: 1,
        behindSince: '2026-12-17T03:10:00.000Z',
        checkedAt: ago(30 * HOUR),
      }),
    );
    mcpRunning(r, 'tool');
    expect(section(r)).toBe(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, was 1 commit behind its remote since 2026-12-17 03:10, as of its last check at 2026-12-17 06:00: run `justin-sdk tool upgrade tool`.",
    );
  });

  test('[NC-b-failed] a failed fetch whose record carries behindSince for this HEAD: behind as of the last good check, and why the check failed', () => {
    const r = rig();
    install(r, 'tool');
    record(r, failed('tool', {behindSince: '2026-12-17T03:10:00.000Z'}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, was behind its remote since 2026-12-17 03:10, as of its last good check; the check at 2026-12-18 11:30 failed (git fetch failed: could not resolve host github.com): run `justin-sdk tool upgrade tool`.",
    );
  });

  test('a failed record with behindSince for ANOTHER HEAD is quiet (HEAD moved)', () => {
    const r = rig();
    install(r, 'tool', {head: SHA_C});
    record(r, failed('tool', {behindSince: '2026-12-17T03:10:00.000Z'}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });
});

describe('(c) a structural problem always speaks', () => {
  test('a broken install (a clone without .installed.json)', () => {
    const r = rig();
    const current = join(r.data, 'tool', 'current');
    mkdirSync(join(current, '.git'), {recursive: true});
    mcpRunning(r, 'tool');
    expect(section(r)).toContain(
      "Tool install tool, which this repo's .mcp.json runs, could not be checked: broken install: .installed.json is missing",
    );
  });

  test('an install folder that could not be examined', () => {
    const r = rig();
    mcpRunning(r, 'tool');
    const text = section(r, {
      list: ({paths}): InstallsWithStatus => ({
        dataDir: paths.dataDir,
        installs: [
          {
            currentDir: join(paths.dataDir, 'tool', 'current'),
            error: 'EACCES: permission denied',
            kind: 'unreadable',
            name: 'tool',
            status: {
              kind: 'unknown',
              why: 'could not tell whether it is an install: EACCES: permission denied',
            },
          },
        ],
        kind: 'listed',
        recordDir: paths.recordDir,
      }),
    });
    expect(text).toBe(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, could not be checked: could not tell whether it is an install: EACCES: permission denied.",
    );
  });

  test('[NC-c-record] a record that cannot be read', () => {
    const r = rig();
    install(r, 'tool');
    mkdirSync(r.recordDir, {recursive: true});
    writeFileSync(join(r.recordDir, 'tool.json'), '{not json');
    mcpRunning(r, 'tool');
    expect(section(r)).toStartWith(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, could not be checked: its record at ",
    );
    expect(section(r)).toContain('cannot be read: not JSON');
  });

  test('a record for another name', () => {
    const r = rig();
    install(r, 'tool');
    mkdirSync(r.recordDir, {recursive: true});
    writeFileSync(
      join(r.recordDir, 'tool.json'),
      JSON.stringify(checked('other', {behind: 0})),
    );
    mcpRunning(r, 'tool');
    expect(section(r)).toContain('is for "other", not "tool"');
  });

  test('[NC-c-head] a HEAD this reader cannot resolve, even with a fresh up-to-date record', () => {
    const r = rig();
    const current = install(r, 'tool');
    writeFileSync(join(current, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    record(r, checked('tool', {behind: 0}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, could not be checked: HEAD could not be read: refs/heads/main is neither a ref file nor in packed-refs (an unborn branch, or ref storage other than files).",
    );
  });

  test('the installs folder cannot be listed: one line naming it', () => {
    const r = rig();
    mcpRunning(r, 'tool');
    const text = section(r, {
      list: ({paths}): InstallsWithStatus => ({
        dataDir: paths.dataDir,
        error: 'EACCES: permission denied',
        kind: 'unreadable',
        recordDir: paths.recordDir,
      }),
    });
    expect(text).toContain("this repo's .mcp.json runs tool, but");
    expect(text).toContain('EACCES: permission denied');
  });

  test('a named folder that does not exist: the server will not start', () => {
    const r = rig();
    mcpRunning(r, 'gone');
    expect(section(r)).toBe(
      `⚠️ This repo's .mcp.json runs ${join(r.data, 'gone', 'current')}, which does not exist: there is no tool install there, so that MCP server will not start.`,
    );
  });

  test('a named folder that is not an install (no .git): cannot be checked', () => {
    const r = rig();
    mkdirSync(join(r.data, 'plain', 'current'), {recursive: true});
    mcpRunning(r, 'plain');
    expect(section(r)).toBe(
      `⚠️ This repo's .mcp.json runs ${join(r.data, 'plain', 'current')}, which is not a tool install (no .git or no .installed.json, or a symlink), so whether it is behind its remote cannot be checked.`,
    );
  });
});

describe('(d) no successful check for 24 hours or more', () => {
  test('the line is 24 hours', () => {
    expect(UNCHECKED_SPEAKS_AFTER_MS).toBe(24 * HOUR);
  });

  test('[NC-d-24h] an up-to-date record exactly 24 hours old speaks, with its age', () => {
    const r = rig();
    install(r, 'tool');
    record(r, checked('tool', {behind: 0, checkedAt: ago(24 * HOUR)}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, could not be checked: the last check is 24 hours old (more than 3 hours is not trusted); the hourly fetch may not be running.",
    );
  });

  test('[NC-d-under] an up-to-date record 23 hours 59 minutes old is quiet', () => {
    const r = rig();
    install(r, 'tool');
    record(r, checked('tool', {behind: 0, checkedAt: ago(24 * HOUR - MINUTE)}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('[NC-d-never] no record, installed 24 hours ago: never checked speaks', () => {
    const r = rig();
    install(r, 'tool', {installedAt: ago(24 * HOUR)});
    mcpRunning(r, 'tool');
    const text = section(r);
    expect(text).toStartWith(
      "⚠️ Tool install tool, which this repo's .mcp.json runs, could not be checked: never checked: there is no record at ",
    );
    expect(text).toContain('`justin-sdk tool fetch tool`');
  });

  test('[NC-d-new] no record, installed 23 hours 59 minutes ago: a new install not checked yet is quiet', () => {
    const r = rig();
    install(r, 'tool', {installedAt: ago(24 * HOUR - MINUTE)});
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('a HEAD that moved under a 25-hour-old record speaks: the time decides, not the HEAD', () => {
    const r = rig();
    install(r, 'tool', {head: SHA_C});
    record(r, checked('tool', {behind: 0, checkedAt: ago(25 * HOUR)}));
    mcpRunning(r, 'tool');
    expect(section(r)).toContain(
      'could not be checked: the last check is 25 hours old',
    );
  });
});

describe('quiet on purpose: vitals and the tool-fetch chore report these', () => {
  test('[NC-quiet-stale] a stale record under 24 hours that said up to date (the Mac slept through the :57 tick)', () => {
    const r = rig();
    install(r, 'tool');
    record(r, checked('tool', {behind: 0, checkedAt: ago(9 * HOUR)}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('a failed fetch whose record carries no behindSince', () => {
    const r = rig();
    install(r, 'tool');
    record(r, failed('tool', {behindSince: null}));
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('a failed fetch that could not read HEAD (headSha null), however old', () => {
    const r = rig();
    install(r, 'tool');
    record(
      r,
      failed('tool', {
        behindSince: '2026-12-17T03:10:00.000Z',
        checkedAt: ago(30 * HOUR),
        headSha: null,
      }),
    );
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('a HEAD that moved since a fresh check (a pull by hand: measured within the hour)', () => {
    const r = rig();
    install(r, 'tool', {head: SHA_C});
    record(
      r,
      checked('tool', {
        behind: 2,
        behindSince: '2026-12-18T09:00:00.000Z',
      }),
    );
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('a record dated in the future that says up to date', () => {
    const r = rig();
    install(r, 'tool');
    record(
      r,
      checked('tool', {
        behind: 0,
        checkedAt: new Date(NOW.getTime() + 2 * HOUR),
      }),
    );
    mcpRunning(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('a quiet install beside one that speaks: only the speaking one has a line', () => {
    const r = rig();
    install(r, 'asleep');
    install(r, 'behind-tool');
    record(r, checked('asleep', {behind: 0, checkedAt: ago(9 * HOUR)}));
    record(
      r,
      checked('behind-tool', {
        behind: 2,
        behindSince: '2026-12-18T09:00:00.000Z',
      }),
    );
    mcpRunning(r, 'asleep', 'behind-tool');
    const text = section(r);
    expect(text.split('\n\n')).toHaveLength(1);
    expect(text).toContain('Tool install behind-tool,');
    expect(text).not.toContain('asleep');
  });
});

describe('nothing to say', () => {
  test('no .mcp.json: no section', () => {
    const r = rig();
    install(r, 'tool');
    expect(section(r)).toBe('');
  });

  test('a .mcp.json that is not JSON: no section', () => {
    const r = rig();
    install(r, 'tool');
    writeFileSync(join(r.project, '.mcp.json'), '{"mcpServers": {');
    expect(section(r)).toBe('');
  });

  test('a .mcp.json that names no install: no section, and the installs folder is never listed', () => {
    const r = rig();
    install(r, 'tool');
    writeFileSync(
      join(r.project, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          other: {args: ['mcp'], command: '/Users/someone/.local/bin/thing'},
          // Under <data> but not a `current` path.
          side: {args: [join(r.data, 'tool', 'releases', 'v1')], command: 'x'},
        },
      }),
    );
    let listed = 0;
    expect(
      section(r, {
        list: (input) => {
          listed += 1;
          return listInstallsWithStatus(input);
        },
      }),
    ).toBe('');
    expect(listed).toBe(0);
  });
});

describe('the off switch: componentConfig["tool-installs"].sessionNotice', () => {
  function behindRig(): Rig {
    const r = rig();
    install(r, 'tool');
    record(
      r,
      checked('tool', {behind: 2, behindSince: '2026-12-18T09:00:00.000Z'}),
    );
    mcpRunning(r, 'tool');
    return r;
  }
  const off = {componentConfig: {'tool-installs': {sessionNotice: false}}};

  test('on by default (no config anywhere)', () => {
    expect(section(behindRig())).toContain('Tool install tool,');
  });

  test('false in the repo config turns it off', () => {
    const r = behindRig();
    writeFileSync(
      join(r.project, 'justin-sdk.config.json'),
      JSON.stringify(off),
    );
    expect(section(r)).toBe('');
  });

  test('false in the user config turns it off', () => {
    const r = behindRig();
    mkdirSync(join(r.config, 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(r.config, 'justin-sdk', 'config.json'),
      JSON.stringify(off),
    );
    expect(section(r)).toBe('');
  });

  test('an unreadable config leaves it on', () => {
    const r = behindRig();
    writeFileSync(join(r.project, 'justin-sdk.config.json'), '{not json');
    expect(section(r)).toContain('Tool install tool,');
  });
});

describe('never throws', () => {
  test('an error while composing is one line naming it', () => {
    const r = rig();
    mcpRunning(r, 'tool');
    const text = section(r, {
      list: () => {
        throw new Error('boom from the lister');
      },
    });
    expect(text).toBe(
      "⚠️ Tool installs: composing this notice failed (boom from the lister), so whether this repo's .mcp.json runs a tool install that is behind its remote is unknown.",
    );
    expect(text.split('\n')).toHaveLength(1);
  });

  test('composeRepoState carries the line at the end of the block', () => {
    const r = rig();
    // Installed 36 hours before NOW and never checked: case (d).
    install(r, 'tool');
    mcpRunning(r, 'tool');
    const block = composeRepoState(r.project, {
      env: r.env,
      now: NOW,
      timeZone: 'UTC',
    });
    expect(block.trimEnd()).toEndWith('(run `justin-sdk tool fetch tool`).');
  });
});

describe('which installs a .mcp.json names', () => {
  const data = '/home/u/.local/share';

  test('a path ending the string, or followed by /', () => {
    expect(
      installsNamedIn(
        {a: `${data}/one/current`, b: [`--cwd=${data}/two/current/src`]},
        data,
      ),
    ).toEqual(['one', 'two']);
  });

  test('not current-old, not currently, not another data folder, not . or ..', () => {
    expect(
      installsNamedIn(
        [
          `${data}/one/current-old`,
          `${data}/two/currently`,
          `/elsewhere/.local/share-x/three/current`,
          `${data}/../current`,
          `${data}/./current`,
        ],
        data,
      ),
    ).toEqual([]);
  });

  test('nested anywhere, repeats once, keys are not values, a trailing / on the data folder is fine', () => {
    expect(
      installsNamedIn(
        {
          [`${data}/key-only/current`]: 1,
          deep: {deeper: [{x: `${data}/b/current`}, `${data}/a/current/`]},
          y: `${data}/b/current`,
        },
        `${data}/`,
      ),
    ).toEqual(['a', 'b']);
  });
});

describe('the CLI (`justin-sdk repo-state`)', () => {
  function runRepoState(r: Rig): {status: number | null; stdout: string} {
    const run = spawnSync(process.execPath, [CLI, 'repo-state'], {
      cwd: r.project,
      encoding: 'utf-8',
      env: {
        ...(process.env as Record<string, string>),
        ...r.env,
        CLAUDE_PROJECT_DIR: r.project,
        JSDK_PRIME_PRETTIER: '0',
        JUSTIN_SDK_HEALTH_NOTICES: 'off',
        TZ: 'UTC',
      },
    });
    return {status: run.status, stdout: run.stdout};
  }

  test('prints the line for a behind install, and none for a current one', () => {
    const r = rig();
    install(r, 'behind-tool');
    install(r, 'fresh-tool');
    record(
      r,
      checked('behind-tool', {
        behind: 3,
        behindSince: '2026-12-17T03:10:00.000Z',
        checkedAt: new Date(Date.now() - HOUR / 2),
      }),
    );
    record(
      r,
      checked('fresh-tool', {
        behind: 0,
        checkedAt: new Date(Date.now() - HOUR / 2),
      }),
    );
    mcpRunning(r, 'behind-tool', 'fresh-tool');
    const {status, stdout} = runRepoState(r);
    expect(status).toBe(0);
    expect(stdout).toContain(
      "⚠️ Tool install behind-tool, which this repo's .mcp.json runs, is 3 commits behind its remote since 2026-12-17 03:10: run `justin-sdk tool upgrade behind-tool`.",
    );
    expect(stdout).not.toContain('fresh-tool');
  });
});
