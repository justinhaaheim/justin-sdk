/**
 * The last package before the first real removal (home-base-qxz04.31.11, M1 to
 * M7): what the fourth reviewer still found on 2026-12-22. Each case fails on the
 * code before it.
 */

import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'fs';
import {join, resolve} from 'path';

import {runLogCommand} from '../src/worktree-retire/finish';
import {sdkCommitAt} from '../src/worktree-retire/record';
import {runRunCommand} from '../src/worktree-retire/run';
import {saveWorktree} from '../src/worktree-retire/saving';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {
  cleanWorlds,
  commit,
  evidenceOf,
  privateDir,
  world,
} from './worktree-retire-fixtures';
import {
  app,
  finish,
  heldBy,
  identify,
  initSubmodule,
  io,
  pageOf,
  planApp,
  recordOf,
  removeIt,
  runCommand,
  SEAMS,
  sweep,
  switchOn,
  withSubmodule,
} from './worktree-retire-review-fixtures';

afterEach(cleanWorlds);

const RETIRED = 'refs/retired-worktrees';

/** A repo with `branches` branches, each `length` commits long, from one first commit. */
function remoteWith(w: World, branches: number, length: number): string {
  const repo = initRepo(w.sb, 'friend', {'theirs.txt': '1\n'});
  const stream: string[] = [];
  for (let branch = 1; branch <= branches; branch += 1) {
    for (let at = 1; at <= length; at += 1) {
      const text = `f${branch} ${at}`;
      stream.push(
        `commit refs/heads/f${branch}`,
        `committer T <t@example.invalid> ${1_700_000_000 + branch * 100 + at} +0000`,
        `data ${text.length}`,
        text,
        ...(at === 1 ? ['from refs/heads/main^0'] : []),
        '',
      );
    }
  }
  execFileSync('git', ['fast-import', '--quiet'], {
    cwd: repo,
    input: stream.join('\n'),
  });
  return repo;
}

function shas(repo: string, args: string[]): string[] {
  return git(repo, ['rev-list', ...args])
    .split('\n')
    .filter((line) => line !== '')
    .sort();
}

function retiredRefs(w: World): string[] {
  return git(w.primary, ['for-each-ref', '--format=%(refname)', RETIRED])
    .split('\n')
    .filter((line) => line !== '');
}

function isThere(repo: string, sha: string): boolean {
  try {
    git(repo, ['cat-file', '-e', sha]);
    return true;
  } catch {
    return false;
  }
}

