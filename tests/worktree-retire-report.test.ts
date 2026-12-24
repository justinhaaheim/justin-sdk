/**
 * The page Justin decides on (home-base-qxz04.31.3): its counts are the plan's,
 * every worktree is on it by name, what could not be measured says so, and it
 * loads nothing. All names here are made up.
 */

import type {Verdict} from '../src/worktree-retire/accept';
import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'fs';
import {join, resolve} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {
  acceptableHold,
  type Hold,
  hold,
  withVerdict,
  type WorktreeEvidence,
} from '../src/worktree-retire/evidence-types';
import {runSweepCommand, SCHEDULED_LIMIT} from '../src/worktree-retire/finish';
import {
  type Plan,
  PLAN_SCHEMA_VERSION,
  planCounts,
  runPlanCommand,
} from '../src/worktree-retire/plan';
import {
  goingRows,
  groupPlan,
  stayingRows,
} from '../src/worktree-retire/report-groups';
import {write} from './git-fixtures';
import {cleanWorlds, evidenceOf, world} from './worktree-retire-fixtures';

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const LONG = 120_000;

afterEach(cleanWorlds);

function io(w: World) {
  const out: string[] = [];
  const push = (text: string) => {
    out.push(text);
    return Promise.resolve();
  };
  return {
    io: {
      cwd: w.primary,
      env: w.env,
      stderr: push,
      stderrStyle: PLAIN_STYLE,
      stdout: push,
      stdoutStyle: PLAIN_STYLE,
    },
    text: () => out.join(''),
  };
}

const ARTIFACTS = acceptableHold(
  'C9',
  'artifacts/: 2 files, 3 kB, and nothing shows it can be made again',
  ['a'],
);
const APP = acceptableHold(
  'C9',
  'build/: 9 files, 3 kB, and nothing shows it can be made again; holds built things: Demo.app',
  ['b'],
);
const TASK = acceptableHold(
  'C17',
  'the open bead demo-1 (Could not check the runs) names tmp/runs in it',
  ['c'],
);
const CHANGE = acceptableHold('C6', '1 uncommitted or untracked path: a.txt', [
  'd',
]);

/** A plan with one worktree in every group, each made from a real reading. */
async function fixture(w: World): Promise<{plan: Plan; verdicts: Verdict[]}> {
  const real = await evidenceOf(w);
  const make = (
    name: string,
    holds: Hold[] = [],
    more: Partial<WorktreeEvidence> = {},
  ): WorktreeEvidence =>
    withVerdict({
      ...real,
      holds,
      name,
      path: join(w.sb.path, 'not-there', name),
      ...more,
    });
  const worktrees = [
    {...real, name: 'plain'},
    make('lock', [], {
      preparations: [{detail: 'x', kind: 'clear stale lock'}],
    }),
    make('pushed', [], {
      commits: {ok: true, value: {detail: 'x', kind: 'on the remote'}},
    }),
    make('shots', [ARTIFACTS]),
    make('app', [ARTIFACTS, APP]),
    make('unjudged', [ARTIFACTS]),
    make('stale-verdict', [CHANGE]),
    make('kept-by-verdict'),
    make('needed', [TASK]),
    make('busy', [hold('C11', 'in use: node (pid 1)'), ARTIFACTS]),
    make('broken', [hold('C2', 'could not check (commits are safe): boom')]),
    make('<b>odd</b>', [hold('C14', 'worked in less than 3 days ago: x')]),
  ];
  const junk = (name: string, key: string | null, why: string): Verdict => ({
    key,
    verdict: 'junk',
    why,
    worktree: `demo/${name}`,
  });
  const keyOf = (name: string) =>
    worktrees.find((one) => one.name === name)?.acceptKey ?? null;
  return {
    plan: {
      createdAt: '2026-12-22T12:00:00.000Z',
      processCheck: 'checked',
      repos: [
        {
          defaultBranch: 'main',
          error: null,
          repoName: 'demo',
          repoRoot: w.primary,
          worktrees,
        },
        {
          defaultBranch: null,
          error: 'no main branch',
          repoName: 'unreadable',
          repoRoot: join(w.sb.path, 'unreadable'),
          worktrees: [],
        },
      ],
      schema: PLAN_SCHEMA_VERSION,
      sdkVersion: null,
    },
    verdicts: [
      junk('shots', keyOf('shots'), 'Test pictures.'),
      junk('app', keyOf('app'), 'An old build.'),
      junk('stale-verdict', '0123456789abcdef', 'Only a note.'),
      {
        key: null,
        verdict: 'keep',
        why: 'He wants it.',
        worktree: 'demo/kept-by-verdict',
      },
    ],
  };
}

