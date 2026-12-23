/**
 * The checks C1 to C16 of worktree-retire (home-base-qxz04.31.1). In each case
 * one thing is wrong, and the check named is the ONLY one that holds the
 * worktree: without it the worktree would be eligible. The [NC-…] tag names the
 * control in scripts/worktree-retire-controls.ts that takes the check out and
 * requires exactly these tests to fail.
 */

import type {PlanSeams} from '../src/worktree-retire/plan';

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {parseMounts} from '../src/worktree-retire/in-use';
import {
  addSubmodule,
  git,
  initRepo,
  withFileSubmodulesAllowed,
  write,
} from './git-fixtures';
import {
  checksOf,
  cleanWorlds,
  commit,
  DEAD_PID,
  declareArtifacts,
  evidenceOf,
  LIVE_PID,
  lock,
  NO_PROCESS,
  privateDir,
  PS,
  register,
  START,
  type World,
  world,
} from './worktree-retire-fixtures';

afterEach(cleanWorlds);

interface Case {
  /** Args beyond the default, for example `--idle`. */
  args?: {idle?: boolean};
  check: string;
  /** Words the hold must say, so it holds for the right reason. */
  detail: string;
  files?: Record<string, string>;
  folder?: string;
  make: (w: World) => PlanSeams | void;
  name: string;
}

const handles = (
  list: {
    command?: string;
    fd?: string;
    path: string;
    pid?: number;
    ppid?: number;
  }[],
) => ({
  readProcesses: () => ({
    ok: true as const,
    value: [
      ...NO_PROCESS,
      ...list.map((h) => ({command: 'zsh', fd: 'cwd', pid: 77, ...h})),
    ],
  }),
});

/** A branch commit whose patch main has too, under another commit id. */
function cherryPicked(w: World): void {
  const sha = commit(w.wt, 'c.txt', 'c\n');
  commit(w.primary, 'other.txt', 'main moved\n');
  git(w.primary, ['cherry-pick', sha]);
}

/** A bare remote that has the worktree's branch. Returns its path. */
function pushed(w: World): string {
  const bare = join(w.sb.path, 'origin.git');
  git(w.sb.path, ['init', '-q', '--bare', bare]);
  git(w.primary, ['remote', 'add', 'origin', bare]);
  commit(w.wt, 'c.txt', 'c\n');
  git(w.wt, ['push', '-q', '-u', 'origin', 'done']);
  return bare;
}

function pausedRebase(w: World): void {
  // `break` first: it stops on main's own commit with a clean tree.
  commit(w.wt, 'c.txt', 'c\n');
  git(w.primary, ['merge', '-q', '--ff-only', 'done']);
  execFileSync('git', ['rebase', '-i', 'HEAD~1'], {
    cwd: w.wt,
    env: {
      ...process.env,
      GIT_SEQUENCE_EDITOR: `sh -c 'printf "break\\n%s\\n" "$(cat "$1")" > "$1"' --`,
    },
    stdio: 'pipe',
  });
}

function submoduleWorld(w: World): void {
  const source = initRepo(w.sb, 'sub-src', {
    '.gitignore': '.env\n',
    's.txt': 's\n',
  });
  const bare = join(w.sb.path, 'sub.git');
  git(w.sb.path, ['clone', '-q', '--bare', source, bare]);
  withFileSubmodulesAllowed(() => {
    addSubmodule(w.primary, bare, 'sub');
    git(w.wt, ['merge', '-q', '--ff-only', 'main']);
    git(w.wt, [
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'update',
      '--init',
      '-q',
    ]);
  });
  git(join(w.wt, 'sub'), ['config', 'user.email', 'test@example.com']);
  git(join(w.wt, 'sub'), ['config', 'user.name', 'Test']);
}

function derivedData(root: string, folder: string): void {
  write(root, `${folder}/info.plist`, 'plist\n');
  write(root, `${folder}/SDKExplicitPrecompiledModules/a.pcm`, 'pcm\n');
  write(root, `${folder}/Logs/Build/a.xcactivitylog`, 'log\n');
}

const APP = 'Build/Products/Debug-iphoneos/My.app/My';
const EXPO = {'app.json': '{"expo": {"name": "x"}}\n'};

const DAY = 24 * 60 * 60 * 1000;
const IDLE_LATER = new Date(Date.now() + 10 * DAY);
const IDLE_SOON = new Date(Date.now() + 8 * DAY);

/** A bead in home-base's own export. */
function openBead(w: World, notes: string, status = 'open', id = 'hb-1'): void {
  const file = join(w.home, 'Dev/home-base/.beads/issues.jsonl');
  const before = existsSync(file) ? readFileSync(file, 'utf-8') : '';
  const issue = {id, notes, status, title: 'Compare the runs'};
  write(
    w.home,
    'Dev/home-base/.beads/issues.jsonl',
    `${before}${JSON.stringify(issue)}\n`,
  );
}

