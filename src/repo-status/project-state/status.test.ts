/**
 * `repo-status status` as people run it (home-base-5igc3.116.1): READ FIRST
 * and the sections, then the ledger, with M2 to M9's rules. Every [NC-…] tag
 * has a negative control in negative-controls.ts.
 */

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {mkdirSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {
  buildFixture,
  type CliRun,
  type Fixture,
  git,
  runRepoStatus,
  SDK_CLI,
  snapshotAll,
} from './fixtures';

/** The project-forensics investigation's own flags, after its variable. */
const INVESTIGATOR = [
  '--all',
  '--checkouts',
  '--sessions',
  '--no-merge-preview',
  '--pair-cap',
  '0',
];

type Json = Record<string, unknown> & {
  facts?: Record<string, unknown> & {
    fetch: {kind: string; why?: string} | null;
    readFirst: {kind: string; text: string}[];
  };
};

function parsed(run: CliRun): Json {
  if (run.status !== 0) throw new Error(`exit ${run.status}: ${run.stderr}`);
  return JSON.parse(run.stdout) as Json;
}

/** The one thing that changes between two runs: how long ago something was. */
function withoutTimes(text: string): string {
  return text.replace(/\d+ ?(?:s|m|h|sec|min)\w* ago|just now/gu, '<age>');
}

const originMain = (fx: Fixture): string =>
  git(fx.clone, ['rev-parse', 'refs/remotes/origin/main']);

describe('the fetch (M3, M3b)', () => {
  let fx: Fixture;
  beforeAll(() => {
    fx = buildFixture();
  });
  afterAll(() => fx.cleanup());

  test("[NC-caller-locks] GIT_OPTIONAL_LOCKS=0 with the investigator's flags writes nothing at all", () => {
    const before = snapshotAll(fx);
    const run = runRepoStatus(
      fx,
      ['status', '--repo', fx.clone, ...INVESTIGATOR],
      {env: {GIT_OPTIONAL_LOCKS: '0'}},
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      'No fetch was made (GIT_OPTIONAL_LOCKS=0 was set by the caller',
    );
    expect(snapshotAll(fx)).toEqual(before);
  });

  test('[NC-no-fetch] --no-fetch writes nothing at all, and says so', () => {
    const before = snapshotAll(fx);
    const run = runRepoStatus(fx, ['status', '--no-fetch', ...INVESTIGATOR]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('No fetch was made (--no-fetch)');
    expect(snapshotAll(fx)).toEqual(before);
  });

  test('--ledger-only writes nothing, and reads none of the new sources', () => {
    const before = snapshotAll(fx);
    const run = runRepoStatus(fx, [
      'status',
      '--ledger-only',
      '--no-merge-preview',
      '--no-overlaps',
    ]);
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain('READ FIRST');
    expect(run.stdout).not.toContain('FIXTURE DATA');
    expect(snapshotAll(fx)).toEqual(before);
  });

  test('[NC-own-locks] a plain run fetches, though the tool sets the variable for its own children', () => {
    const before = originMain(fx);
    const json = parsed(runRepoStatus(fx, ['status', '--json']));
    expect(json.facts?.fetch?.kind).toBe('checked');
    expect(originMain(fx)).not.toBe(before);
    expect(originMain(fx)).toBe(git(fx.origin, ['rev-parse', 'main']));
  });
});

describe('a repo with many checkouts', () => {
  test('[NC-slices] every checkout is read once, in order, with one primary', () => {
    const fx = buildFixture();
    try {
      for (let i = 0; i < 41; i += 1) {
        git(fx.clone, [
          'worktree',
          'add',
          '-q',
          '--detach',
          join(fx.root, 'many', String(i)),
        ]);
      }
      const json = parsed(
        runRepoStatus(fx, ['status', '--no-fetch', '--json', '--no-prs']),
      ) as unknown as {
        facts: {
          sections: {
            worktrees: {
              value: {checkouts: {isPrimary: boolean; path: string}[]};
            };
          };
        };
      };
      const {checkouts} = json.facts.sections.worktrees.value;
      const listed = git(fx.clone, ['worktree', 'list', '--porcelain'])
        .split('\n')
        .flatMap((l) => (l.startsWith('worktree ') ? [l.slice(9)] : []));
      expect(listed.length).toBeGreaterThan(41);
      expect(checkouts.map((c) => c.path)).toEqual(listed);
      expect(checkouts.map((c) => c.isPrimary)).toEqual(
        listed.map((_, i) => i === 0),
      );
    } finally {
      fx.cleanup();
    }
  });
});

describe('--from-prompt', () => {
  let fx: Fixture;
  let clone: string;
  let env: Record<string, string>;
  const theirMain = (): string =>
    git(clone, ['rev-parse', 'refs/remotes/origin/main']);
  /** Put the clone's copy of origin's main one commit back: a fetch moves it. */
  const goStale = (): string => {
    git(clone, ['update-ref', 'refs/remotes/origin/main', 'main~1']);
    return theirMain();
  };
  beforeAll(() => {
    fx = buildFixture();
    const home = join(fx.root, 'home');
    mkdirSync(join(home, 'Dev'), {recursive: true});
    clone = join(home, 'Dev', 'garden-planner');
    git(fx.root, ['clone', '-q', fx.origin, clone]);
    mkdirSync(join(home, '.config', 'project-state'), {recursive: true});
    writeFileSync(
      join(home, '.config', 'project-state', 'config.json'),
      '{"everyMayorMessage": true}',
    );
    env = {
      HOME: home,
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_CONFIG_HOME: join(home, '.config'),
    };
  });
  afterAll(() => fx.cleanup());
  const ask = (extra: Record<string, string>): CliRun =>
    runRepoStatus(fx, ['status', '--from-prompt'], {
      env: {...env, ...extra},
      input: 'please look at Garden Planner',
    });

  test("the caller's GIT_OPTIONAL_LOCKS=0 reaches the child: no fetch", () => {
    const before = goStale();
    const run = ask({GIT_OPTIONAL_LOCKS: '0'});
    expect(run.stdout).toContain('GIT_OPTIONAL_LOCKS=0 was set by the caller');
    expect(theirMain()).toBe(before);
  });

  test("[NC-prompt-env] the tool's own value does not: the child fetches", () => {
    const before = goStale();
    const run = ask({});
    expect(run.stdout).toContain('READ FIRST');
    expect(run.stdout).toContain(
      'Everything else: bun run justin-sdk repo-status status garden-planner',
    );
    expect(run.stdout).not.toContain('No fetch was made');
    expect(theirMain()).not.toBe(before);
  });
});

describe('what it prints (M1, M2, M5, M9)', () => {
  let fx: Fixture;
  let full: CliRun;
  let ledger: CliRun;
  beforeAll(() => {
    fx = buildFixture();
    git(fx.clone, ['fetch', '-q', 'origin']);
    full = runRepoStatus(fx, ['status', '--no-fetch', '--about', 'house']);
    ledger = runRepoStatus(fx, ['status', '--ledger-only']);
  });
  afterAll(() => fx.cleanup());

  test('READ FIRST opens it, the sections follow in order, the ledger ends it', () => {
    const at = [
      'READ FIRST',
      'MAIN',
      'SESSIONS',
      'BEADS AND QUESTIONS',
      'REACHING THE DEVICE',
      'PULL REQUESTS',
      'WORKTREES',
      'BRANCHES',
      'BRANCH LEDGER',
    ].map((name) => full.stdout.search(new RegExp(`^  \\S+ ${name}$`, 'mu')));
    expect(at.every((n) => n > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(full.stdout.slice(0, at[0]).split('\n').length).toBeLessThan(10);
  });

  test('[NC-same-ledger] the ledger inside it is what --ledger-only prints', () => {
    expect(ledger.stdout.length).toBeGreaterThan(200);
    expect(withoutTimes(full.stdout)).toEndWith(withoutTimes(ledger.stdout));
  });

  test('[NC-one-key] --json is the ledger object plus the one key facts', () => {
    const all = parsed(runRepoStatus(fx, ['status', '--no-fetch', '--json']));
    const only = parsed(
      runRepoStatus(fx, ['status', '--ledger-only', '--json']),
    );
    const {facts, ...rest} = all;
    expect(facts?.readFirst.length).toBeGreaterThan(0);
    expect(Object.keys(only)).not.toContain('facts');
    expect(Object.keys(rest)).toEqual(Object.keys(only));
    expect(withoutTimes(JSON.stringify(rest))).toBe(
      withoutTimes(JSON.stringify(only)),
    );
  });

  test('[NC-array] one named repo is an object; two are an array', () => {
    const one = runRepoStatus(fx, ['status', fx.clone, '--no-fetch', '--json']);
    expect(Array.isArray(JSON.parse(one.stdout))).toBe(false);
    for (const flag of ['--no-fetch', '--ledger-only']) {
      const two = runRepoStatus(fx, [
        'status',
        fx.clone,
        fx.seed,
        flag,
        '--json',
      ]);
      const list = JSON.parse(two.stdout) as Json[];
      expect(list).toHaveLength(2);
      expect(list.map((r) => 'facts' in r)).toEqual(
        flag === '--no-fetch' ? [true, true] : [false, false],
      );
    }
  });

  test('--read-first-only: READ FIRST, the command for the rest, no ledger', () => {
    const run = runRepoStatus(fx, [
      'status',
      '--no-fetch',
      '--read-first-only',
      '--about',
      'house',
    ]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('READ FIRST');
    expect(run.stdout).toContain(
      `Everything else: bun run justin-sdk repo-status status ${fx.clone} --about "house"`,
    );
    expect(run.stdout).not.toContain('SESSIONS');
    expect(run.stdout).not.toContain('BRANCH LEDGER');
  });

  test('--about takes one value each time, so a repo named after it stays a repo', () => {
    const json = parsed(
      runRepoStatus(fx, [
        'status',
        '--about',
        'house',
        fx.clone,
        '--no-fetch',
        '--json',
      ]),
    );
    expect(json.facts?.about).toEqual(['house']);
    expect(json.facts?.input).toBe(fx.clone);
  });

  test('[NC-bare] a repo name without the word status is refused, not read', () => {
    const run = runRepoStatus(fx, [fx.clone]);
    expect(run.status).not.toBe(0);
    expect(run.stdout).not.toContain('READ FIRST');
    expect(run.stderr).toContain('Unknown argument');
  });

  test('flags that contradict each other exit 2 and print nothing', () => {
    for (const args of [
      ['--ledger-only', '--about', 'x'],
      ['--ledger-only', '--read-first-only'],
      ['--read-first-only', '--json'],
      ['--json', '--yaml'],
      ['--about', ''],
      ['--beads-at', 'nonsense'],
      ['--from-prompt', '--about', 'x'],
      ['no-such-repo-5igc3-116'],
      [fx.clone, '--repo', fx.seed],
      ['--from-prompt', '--repo', fx.clone],
    ]) {
      const run = runRepoStatus(fx, ['status', ...args]);
      expect({args, status: run.status, stdout: run.stdout}).toEqual({
        args,
        status: 2,
        stdout: '',
      });
      expect(run.stderr.trim()).not.toBe('');
    }
  });

  test('[NC-repo-twice] named repos with --repo are refused, also when it names the current folder', () => {
    // Every run here starts in fx.clone, the folder --repo stands for when it
    // is not typed.
    for (const repo of [fx.clone, '.']) {
      for (const more of [[], ['--ledger-only']]) {
        const run = runRepoStatus(fx, [
          'status',
          fx.seed,
          '--repo',
          repo,
          '--no-fetch',
          ...more,
        ]);
        expect({repo, status: run.status, stdout: run.stdout}).toEqual({
          repo,
          status: 2,
          stdout: '',
        });
        expect(run.stderr).toContain('--repo; not both');
      }
    }
    const one = runRepoStatus(fx, [
      'status',
      '--repo',
      fx.seed,
      '--ledger-only',
    ]);
    expect(one.status).toBe(0);
    expect(one.stdout).toContain(fx.seed);
  });

  test('[NC-forensics] the retired `forensics repo` prints the ledger only', () => {
    const run = runRepoStatus(fx, ['forensics', 'repo', fx.clone], {
      cli: SDK_CLI,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain('READ FIRST');
    expect(run.stdout).not.toContain('FIXTURE DATA');
    expect(run.stdout.slice(0, 60)).toBe(ledger.stdout.slice(0, 60));
  });

  test('a folder that is no repo: exit 1, and the output says why', () => {
    const none = join(fx.root, 'plain-folder');
    mkdirSync(none);
    const run = runRepoStatus(fx, ['status', '--repo', none]);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('not a readable git repository');
    expect(run.stderr).toContain('not a git repository');
  });

  test('[NC-ledger-failure] a ledger that cannot be built is could not check, exit 1', () => {
    const objects = join(fx.clone, '.git', 'packed-refs-hold');
    mkdirSync(objects);
    const head = join(fx.clone, '.git', 'refs', 'heads', 'main');
    renameSync(head, join(objects, 'main'));
    const remote = join(fx.clone, '.git', 'refs', 'remotes', 'origin');
    renameSync(remote, join(objects, 'origin'));
    const run = runRepoStatus(fx, ['status', '--no-fetch']);
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/BRANCH LEDGER\n\n {2}Could not check: /u);
  });
});