describe('M1: a ref for the newest of what must be kept, and for nothing else', () => {
  test('[NC-fetch-remote] a fetch of 25 unmerged remote branches makes no ref', async () => {
    const w = world();
    switchOn(w);
    git(w.wt, ['remote', 'add', 'friend', remoteWith(w, 25, 2)]);
    git(w.wt, ['fetch', '-q', 'friend']);
    const {preparations, reflogOnly} = await evidenceOf(w);
    const kept = reflogOnly?.ok === true ? reflogOnly.value.length : 'unread';
    expect(`${kept} commits to keep`).toBe('0 commits to keep');
    expect(preparations).toEqual([]);
    await finish(w);
    expect(existsSync(w.wt)).toBe(false);
    expect(retiredRefs(w)).toEqual([]);
  });

  test('[NC-fetch-pruned] one whose remote-tracking branch is gone is kept', async () => {
    const w = world();
    const friend = remoteWith(w, 3, 1);
    git(w.wt, ['remote', 'add', 'friend', friend]);
    git(w.wt, ['fetch', '-q', 'friend']);
    git(w.wt, ['update-ref', '-d', 'refs/remotes/friend/f2']);
    expect((await evidenceOf(w)).reflogOnly).toEqual({
      ok: true,
      value: shas(friend, ['main..f2']),
    });
  });

  test('[NC-ref-tips] two lines of 8 commits get two refs, and git gc keeps all of them', async () => {
    const w = world();
    switchOn(w);
    const friend = remoteWith(w, 2, 8);
    const all = shas(friend, ['--all']);
    expect(all.length).toBe(17);
    git(w.wt, ['fetch', '-q', friend, 'f1', 'f2']);
    // One more, that nothing at all names: gc must really delete.
    const tree = git(w.primary, ['rev-parse', 'HEAD^{tree}']).trim();
    identify(w.primary);
    const loose = git(w.primary, ['commit-tree', tree, '-m', 'loose']).trim();

    const dry = await finish(w, {dryRun: true});
    expect(dry.text).toContain(
      "17 commits only git's private folder for it names, kept by 2 refs",
    );
    await finish(w);
    expect(existsSync(w.wt)).toBe(false);
    const tips = shas(friend, ['--no-walk', 'f1', 'f2']);
    expect(retiredRefs(w).map((ref) => ref.split('/').at(-1))).toEqual(tips);

    git(w.primary, ['gc', '-q', '--prune=now']);
    expect(isThere(w.primary, loose)).toBe(false);
    expect(all.filter((sha) => !isThere(w.primary, sha))).toEqual([]);

    const {record} = recordOf(w, 'done');
    expect(record.evidence.reflogOnly).toMatchObject({ok: true});
    expect(record.saved.refs.length).toBe(2);
    const log = io(w);
    await runLogCommand({json: false, name: 'done'}, log.io);
    expect(log.text().replaceAll(/\s+/gu, ' ')).toContain(
      '17 commits, by 2 refs',
    );
  });

  test('[NC-ref-proof] a commit that none of the refs reaches is not called saved', async () => {
    const w = world();
    const friend = remoteWith(w, 2, 2);
    git(w.wt, ['fetch', '-q', friend, 'f1', 'f2']);
    const evidence = await evidenceOf(w);
    const folder = join(w.sb.path, 'record');
    mkdirSync(folder);
    const saved = saveWorktree(
      {...evidence, reflogTips: evidence.reflogTips?.slice(1) ?? null},
      {
        archive: null,
        beads: join(w.sb.path, 'beads'),
        folder,
        gitDir: privateDir(w),
        repoRoot: w.primary,
      },
      false,
    );
    expect(saved.ok ? 'saved' : saved.error).toContain('no ref keeps');
  });

  test('[NC-ref-replaced] a history that only `git replace` shows keeps nothing', async () => {
    const w = world();
    const friend = remoteWith(w, 1, 3);
    const [first = '', , last = ''] = git(friend, [
      ...['rev-list', '--reverse', 'main..f1'],
    ]).split('\n');
    git(w.wt, ['fetch', '-q', friend, 'f1']);
    // main seems to hold f1's commits for as long as this replacement stands.
    git(w.primary, ['replace', '--graft', 'main', last]);
    const {reflogOnly} = await evidenceOf(w);
    expect(reflogOnly?.ok === true ? reflogOnly.value : []).toContain(first);
  });
});

describe('M2: a repository inside whose git folder is damaged', () => {
  /** main and the worktree's branch on a remote, so that git has only good to say of them. */
  function allPushed(w: World): void {
    const remote = join(w.sb.path, 'remote.git');
    git(w.sb.path, ['init', '-q', '--bare', remote]);
    git(w.primary, ['remote', 'add', 'origin', remote]);
    git(w.primary, ['push', '-q', 'origin', '--all']);
  }

  test('[NC-clone-damaged] git answers for the worktree around it: held', async () => {
    const w = world();
    allPushed(w);
    const fork = join(w.wt, 'node_modules/fork');
    git(w.sb.path, ['init', '-q', '-b', 'main', fork]);
    identify(fork);
    commit(fork, 'k', 'mine\n');
    write(fork, '.git/HEAD', '');
    const held = await heldBy(w);
    expect(held).toContain('node_modules/fork/ is a git repository');
    expect(held).toContain('could not be read: git answers for');
  });

  test('[NC-clone-damaged] so is a bare one', async () => {
    const w = world();
    allPushed(w);
    const bare = join(w.wt, 'node_modules/mirror');
    git(w.sb.path, ['clone', '-q', '--bare', w.primary, bare]);
    write(bare, 'HEAD', '');
    expect(await heldBy(w)).toContain('could not be read: git answers for');
  });

  test('[NC-bare-found] and a bare one with no HEAD at all', async () => {
    const w = world();
    allPushed(w);
    const bare = join(w.wt, 'node_modules/mirror');
    git(w.sb.path, ['clone', '-q', '--bare', w.primary, bare]);
    rmSync(join(bare, 'HEAD'));
    expect(await heldBy(w)).toContain('node_modules/mirror/ is a git');
  });

  test('a submodule with a damaged git folder holds, as before', async () => {
    for (const lost of ['HEAD', 'objects', 'refs']) {
      const w = world();
      withSubmodule(w);
      const sub = initSubmodule(w);
      const own = git(sub, ['rev-parse', '--absolute-git-dir']).trim();
      expect(await heldBy(w)).toBe('');
      rmSync(join(own, lost), {recursive: true});
      expect(await heldBy(w)).toContain('C8: ');
    }
  });
});