const CASES: Case[] = [
  // C1
  {
    check: 'C1',
    detail: 'belongs to the justin-sdk sweep',
    make: (w) => {
      git(w.wt, ['branch', '-m', 'worktree-sdk-sweep-20261222']);
    },
    name: '[NC-sweep] a worktree the SDK sweep owns',
  },
  {
    check: 'C1',
    detail: 'leads to another repo',
    make: (w) => {
      const other = initRepo(w.sb, 'other', {'x.txt': 'x\n'});
      writeFileSync(join(w.wt, '.git'), `gitdir: ${join(other, '.git')}\n`);
    },
    name: '[NC-link] a folder whose .git leads to another repo',
  },
  // C2
  {
    check: 'C2',
    detail: '1 not proven on main',
    make: (w) => {
      commit(w.wt, 'c.txt', 'c\n');
    },
    name: '[NC-commits] a commit that is nowhere else',
  },
  {
    check: 'C2',
    detail: 'merges with content of their own: 1',
    make: (w) => {
      // Both sides' patches are in main, so git cherry lists no missing one.
      const mine = commit(w.wt, 'c.txt', 'c\n');
      git(w.wt, ['checkout', '-q', '-b', 'side', 'main']);
      const side = commit(w.wt, 'd.txt', 'd\n');
      git(w.wt, ['checkout', '-q', 'done']);
      git(w.wt, ['merge', '-q', '--no-ff', '--no-commit', 'side']);
      write(w.wt, 'only-in-the-merge.txt', 'resolved by hand\n');
      git(w.wt, ['add', 'only-in-the-merge.txt']);
      git(w.wt, ['commit', '-qm', 'merge side']);
      commit(w.primary, 'other.txt', 'main moved\n');
      git(w.primary, ['cherry-pick', mine, side]);
    },
    name: '[NC-merge] a merge commit, which git cherry never lists',
  },
  {
    check: 'C2',
    detail: 'the remote does not have them',
    make: (w) => {
      const bare = pushed(w);
      git(bare, ['update-ref', '-d', 'refs/heads/done']);
    },
    name: '[NC-remote] a branch deleted on the remote since it was pushed',
  },
  {
    check: 'C2',
    detail: 'the remote could not be asked',
    make: (w) => {
      pushed(w);
      git(w.primary, [
        'remote',
        'set-url',
        'origin',
        join(w.sb.path, 'gone.git'),
      ]);
    },
    name: '[NC-remote-down] a remote that does not answer',
  },
  {
    check: 'C2',
    detail: 'the remote does not have them',
    make: (w) => {
      commit(w.wt, 'c.txt', 'c\n');
      git(w.primary, ['remote', 'add', 'self', w.primary]);
      git(w.primary, ['config', 'branch.done.remote', 'self']);
      git(w.primary, ['config', 'branch.done.merge', 'refs/heads/done']);
    },
    name: '[NC-self-remote] a remote that is this very repo',
  },
  // C3
  {
    check: 'C3',
    detail: 'detached and is not in main',
    make: (w) => {
      cherryPicked(w);
      git(w.wt, ['checkout', '-q', '--detach']);
      git(w.primary, ['branch', '-D', 'done']);
    },
    name: '[NC-detached] a detached HEAD that main holds only as a patch',
  },
  // C4
  {
    check: 'C4',
    detail: 'a rebase is paused',
    make: pausedRebase,
    name: '[NC-progress] a paused rebase with a clean tree',
  },
  {
    check: 'C4',
    detail: 'lint-staged_unstaged.patch',
    make: (w) => {
      write(privateDir(w), 'lint-staged_unstaged.patch', 'my edits\n');
    },
    name: '[NC-private-patch] edits lint-staged set aside in the private folder',
  },
  {
    check: 'C4',
    detail: 'holds notes.txt',
    make: (w) => {
      write(privateDir(w), 'notes.txt', 'mine\n');
    },
    name: '[NC-private-name] a file nobody knows in the private folder',
  },
  {
    check: 'C4',
    detail: 'refs/worktree/mine',
    make: (w) => {
      git(w.wt, ['update-ref', 'refs/worktree/mine', 'HEAD']);
    },
    name: '[NC-private-ref] a ref only this worktree has',
  },
  // C5
  {
    check: 'C5',
    detail: 'a.txt',
    make: (w) => {
      git(w.wt, ['update-index', '--assume-unchanged', 'a.txt']);
      write(w.wt, 'a.txt', 'edited\n');
    },
    name: '[NC-hidden] an edit hidden by assume-unchanged',
  },
  {
    check: 'C5',
    detail: 'a.txt',
    make: (w) => {
      git(w.wt, ['update-index', '--skip-worktree', 'a.txt']);
      write(w.wt, 'a.txt', 'edited\n');
    },
    name: '[NC-hidden] an edit hidden by skip-worktree',
  },
  // C6
  {
    check: 'C6',
    detail: '2 uncommitted or untracked paths: a.txt, new.txt',
    make: (w) => {
      write(w.wt, 'new.txt', 'new\n');
      write(w.wt, 'a.txt', 'changed\n');
    },
    name: '[NC-dirty] a changed and an untracked file, both named',
  },
  {
    check: 'C6',
    detail: 'bun.lock, package.json',
    make: (w) => {
      write(w.wt, 'bun.lock', 'new lock\n');
      write(w.wt, 'package.json', '{"dependencies": {"x": "1"}}\n');
    },
    name: '[NC-lock-with-manifest] a bun.lock changed together with package.json',
  },
  {
    check: 'C6',
    detail: '1 uncommitted or untracked path: bun.lock',
    make: (w) => {
      write(w.wt, 'bun.lock', 'new lock\n');
      git(w.wt, ['add', 'bun.lock']);
    },
    name: '[NC-lock-staged] a bun.lock somebody staged',
  },
  // C7
  {
    check: 'C7',
    detail: 'artifacts/clone/ is a git repository of its own',
    make: (w) => {
      declareArtifacts(w);
      git(w.sb.path, ['init', '-q', join(w.wt, 'artifacts/clone')]);
      write(w.wt, 'artifacts/clone/work.txt', 'x\n');
    },
    name: '[NC-nested] a repository in a folder that may otherwise go',
  },
  {
    check: 'C7',
    detail: 'artifacts/bare/',
    make: (w) => {
      declareArtifacts(w);
      git(w.sb.path, ['init', '-q', '--bare', join(w.wt, 'artifacts/bare')]);
    },
    name: '[NC-bare] a bare repository, which has no .git',
  },
  {
    check: 'C7',
    detail: 'a worktree of another repo',
    make: (w) => {
      const other = initRepo(w.sb, 'other', {'x.txt': 'x\n'});
      git(other, [
        'worktree',
        'add',
        '-q',
        '-b',
        'away',
        join(w.wt, 'tmp/away'),
      ]);
    },
    name: '[NC-foreign] a worktree of another repo, in tmp/',
  },
  {
    check: 'C7',
    detail: 'another worktree of this repo',
    make: (w) => {
      git(w.primary, [
        'worktree',
        'add',
        '-q',
        '-b',
        'inner',
        join(w.wt, 'tmp/inner'),
        'main',
      ]);
    },
    name: '[NC-nested] another worktree in an ignored folder',
  },
  // C8
  {
    check: 'C8',
    detail: 'ignored inside it: .env',
    make: (w) => {
      submoduleWorld(w);
      write(w.wt, 'sub/.env', 'SECRET=1\n');
    },
    name: '[NC-sub-ignored] an ignored file inside a submodule',
  },
  {
    check: 'C8',
    detail: 'what no submodule in the tree uses: sub',
    make: (w) => {
      submoduleWorld(w);
      commit(join(w.wt, 'sub'), 'only-here.txt', 'x\n');
      git(join(w.wt, 'sub'), ['checkout', '-q', '--detach', 'HEAD~1']);
      git(w.primary, ['rm', '-q', '-f', 'sub']);
      git(w.primary, ['commit', '-qm', 'drop the submodule']);
      git(w.wt, ['submodule', 'deinit', '-q', '-f', 'sub']);
      git(w.wt, ['merge', '-q', '--ff-only', 'main']);
    },
    name: '[NC-modules] a commit in the repository of a submodule no longer in the tree',
  },
  // C9
  {
    check: 'C9',
    detail: '.env.local: 1 file',
    make: (w) => {
      write(w.wt, '.env.local', 'KEY=mine\n');
    },
    name: '[NC-unknown] an ignored file nothing explains',
  },
  {
    check: 'C9',
    detail: 'Claude Code did not make',
    folder: 'elsewhere',
    make: (w) => {
      git(w.primary, ['config', 'advice.addEmbeddedRepo', 'false']);
      write(w.wt, 'tmp/notes.md', 'mine\n');
    },
    name: '[NC-claude-made] a tmp/ in a worktree Claude Code did not make',
  },
  {
    check: 'C9',
    detail: `holds built things: build/${APP.replace('/My.app/My', '/My.app')}`,
    files: EXPO,
    make: (w) => {
      write(w.wt, `ios/build/${APP}`, 'app\n');
    },
    name: '[NC-built] an Expo ios/ holding an app built for a device',
  },
  {
    check: 'C9',
    detail: 'holds built things: DerivedData/Build/Products/Release/My.app',
    make: (w) => {
      derivedData(w.wt, 'build/DerivedData');
      write(
        w.wt,
        'build/DerivedData/Build/Products/Release/My.app/Contents/x',
        'app\n',
      );
    },
    name: '[NC-built] derived data holding a Mac app',
  },
  {
    check: 'C9',
    detail: 'holds built things: Screens/Build/Products/Release/X.app',
    make: (w) => {
      // `mac-build --skip-prebuild` puts a real Mac app there.
      derivedData(w.wt, '.xcode-derived-data/Screens');
      write(
        w.wt,
        '.xcode-derived-data/Screens/Build/Products/Release/X.app/Contents/MacOS/X',
        'app\n',
      );
    },
    name: '[NC-built] [NC-deep] a Mac app in .xcode-derived-data, one level deeper',
  },
  {
    check: 'C9',
    detail: 'My.app.dSYM',
    make: (w) => {
      derivedData(w.wt, 'build/DerivedData');
      write(
        w.wt,
        'build/DerivedData/Build/Products/Release-iphoneos/My.app.dSYM/x',
        'x\n',
      );
    },
    name: '[NC-built] [NC-built-symbols] derived data holding debug symbols',
  },
  {
    check: 'C9',
    detail: 'build/: 5 files',
    make: (w) => {
      derivedData(w.wt, 'build/DerivedData');
      write(w.wt, 'build/release-notes.md', 'mine\n');
      write(w.wt, 'build/installer/My', 'mine\n');
    },
    name: '[NC-shape] a build/ that holds more than derived data',
  },
  {
    check: 'C9',
    detail: 'ios/: 1 file',
    files: {'app.json': '{"name": "not expo"}\n'},
    make: (w) => {
      write(w.wt, 'ios/Podfile', 'edited by hand\n');
    },
    name: '[NC-expo] an ios/ with no Expo config beside it',
  },
  {
    check: 'C9',
    detail: 'target/: 1 file',
    make: (w) => {
      write(w.wt, 'target/debug/out', 'x\n');
    },
    name: '[NC-beside] a target/ with no tracked Cargo.toml',
  },
  // C10
  {
    check: 'C10',
    detail: 'src/ is read-only',
    make: (w) => {
      chmodSync(join(w.wt, 'src'), 0o555);
    },
    name: '[NC-read-only] a folder whose files cannot be deleted',
  },
  {
    check: 'C10',
    detail: 'node_modules/pkg/index.js is locked',
    make: (w) => {
      execFileSync('/usr/bin/chflags', [
        'uchg',
        join(w.wt, 'node_modules/pkg/index.js'),
      ]);
    },
    name: '[NC-uchg] a locked file, even in node_modules',
  },
  // C11
  {
    check: 'C11',
    detail: 'pid 77 (zsh): cwd',
    make: (w) => handles([{path: join(w.wt, 'src')}]),
    name: '[NC-process] a process working inside',
  },
  {
    check: 'C11',
    detail: 'open .claude/.cc-writes',
    make: (w) => handles([{fd: '12r', path: join(w.wt, '.claude/.cc-writes')}]),
    name: '[NC-own] another process holding .claude/.cc-writes',
  },
  {
    check: 'C11',
    detail: 'open .claude/.cc-writes',
    make: (w) => {
      register(w, {cwd: w.primary, pid: LIVE_PID});
      return handles([
        {fd: '12r', path: join(w.wt, '.claude/.cc-writes'), pid: LIVE_PID},
      ]);
    },
    name: '[NC-parked] a Claude process that left a worktree used in the last 3 days',
  },
  {
    check: 'C11',
    detail: 'watchman',
    make: (w) =>
      handles([{command: 'watchman', fd: '9r', path: join(w.wt, 'a.txt')}]),
    name: '[NC-watchman] watchman holding a file',
  },
  // C12
  {
    check: 'C12',
    detail: 'works in it',
    make: (w) => {
      register(w, {cwd: join(w.wt, 'src'), pid: LIVE_PID});
    },
    name: '[NC-registry] a live Claude session whose folder is inside',
  },
  {
    check: 'C12',
    detail: 'does not say which folder',
    make: (w) => {
      register(w, {pid: LIVE_PID});
    },
    name: '[NC-no-cwd] a live Claude session with no folder recorded',
  },
  ...[
    [
      `claude agent agent-1 (pid ${LIVE_PID} start ${START})`,
      'a live Claude process',
    ],
    [
      `claude session x (pid ${LIVE_PID} start Tue Dec  22 16:15:30 2026)`,
      'a live Claude process',
    ],
    [
      `claude session x (pid ${LIVE_PID} start 2026-12-22 16:15:30)`,
      'a process with that pid exists',
    ],
    [
      `claude session x (pid ${LIVE_PID} start Tue Dec 22 08:15:30 2026)`,
      'a process with that pid exists',
    ],
    [`claude session x (pid ${DEAD_PID})`, 'git has it locked'],
    [`claude  session x (pid ${DEAD_PID} start ${START})`, 'git has it locked'],
    ['on a USB disk', 'git has it locked: on a USB disk'],
  ].map(([reason = '', detail = '']) => ({
    check: 'C12',
    detail,
    make: (w: World) => {
      lock(w, reason);
    },
    name: `[NC-lock]${detail === 'a process with that pid exists' ? ' [NC-lock-spelling]' : ''} the lock "${reason}"`,
  })),
  // C13
  {
    check: 'C13',
    detail: 'com.x.plist points into it',
    make: (w) => {
      write(
        w.home,
        'Library/LaunchAgents/com.x.plist',
        `<string>${w.wt}/run.sh</string>`,
      );
    },
    name: '[NC-pointer] a launch agent that runs from it',
  },
  {
    check: 'C13',
    detail: 'mcpServers',
    make: (w) => {
      write(
        w.home,
        '.claude.json',
        JSON.stringify({mcpServers: {x: {command: join(w.wt, 'mcp.ts')}}}),
      );
    },
    name: '[NC-pointer] an MCP server that runs from it',
  },
  {
    check: 'C13',
    detail: '.local/bin/tool points into it',
    make: (w) => {
      mkdirSync(join(w.home, '.local/bin'), {recursive: true});
      symlinkSync(join(w.wt, 'a.txt'), join(w.home, '.local/bin/tool'));
    },
    name: '[NC-link-in] a command linked to it',
  },
  {
    check: 'C13',
    detail: 'node_modules/linked points into it',
    make: (w) => {
      mkdirSync(join(w.primary, 'node_modules'));
      symlinkSync(join(w.wt, 'src'), join(w.primary, 'node_modules/linked'));
    },
    name: '[NC-main-link] a link in the main checkout',
  },
  {
    check: 'C13',
    detail: '.git/config points into it',
    make: (w) => {
      git(w.primary, ['config', 'core.hooksPath', join(w.wt, '.husky')]);
    },
    name: '[NC-main-link] a hooks path of the repo',
  },
  // C17
  {
    check: 'C17',
    detail: 'the open bead hb-1 (Compare the runs) names tmp in it',
    make: (w) => {
      write(w.wt, 'tmp/bench-before/x', 'paid run\n');
      openBead(w, 'tmp/bench-before/x in the done worktree');
    },
    name: '[NC-needed] an open bead that names the worktree and an entry of its tmp/',
  },
  {
    check: 'C17',
    detail: 'names artifacts in it',
    make: (w) => {
      declareArtifacts(w);
      write(w.wt, 'artifacts/other', 'x\n');
      openBead(w, 'the ledger is in done/artifacts/ledger, keep it');
    },
    name: '[NC-needed-path] an open bead that names <worktree>/<folder>/',
  },
  {
    check: 'C17',
    detail: 'issues.jsonl',
    make: (w) => {
      write(w.home, 'Dev/home-base/.beads/issues.jsonl', '{"id": \n');
    },
    name: '[NC-bad-beads] a beads file that cannot be read',
  },
  {
    check: 'C17',
    detail: 'on the keep list of the user config: the only copy',
    make: (w) => {
      write(
        w.sb.path,
        'config/justin-sdk/config.json',
        JSON.stringify({
          componentConfig: {
            'worktree-retire': {keep: {'primary/done': 'the only copy'}},
          },
        }),
      );
    },
    name: '[NC-keep] the keep list',
  },
  // C14, C15
  {
    args: {idle: true},
    check: 'C14',
    detail: 'less than 3 days ago: src/kept.txt',
    make: (w) => {
      utimesSync(join(w.wt, 'src/kept.txt'), IDLE_SOON, IDLE_SOON);
      return {now: IDLE_LATER};
    },
    name: '[NC-idle] a tracked file written 2 days before the sweep',
  },
  {
    args: {idle: true},
    check: 'C15',
    detail: 'open requests or questions: x-1',
    make: (w) => {
      const slug = w.wt.replace(/[^a-zA-Z0-9]/gu, '-');
      write(w.home, `.claude/projects/${slug}/s-1.jsonl`, '{}\n');
      write(
        w.primary,
        '.beads/issues.jsonl',
        [
          {id: 'x-1', labels: ['request', 'sid:s-1'], status: 'open'},
          {id: 'x-2', labels: ['request', 'sid:s-1'], status: 'closed'},
          {id: 'x-3', labels: ['fyi', 'sid:s-1'], status: 'open'},
        ]
          .map((issue) => JSON.stringify(issue))
          .join('\n'),
      );
      return {now: IDLE_LATER};
    },
    name: '[NC-open-work] a session of it with an open request',
  },
];