async function page(w: World, plan: Plan, verdicts: Verdict[]) {
  // The page looks whether each one is still there (K8), so the made-up ones are,
  // and none of them can be measured.
  for (const {path} of plan.repos.flatMap((repo) => repo.worktrees)) {
    if (existsSync(path)) continue;
    mkdirSync(join(path, 'closed'), {recursive: true});
    chmodSync(join(path, 'closed'), 0o000);
  }
  write(w.sb.path, 'plan.json', JSON.stringify(plan));
  write(w.sb.path, 'verdicts.json', JSON.stringify(verdicts));
  const captured = io(w);
  const file = join(w.sb.path, 'page.html');
  const code = await runPlanCommand(
    {
      candidates: false,
      from: join(w.sb.path, 'plan.json'),
      paths: [],
      repo: null,
      reportFile: file,
      verdictsFile: join(w.sb.path, 'verdicts.json'),
    },
    captured.io,
  );
  return {
    code,
    file,
    html: existsSync(file) ? readFileSync(file, 'utf-8') : '',
    text: captured.text(),
  };
}

/** The part of the page from one heading's id to the next h2. */
/** As when nothing was removed yet. */
function grouped(plan: Plan, verdicts: Verdict[]) {
  return groupPlan(
    plan,
    {
      back: new Map(),
      gone: new Set(),
      removed: new Map(),
      unsure: new Map(),
      verdicts,
    },
    true,
  );
}

function part(html: string, id: string): string {
  return html.split(`<h2 id="${id}">`)[1]?.split('<h2 ')[0] ?? '';
}

test(
  '[NC-app-named] an app in a folder that nothing explains is named in the hold',
  async () => {
    const w = world();
    write(w.wt, 'artifacts/Demo.app/Contents/Info.plist', '<plist/>');
    const [found] = (await evidenceOf(w)).holds;
    expect(found?.acceptKey).not.toBeNull();
    expect(found?.detail).toContain('holds built things: Demo.app');
  },
  LONG,
);