describe('M3: a tracked link to a folder that a real folder replaced', () => {
  for (const edited of [false, true]) {
    test(`[NC-restore-through] its files come back, ${edited ? 'one of them edited' : 'the same as behind the link'}`, async () => {
      const w = world({
        files: {'pkg/shared/one.txt': '1\n', 'pkg/shared/two.txt': '2\n'},
      });
      symlinkSync('pkg/shared', join(w.primary, 'shared'));
      git(w.primary, ['add', 'shared']);
      git(w.primary, ['commit', '-qm', 'a link']);
      git(w.wt, ['merge', '-q', '--ff-only', 'main']);
      rmSync(join(w.wt, 'shared'));
      const two = edited ? 'edited\n' : '2\n';
      write(w.wt, 'shared/one.txt', '1\n');
      write(w.wt, 'shared/two.txt', two);
      const {restore} = await removeIt(w);
      for (const command of restore) runCommand(w, command);
      expect(lstatSync(join(w.wt, 'shared')).isDirectory()).toBe(true);
      const text = (path: string) =>
        existsSync(join(w.wt, path))
          ? readFileSync(join(w.wt, path), 'utf-8')
          : 'not there';
      expect(text('shared/one.txt')).toBe('1\n');
      expect(text('shared/two.txt')).toBe(two);
      expect(text('pkg/shared/two.txt')).toBe('2\n');
    });
  }
});

describe('M4: a record that does not read', () => {
  /** a1 and a2 removed by one plan, a1 brought back, and then its record damaged. */
  async function damaged(w: World) {
    const [a1 = '', a2 = ''] = app(w, ['a1', 'a2']);
    const plan = await planApp(w);
    await finish(w, {limit: 1, paths: [], planFile: plan});
    expect(existsSync(a1)).toBe(false);
    git(join(w.home, 'Dev/app'), ['worktree', 'add', '-q', a1, 'a1']);
    const {file} = recordOf(w, 'a1', 'app');
    write('/', file, readFileSync(file, 'utf-8').slice(0, 300));
    return {a1, a2, plan};
  }

  test('[NC-unread-plan] finish --plan leaves its worktree alone, says why, and takes the others', async () => {
    const w = world();
    const {a1, a2, plan} = await damaged(w);
    const {text} = await finish(w, {paths: [], planFile: plan});
    expect(`a1 ${existsSync(a1) ? 'there' : 'gone'}`).toBe('a1 there');
    expect(existsSync(a2)).toBe(false);
    expect(text).toContain('Left alone: app/a1. A record');
  });

  test('[NC-unread-run] so does run', async () => {
    const w = world();
    const {a1, a2, plan} = await damaged(w);
    const captured = io(w);
    let asked = '';
    await runRunCommand(
      {planFile: plan, seams: SEAMS},
      {
        ...captured.io,
        isTty: true,
        prompt: (text) => {
          asked = text;
          return Promise.resolve(/Type (\d+) /u.exec(text)?.[1] ?? 'no count');
        },
      },
    );
    expect(asked).toContain('Type 1 to remove');
    expect(`a1 ${existsSync(a1) ? 'there' : 'gone'}`).toBe('a1 there');
    expect(existsSync(a2)).toBe(false);
  });

  test('[NC-unread-page] the page lists it as staying', async () => {
    const w = world();
    const {plan} = await damaged(w);
    const page = await pageOf(w, plan);
    expect(page.code).toBe(0);
    expect(page.html).toContain('A record of an earlier removal does not read');
    expect(page.text).toContain('1 stay, 0 already removed');
  });

  test('[NC-unread-hold] finish by path and sweep hold it too', async () => {
    const w = world();
    const {a1, a2} = await damaged(w);
    const {text} = await finish(w, {paths: [a1]});
    expect(text).toContain('does not read');
    await sweep(w);
    expect(`a1 ${existsSync(a1) ? 'there' : 'gone'}`).toBe('a1 there');
    expect(existsSync(a2)).toBe(false);
  });
});