describe('one thing wrong: only that check holds it', () => {
  for (const c of CASES) {
    test(`${c.check} ${c.name}`, async () => {
      const w = world({files: c.files, folder: c.folder});
      const seams = c.make(w) ?? {};
      const evidence = await evidenceOf(w, {...c.args, seams});
      const said = evidence.holds.map((entry) => entry.detail).join('\n');
      expect(said).toContain(c.detail);
      expect(checksOf(evidence)).toEqual([c.check]);
      expect(evidence.verdict).toBe('held');
      // Only C6, C7, C9, what a bead names (C17) and lint-staged's patch (C4). Of
      // C7 not a worktree some repo has registered (home-base-qxz04.31.8, K1).
      expect(evidence.acceptKey != null).toBe(
        (['C6', 'C7', 'C9'].includes(c.check) &&
          !(c.check === 'C7' && c.detail.includes('worktree of'))) ||
          /\[NC-(?:needed|needed-path|private-patch)\]/u.test(c.name),
      );
    }, 60_000);
  }

  test('C1 [NC-runs-from] the folder this command runs from, and the main checkout', async () => {
    const w = world();
    const before = process.cwd();
    process.chdir(join(w.wt, 'src'));
    try {
      const evidence = await evidenceOf(w);
      expect(evidence.holds).toEqual([
        {
          acceptKey: null,
          check: 'C1',
          detail:
            'this command runs from it. In Claude Code, leave it with ExitWorktree (action: keep) first, then run finish from the main checkout',
        },
      ]);
    } finally {
      process.chdir(before);
    }
    const main = await evidenceOf(w, {paths: [w.primary]});
    expect(main.holds.map((h) => h.detail)).toEqual(['main checkout']);
  }, 60_000);
});