describe('the list', () => {
  test(
    '[NC-every] every worktree is on the page once, in its group, and the counts are the plan’s',
    async () => {
      const w = world();
      const {plan, verdicts} = await fixture(w);
      const groups = grouped(plan, verdicts);
      const {code, html} = await page(w, plan, verdicts);
      expect(code).toBe(0);
      const names = [...html.matchAll(/data-worktree="([^"]+)"/gu)].map(
        (match) => match[1],
      );
      expect(names.length).toBe(12);
      expect(new Set(names).size).toBe(12);
      expect(names).toContain('demo/&lt;b&gt;odd&lt;/b&gt;');
      expect(html).not.toContain('<b>odd</b>');
      const eligible = planCounts(plan).verdicts.find(
        (one) => one.verdict === 'eligible',
      );
      // 4 eligible, less the one kept by a verdict, and 2 judged junk.
      expect(eligible?.worktrees).toBe(4);
      expect(goingRows(groups).length).toBe(5);
      expect(stayingRows(groups).length).toBe(7);
      expect(html).toContain('<b>5</b>would go');
      expect(html).toContain('<b>7</b>stay');
      expect(part(html, 'as-is')).toContain('demo/plain');
      expect(part(html, 'step')).toContain('demo/lock');
      expect(part(html, 'remote')).toContain('demo/pushed');
      const agree = part(html, 'agree');
      expect(agree).toContain('<h3>A built app: 1</h3>');
      expect(agree).toContain('Demo.app');
      expect(agree).toContain('Test pictures.');
      expect(html).toContain('1 project could not be read');
    },
    LONG,
  );

  test(
    'a verdict that no longer matches is out of date, a missing one is not judged yet',
    async () => {
      const w = world();
      const {plan, verdicts} = await fixture(w);
      const row = (name: string) =>
        stayingRows(grouped(plan, verdicts)).find(
          (one) => one.worktree === `demo/${name}`,
        );
      expect(row('stale-verdict')?.verdict?.state).toBe('out of date');
      expect(row('unjudged')?.verdict?.state).toBe('not judged');
      expect(row('kept-by-verdict')?.verdict?.why).toBe('He wants it.');
      const titles = grouped(plan, verdicts).stays.map(
        (one) => `${one.title}: ${one.rows.map((r) => r.worktree).join()}`,
      );
      expect(titles).toContain('Kept on purpose: demo/kept-by-verdict');
      expect(titles).toContain('It could not be checked: demo/broken');
      expect(titles).toContain('It is in use now: demo/busy');
      // The words of a task's title are not a failed check.
      expect(titles).toContain(
        'An open task still names a file in it: demo/needed',
      );
    },
    LONG,
  );

  test(
    '[NC-not-measured] what could not be measured says so, and never 0',
    async () => {
      const w = world();
      const {plan, verdicts} = await fixture(w);
      const {html} = await page(w, plan, verdicts);
      expect(part(html, 'remote')).toContain('could not check in total');
      expect(part(html, 'remote')).not.toContain('0 bytes');
      expect(html).toMatch(/at least [^<]+ \(4 of 5 could not check\)/u);
    },
    LONG,
  );

  test(
    '[NC-media] tmp/ lists the pictures that the main folder does not have',
    async () => {
      const w = world();
      write(w.wt, 'tmp/same.png', 'the same picture');
      write(w.wt, 'tmp/only.png', 'the only picture');
      write(w.wt, 'tmp/run.log', 'x');
      write(w.primary, 'docs/copy.png', 'the same picture');
      const {plan, verdicts} = await fixture(w);
      const {html} = await page(w, plan, verdicts);
      const tmp = part(html, 'tmp');
      expect(tmp).toContain('main folder: 1 of 2');
      expect(tmp).toContain('tmp/only.png');
      expect(tmp).not.toContain('tmp/same.png');
      // The files of the other worktrees of the plan are not on disk: unread.
      expect(tmp).toContain('2 could not check');
    },
    LONG,
  );

  test(
    'it loads nothing, only its owner can read it, and it is written only where --report says',
    async () => {
      const w = world();
      const {plan, verdicts} = await fixture(w);
      const {code, file, html} = await page(w, plan, verdicts);
      expect(code).toBe(0);
      expect(html).toContain("default-src 'none'");
      expect(html).not.toMatch(/<script|<link|<img|url\(|https?:|@import/u);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      // Not even the verdicts it was given: only finish stores those.
      expect(existsSync(join(w.sb.path, 'state'))).toBe(false);
      expect(readdirSync(w.sb.path).filter((n) => n.endsWith('.html'))).toEqual(
        ['page.html'],
      );
      // A second time replaces its own page, and no other file.
      expect((await page(w, plan, verdicts)).code).toBe(0);
      write(w.sb.path, 'page.html', 'my own notes');
      const refused = await page(w, plan, verdicts);
      expect(refused.code).toBe(1);
      expect(refused.html).toBe('my own notes');
    },
    LONG,
  );
});

describe('the daily job', () => {
  const run = (env: Record<string, string>) =>
    Bun.spawnSync(
      [process.execPath, CLI, 'worktree-retire', 'sweep', '--scheduled'],
      {cwd: env.HOME, env: {...env, PATH: ''}},
    );
  const tree = (w: World) =>
    readdirSync(w.sb.path, {recursive: true}).map(String).sort();

  test(
    '[NC-off] switched off, it says so, exits 0 and writes nothing, with an empty PATH',
    () => {
      const w = world();
      const only = process.env.JUSTIN_SDK_WORKTREE_RETIRE_ONLY_UNDER ?? '';
      const env = {
        ...w.env,
        // Bun keeps compiled sources in the home folder otherwise.
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        JUSTIN_SDK_WORKTREE_RETIRE_ONLY_UNDER: only,
      };
      const before = tree(w);
      const off = run(env);
      expect(off.stdout.toString()).toContain('Nothing was read or removed');
      expect(off.stdout.toString()).toContain('switched off');
      expect(off.exitCode).toBe(0);
      expect(tree(w)).toEqual(before);
      // A config nobody can read is a failure here: nobody chose "off".
      write(w.sb.path, 'config/justin-sdk/config.json', '{ not json');
      expect(run(env).exitCode).toBe(1);
    },
    LONG,
  );

  test(
    'switched on, a sweep that could not read the repos fails',
    async () => {
      const w = world();
      write(
        w.sb.path,
        'config/justin-sdk/config.json',
        JSON.stringify({
          componentConfig: {'worktree-retire': {remove: true, sweep: true}},
        }),
      );
      const captured = io(w);
      // This home has no ~/Dev.
      expect(
        await runSweepCommand({dryRun: false, scheduled: true}, captured.io),
      ).toBe(1);
      expect(captured.text()).toContain('could not be read');
      expect(SCHEDULED_LIMIT).toBe(40);
    },
    LONG,
  );
});