test('M5 [NC-keep-has] another repo’s key is good only when that repo has a worktree of that name', async () => {
  const w = world();
  const two = initRepo(w.sb, 'home/Dev/two', {'.gitignore': 'x\n'});
  addLinkedWorktree(two, join(two, '.claude/worktrees/n1'), 'n1');
  const heldWith = async (key: string) => {
    switchOn(w, undefined, {keep: {[key]: 'the only copy'}, remove: true});
    return await heldBy(w);
  };
  expect(await heldWith('two/N1')).toBe('');
  expect(await heldWith('two/done')).toContain(
    '"two/done" on the keep list of the user config names no worktree of two',
  );
  expect(await heldWith('two/../primary/done')).toContain(
    'is not <repo>/<name>',
  );
});

describe('M6: the commit of the SDK', () => {
  const SHA = 'a'.repeat(40);

  test('[NC-sdk-commit] the record names it', async () => {
    const w = world();
    switchOn(w);
    await finish(w);
    const {sdkCommit} = recordOf(w, 'done').record;
    expect(sdkCommit).toBe(sdkCommitAt(resolve(import.meta.dirname, '..')));
  });

  test('[NC-sdk-published] a published SDK has it in a file, else git says it', () => {
    const w = world();
    const repo = initRepo(w.sb, 'sdk', {'package.json': '{}\n', 'src/a': '1'});
    const head = git(repo, ['rev-parse', 'HEAD']).trim();
    expect(sdkCommitAt(repo)).toBe(head);
    write(repo, 'src/a', '2');
    expect(sdkCommitAt(repo)).toBe(`${head}, and changes in no commit`);
    write(repo, '.published-from', JSON.stringify({homeBaseSha: SHA}));
    expect(sdkCommitAt(repo)).toBe(SHA);
  });

  test('[NC-sdk-unknown] one in node_modules is not named by the commit of the repo around it', () => {
    const w = world();
    write(w.wt, 'node_modules/sdk/package.json', '{}\n');
    expect(sdkCommitAt(join(w.wt, 'node_modules/sdk'))).toBe(null);
    write(w.wt, 'node_modules/sdk/.published-from', 'not json');
    expect(sdkCommitAt(join(w.wt, 'node_modules/sdk'))).toBe(null);
  });
});

describe('M7: the list of installed plugins', () => {
  const plugins = (w: World, value: unknown) => {
    write(
      w.home,
      '.claude/plugins/installed_plugins.json',
      typeof value === 'string' ? value : JSON.stringify(value),
    );
  };
  const entry = (w: World, own: Record<string, string>) => ({
    plugins: {
      'x@m': [
        {
          installPath: join(w.home, '.claude/plugins/cache/x'),
          scope: 'local',
          ...own,
        },
      ],
    },
    version: 2,
  });

  test('[NC-plugin-project] where a plugin was turned on does not hold', async () => {
    const w = world();
    plugins(w, entry(w, {projectPath: w.wt}));
    expect(await heldBy(w)).toBe('');
  });

  test('[NC-plugin-other] where it is, or was made from, does', async () => {
    const w = world();
    for (const field of ['installPath', 'sourceProducerPath']) {
      plugins(w, entry(w, {[field]: join(w.wt, 'plugin')}));
      expect(await heldBy(w)).toContain('installed_plugins.json points into');
    }
  });

  test('[NC-plugin-shape] a file of another shape is read whole', async () => {
    const w = world();
    const {plugins: known, version} = entry(w, {projectPath: w.wt});
    const [first = {}] = known['x@m'];
    for (const value of [
      `${JSON.stringify({plugins: known, version})} trailing`,
      {plugins: {'x@m': first}, version: 1},
      {plugins: {'x@m': [{projectPath: w.wt, scope: 'local'}]}, version: 2},
      [known],
    ]) {
      plugins(w, value);
      expect(await heldBy(w)).toContain('installed_plugins.json points into');
    }
  });
});