describe('nothing wrong: eligible', () => {
  const FINE: Pick<Case, 'files' | 'make' | 'name'>[] = [
    {
      make: () => undefined,
      name: 'as made, with node_modules and a beads database',
    },
    {make: cherryPicked, name: 'commits whose patches are in main'},
    {
      make: (w) => {
        commit(w.wt, 'c.txt', 'c\n');
        commit(w.wt, 'd.txt', 'd\n');
        // One squashed commit: no patch of the branch has an equal in main.
        write(w.primary, 'c.txt', 'c\n');
        git(w.primary, ['add', 'c.txt']);
        commit(w.primary, 'd.txt', 'd\n');
      },
      name: 'commits whose files are in main',
    },
    {
      make: (w) => {
        cherryPicked(w);
        git(w.wt, ['merge', '-q', '--no-ff', '-m', 'merge main', 'main']);
      },
      name: 'a merge of main with nothing of its own',
    },
    {
      make: (w) => {
        pushed(w);
      },
      name: 'a branch the remote has now',
    },
    {
      make: (w) => {
        git(w.wt, ['checkout', '-q', '--detach']);
      },
      name: 'a detached HEAD in main',
    },
    {
      make: (w) => {
        write(w.wt, 'tmp/run/log.txt', 'a log\n');
      },
      name: 'a tmp/ only Claude used',
    },
    {
      make: (w) => {
        derivedData(w.wt, 'build/DerivedData');
        derivedData(w.wt, 'build/install/DerivedData');
        derivedData(w.wt, '.xcode-derived-data/Screens');
        // Inside a checkout Xcode writes a RELATIVE WorkspacePath.
        write(
          w.wt,
          '.xcode-derived-data/Screens/info.plist',
          '<key>WorkspacePath</key><string>../../ios/Screens.xcworkspace</string>\n',
        );
        write(
          w.wt,
          'build/DerivedData/Build/Products/Debug-iphonesimulator/My.app/My',
          'sim\n',
        );
        write(
          w.wt,
          'build/DerivedData/Build/Products/Debug/T.xctest.dSYM/x',
          'x\n',
        );
      },
      name: 'derived data with a simulator app only',
    },
    {
      files: {...EXPO, 'Package.swift': '//\n'},
      make: (w) => {
        write(w.wt, 'ios/Podfile', 'made by expo\n');
        write(w.wt, '.expo/state.json', '{}\n');
        write(w.wt, '.build/debug/x.o', 'o\n');
        git(w.sb.path, [
          ...['clone', '-q', w.primary, join(w.wt, '.build/checkouts/pkg')],
        ]);
      },
      name: 'Expo and SwiftPM output, a fetched package’s own clone included',
    },
    {
      make: (w) => {
        write(w.primary, '.env.local', 'KEY=1\n');
        write(w.wt, '.env.local', 'KEY=1\n');
      },
      name: 'an .env.local the main checkout has too',
    },
    {
      make: (w) => {
        declareArtifacts(w);
        write(w.wt, 'artifacts/report.html', 'made\n');
      },
      name: 'a folder the user config declares',
    },
    {
      make: (w) => {
        // A longer sibling's path is not this worktree's.
        write(w.home, 'Library/LaunchAgents/com.x.plist', `${w.wt}-2/run.sh`);
        register(w, {cwd: w.wt, pid: DEAD_PID});
        git(w.primary, ['stash', 'list']);
      },
      name: 'a launch agent of a sibling, and a dead session',
    },
    {
      make: (w) => {
        register(w, {cwd: w.primary, pid: LIVE_PID});
        return {
          ...handles([
            {fd: '12r', path: join(w.wt, '.claude/.cc-writes'), pid: LIVE_PID},
          ]),
          now: IDLE_LATER,
        };
      },
      name: '[NC-left] F2: a live Claude process that works elsewhere, after 3 idle days',
    },
    {
      files: {'app.json': '{"expo": {}}\n'},
      make: (w) => {
        write(w.wt, 'ios/Pods/Expo.xcframework/ios-arm64/E.dSYM/x', '1');
        write(w.wt, 'node_modules/pkg/P.dSYM/x', '1');
      },
      name: '[NC-shipped] F1: debug symbols a package ships',
    },
    {
      make: (w) => {
        write(w.wt, '.detox-build/client-stamp.json', '{}');
        write(w.wt, '.detox-build/info.plist', 'x');
      },
      name: '[NC-client-stamp] F3: client-stamp.json beside derived data',
    },
    {
      make: (w) => {
        declareArtifacts(w);
        initRepo(w.sb, 'pkg-src', {'x.txt': 'x\n'});
        git(w.sb.path, [
          ...['clone', '-q', join(w.sb.path, 'pkg-src')],
          join(w.wt, 'artifacts/dd/SourcePackages/checkouts/pkg'),
        ]);
      },
      name: '[NC-swiftpm] F4: a package clone in a declared folder',
    },
    {
      make: (w) => {
        write(w.wt, 'tmp/bench-before/x', 'x\n');
        openBead(w, 'tmp/bench-before/x in the done worktree', 'closed');
        openBead(
          w,
          'tmp/bench-before/x in the undone worktree',
          'open',
          'hb-2',
        );
      },
      name: 'C17: a closed bead, and one about a worktree of another name',
    },
    {
      make: (w) =>
        handles([
          {command: 'watchman', fd: '9r', path: w.wt},
          {
            command: '2.1.360',
            fd: '12r',
            path: join(w.wt, 'src/.claude/.cc-writes'),
            pid: 50,
            ppid: 1,
          },
          {command: 'bun', fd: 'cwd', path: '/', pid: process.pid, ppid: 50},
        ]),
      name: 'watchman on folders, and our own Claude process’s .cc-writes',
    },
  ];
  for (const c of FINE) {
    test(
      c.name,
      async () => {
        const w = world({files: c.files});
        const seams = c.make(w) ?? {};
        const evidence = await evidenceOf(w, {seams});
        expect(evidence.holds).toEqual([]);
        expect(evidence.verdict).toBe('eligible');
      },
      60_000,
    );
  }
});

describe('eligible, with a step to do first', () => {
  test('C6 [NC-bun-lock] a bun.lock that only `bun install` rewrote; its patch is kept', async () => {
    const w = world();
    write(w.wt, 'bun.lock', 'new lock\n');
    const evidence = await evidenceOf(w);
    expect(evidence.holds).toEqual([]);
    expect(evidence.bunLockDiff).toContain('-old lock\n+new lock');
    expect(evidence.preparations.map((p) => p.kind)).toEqual([
      'drop bun.lock change',
    ]);
    expect(evidence.verdict).toBe('eligible');
  }, 60_000);

  test('C16 [NC-reflog] a commit only its reflog names', async () => {
    const w = world();
    const lost = commit(w.wt, 'c.txt', 'c\n');
    git(w.wt, ['reset', '-q', '--hard', 'HEAD~1']);
    const evidence = await evidenceOf(w);
    expect(evidence.holds).toEqual([]);
    expect(evidence.reflogOnly).toEqual({ok: true, value: [lost]});
    expect(evidence.preparations.map((p) => p.kind)).toEqual(['keep commits']);
  }, 60_000);

  test('C12 [NC-stale] a lock whose process is gone', async () => {
    const w = world();
    lock(w, `claude session x (pid ${DEAD_PID} start ${START})`);
    const evidence = await evidenceOf(w);
    expect(evidence.holds).toEqual([]);
    expect(evidence.preparations.map((p) => p.kind)).toEqual([
      'clear stale lock',
    ]);
  }, 60_000);
});

describe('tmp/ in a worktree Claude Code made', () => {
  test('[NC-tmp-notes] may go: every file is listed, and what a person may want is noted', async () => {
    const w = world();
    write(w.wt, 'tmp/log.txt', 'a log\n');
    write(w.wt, 'src/tmp/deep/photo.jpg', 'jpg\n');
    write(w.wt, 'tmp/My.xcarchive/Info.plist', 'x\n');
    git(w.sb.path, ['init', '-q', join(w.wt, 'tmp/clone')]);
    execFileSync('/usr/bin/xattr', [
      '-w',
      'com.apple.quarantine',
      '0081;0;Safari;',
      join(w.wt, 'src/tmp/deep/photo.jpg'),
    ]);
    const evidence = await evidenceOf(w);
    expect(evidence.holds).toEqual([]);
    expect(evidence.verdict).toBe('eligible');
    expect(evidence.notes.sort()).toEqual([
      'src/tmp/: 1 file downloaded or received: deep/photo.jpg',
      'tmp/: holds built things: My.xcarchive',
      'tmp/clone/ is a git repository of its own, in tmp/',
    ]);
    if (evidence.ignored?.ok !== true) throw new Error('not read');
    const listed = evidence.ignored.value.tmp.flatMap((folder) => folder.list);
    const photo = listed.find((file) => file.path.endsWith('photo.jpg'));
    expect(photo).toMatchObject({bytes: 4, path: 'src/tmp/deep/photo.jpg'});
    expect(Date.parse(photo?.date ?? '')).toBeGreaterThan(0);
    expect(listed.map((file) => file.path)).toContain('tmp/log.txt');
  }, 60_000);
});

describe('a check that cannot run is a hold', () => {
  const failed = (why: string) => ({
    error: why,
    signal: null,
    status: null,
    stderr: '',
    stdout: '',
  });
  const BLIND: {
    checks: string[];
    detail: string;
    make: (w: World) => PlanSeams | void;
    name: string;
  }[] = [
    {
      checks: ['C11'],
      detail: 'lsof: denied',
      make: () => ({readProcesses: () => ({error: 'lsof: denied', ok: false})}),
      name: '[NC-lsof] lsof fails',
    },
    {
      checks: ['C12'],
      detail: 'ps could not run',
      make: () => ({runPs: () => failed('operation not permitted')}),
      name: '[NC-ps] ps fails, as in the Claude Code sandbox',
    },
    {
      checks: ['C12'],
      detail: 'did not list pid 1',
      make: () => ({
        runPs: () => ({...PS([]), stdout: `${process.pid} Ss ${START}\n`}),
      }),
      name: '[NC-pid-1] ps lists only our own processes',
    },
    {
      checks: ['C12'],
      detail: 'whether that process lives is unknown',
      make: (w) => {
        lock(w, `claude session x (pid ${DEAD_PID} start ${START})`);
        return {runPs: () => failed('operation not permitted')};
      },
      name: '[NC-lock-ps] a lock while ps fails',
    },
    {
      checks: ['C12'],
      detail: 'does not exist',
      make: (w) => {
        w.env.CLAUDE_CONFIG_DIR = join(w.sb.path, 'no-such-config');
      },
      name: '[NC-no-registry] no session registry',
    },
    {
      checks: ['C12'],
      detail: '5.json is not JSON',
      make: (w) => {
        write(w.home, '.claude/sessions/5.json', '{half');
      },
      name: '[NC-bad-registry] an unreadable registry entry',
    },
    {
      checks: ['C5', 'C6', 'C8', 'C9'],
      detail: 'index',
      make: (w) => {
        writeFileSync(join(privateDir(w), 'index'), 'not an index');
      },
      name: '[NC-git] git status fails',
    },
    {
      checks: ['C10', 'C7'],
      detail: 'Permission denied',
      make: (w) => {
        write(w.wt, 'src/closed/x', 'x\n');
        git(w.wt, ['add', 'src/closed/x']);
        git(w.wt, ['commit', '-qm', 'x']);
        git(w.primary, ['merge', '-q', '--ff-only', 'done']);
        mkdirSync(join(w.wt, 'src/empty/closed'), {recursive: true});
        chmodSync(join(w.wt, 'src/empty/closed'), 0o200);
      },
      name: '[NC-unreadable] a folder that cannot be read, which git status only warns about',
    },
    {
      checks: ['C16'],
      detail: 'unreadable line',
      make: (w) => {
        write(privateDir(w), 'logs/HEAD', 'garbage\n');
      },
      name: '[NC-bad-reflog] a reflog that does not read',
    },
    {
      checks: ['C13'],
      detail: 'JSON',
      make: (w) => {
        write(w.home, '.claude.json', '{half');
      },
      name: '[NC-bad-pointer] a config that does not read',
    },
  ];
  for (const c of BLIND) {
    test(
      c.name,
      async () => {
        const w = world();
        const seams = c.make(w) ?? {};
        const evidence = await evidenceOf(w, {seams});
        expect(evidence.holds.map((h) => h.detail).join('\n')).toContain(
          c.detail,
        );
        expect(checksOf(evidence)).toEqual(c.checks);
        expect(evidence.verdict).toBe('held');
        expect(evidence.acceptKey).toBeNull();
      },
      60_000,
    );
  }

  test('`mount` lines read whole, or not at all', () => {
    expect(
      parseMounts('/dev/disk3s1 on /Volumes/My Disk (apfs, local)\n'),
    ).toEqual({ok: true, value: ['/Volumes/My Disk']});
    expect(parseMounts('').ok).toBe(false);
    expect(parseMounts('strange\n').ok).toBe(false);
  });
});

/** The design's five: plain `git worktree remove` succeeds and the content is gone. */
describe('what git deletes in silence, the plan holds or names', () => {
  const LOSSES: {
    /** The check that holds it, or the step the plan names. */
    found: string;
    make: (w: World) => string | void;
    name: string;
  }[] = [
    {
      found: 'C9',
      make: (w) => write(w.wt, '.env.local', 'KEY=mine\n'),
      name: 'an ignored file',
    },
    {
      found: 'C5',
      make: (w) => {
        git(w.wt, ['update-index', '--assume-unchanged', 'a.txt']);
        write(w.wt, 'a.txt', 'edited\n');
      },
      name: 'an edit hidden by assume-unchanged',
    },
    {found: 'C4', make: pausedRebase, name: 'a paused rebase'},
    {
      found: 'C7',
      make: (w) => {
        git(w.primary, [
          'worktree',
          'add',
          '-q',
          '-b',
          'inner',
          join(w.wt, 'tmp/inner'),
          'main',
        ]);
        write(w.wt, 'tmp/inner/work.txt', 'only here\n');
      },
      name: 'a nested worktree with work in it',
    },
    {
      found: 'keep commits',
      make: (w) => {
        // Detached, so the branch's own reflog, which stays, never names it.
        git(w.wt, ['checkout', '-q', '--detach']);
        const lost = commit(w.wt, 'c.txt', 'c\n');
        git(w.wt, ['checkout', '-q', 'done']);
        return lost;
      },
      name: 'a commit only the reflog names',
    },
  ];
  for (const c of LOSSES) {
    test(
      c.name,
      async () => {
        const w = world();
        const lost = c.make(w);
        const evidence = await evidenceOf(w);
        const found: string[] = [
          ...evidence.holds.map((entry) => entry.check),
          ...evidence.preparations.map((entry) => entry.kind),
        ];
        expect(found).toEqual([c.found]);
        git(w.primary, ['worktree', 'remove', w.wt]);
        expect(existsSync(w.wt)).toBe(false);
        expect(existsSync(privateDir(w))).toBe(false);
        if (lost != null) {
          const reachable = git(w.primary, ['rev-list', '--all', '--reflog']);
          expect(reachable).not.toContain(lost);
        }
      },
      60_000,
    );
  }
});

describe('C6: the change is kept, and its key vouches for all of it', () => {
  const same = new Date(5000);
  test('[NC-key-diff] a tracked file edited again', async () => {
    const w = world();
    write(w.wt, 'a.txt', 'edit 1\n');
    const first = await evidenceOf(w);
    expect(first.changes).toMatchObject({diffCut: false, untracked: []});
    expect(first.changes?.diff).toContain('-one\n+edit 1');
    expect((await evidenceOf(w)).acceptKey).toBe(first.acceptKey);
    write(w.wt, 'a.txt', 'edit 2\n');
    expect((await evidenceOf(w)).acceptKey).not.toBe(first.acceptKey);
  }, 60_000);

  test('[NC-key-index] another version staged under the same file', async () => {
    const w = world();
    const staged = async (text: string) => {
      write(w.wt, 'a.txt', text);
      git(w.wt, ['add', 'a.txt']);
      write(w.wt, 'a.txt', 'on disk\n');
      return await evidenceOf(w);
    };
    const first = await staged('staged 1\n');
    const second = await staged('staged 2\n');
    expect(second.changes).toEqual(first.changes);
    expect(second.acceptKey).not.toBe(first.acceptKey);
  }, 60_000);

  test('[NC-key-untracked] a new file with other bytes, the same size and time', async () => {
    const w = world();
    const made = async (text: string) => {
      write(w.wt, 'new.bin', text);
      utimesSync(join(w.wt, 'new.bin'), same, same);
      return await evidenceOf(w);
    };
    const first = await made('aaaa');
    expect(first.changes?.untracked).toEqual([{bytes: 4, path: 'new.bin'}]);
    expect((await made('bbbb')).acceptKey).not.toBe(first.acceptKey);
  }, 60_000);

  test('[NC-diff-cut] a patch over 200 kB is cut, says so, and is still all in the key', async () => {
    const w = world();
    const big = async (end: string) => {
      write(w.wt, 'a.txt', `${'x'.repeat(250_000)}${end}\n`);
      return await evidenceOf(w);
    };
    const first = await big('1');
    expect(first.changes?.diffCut).toBe(true);
    expect(first.changes?.diff.length).toBe(200_000);
    expect(first.changes?.diffBytes).toBeGreaterThan(250_000);
    const second = await big('2');
    expect(second.changes?.diff.slice(500)).toBe(
      first.changes?.diff.slice(500),
    );
    expect(second.acceptKey).not.toBe(first.acceptKey);
  }, 60_000);
});

describe('accept keys and beads', () => {
  test('[NC-accept] a key changes when what was found changes', async () => {
    const w = world();
    write(w.wt, '.env.local', 'KEY=1\n');
    const first = (await evidenceOf(w)).acceptKey;
    expect((await evidenceOf(w)).acceptKey).toBe(first);
    write(w.wt, '.env.local', 'KEY=2\n');
    utimesSync(join(w.wt, '.env.local'), new Date(5000), new Date(5000));
    expect((await evidenceOf(w)).acceptKey).not.toBe(first);
    // One hold that cannot be accepted takes the key away.
    commit(w.wt, 'c.txt', 'c\n');
    expect((await evidenceOf(w)).acceptKey).toBeNull();
  }, 60_000);

  test('[NC-history] br’s snapshots are copied only when main lacks something', async () => {
    const w = world();
    const paths = async () => {
      const {beads} = await evidenceOf(w);
      return beads?.ok === true ? beads.value.map((file) => file.path) : null;
    };
    const bead = (id: string, day: number) =>
      `${JSON.stringify({id, updated_at: `2026-12-0${day}T00:00:00Z`})}\n`;
    expect(await paths()).toEqual(['.beads/beads.db']);
    execFileSync('/bin/rm', [join(w.wt, '.beads/beads.db')]);
    write(w.primary, '.beads/issues.jsonl', bead('a', 5));
    write(
      w.wt,
      '.beads/.br_history/issues.20261201_000000_1.jsonl',
      bead('z', 9),
    );
    write(
      w.wt,
      '.beads/.br_history/issues.20261202_000000_1.jsonl',
      bead('a', 4),
    );
    expect(await paths()).toEqual([]);
  }, 60_000);

  test('[NC-history-new] a snapshot newer than main is copied', async () => {
    const w = world();
    execFileSync('/bin/rm', [join(w.wt, '.beads/beads.db')]);
    write(
      w.primary,
      '.beads/issues.jsonl',
      '{"id":"a","updated_at":"2026-12-05T00:00:00Z"}\n',
    );
    write(
      w.wt,
      '.beads/.br_history/issues.20261202_000000_1.jsonl',
      '{"id":"a","updated_at":"2026-12-06T00:00:00Z"}\n',
    );
    const {beads} = await evidenceOf(w);
    expect(beads).toMatchObject({
      ok: true,
      value: [{path: '.beads/.br_history/issues.20261202_000000_1.jsonl'}],
    });
  }, 60_000);

  test('[NC-index-left] no temporary index is left behind', async () => {
    const w = world();
    // Its own: in the shared one, tests that run at the same time make theirs.
    const own = join(w.sb.path, 'own-tmp');
    mkdirSync(own);
    const before = process.env.TMPDIR;
    process.env.TMPDIR = own;
    try {
      await evidenceOf(w);
    } finally {
      if (before == null) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
    expect(readdirSync(own)).toEqual([]);
  }, 60_000);
});
