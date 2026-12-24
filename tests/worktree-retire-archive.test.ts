/**
 * The archive of tmp/ and of accepted files (home-base-qxz04.31.12, A0 to A9): a
 * worktree goes only after the archive holds the same bytes, and whatever goes wrong
 * with the archive leaves the worktree alone.
 */

import type {Verdict} from '../src/worktree-retire/accept';
import type {ArchiveOutlook} from '../src/worktree-retire/archive';
import type {FinishSeams} from '../src/worktree-retire/finish-one';
import type {RetireRecord} from '../src/worktree-retire/record';
import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {createHash} from 'crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {dirname, join, resolve} from 'path';

import {archiveOutlook, archiveWorktree} from '../src/worktree-retire/archive';
import {runLogCommand} from '../src/worktree-retire/finish';
import {readRecord} from '../src/worktree-retire/record';
import {readPlanFile} from '../src/worktree-retire/run';
import {archiveRoot} from '../src/worktree-retire/settings';
import {addLinkedWorktree, git, write} from './git-fixtures';
import {
  cleanWorlds,
  commit,
  evidenceOf,
  world,
} from './worktree-retire-fixtures';
import {
  finish,
  heldBy,
  identify,
  io,
  pageOf,
  planFile,
  recordOf,
  removeIt,
  runCommand,
  switchOn,
  verdictsFile,
} from './worktree-retire-review-fixtures';

afterEach(cleanWorlds);

const archiveOf = (w: World) => join(w.home, 'Dev/data/worktree-salvage');
const own = (w: World) => join(archiveOf(w), 'primary/done');

/** The archives of the world's worktree, the unfinished ones too. */
function archives(w: World): string[] {
  return existsSync(own(w)) ? readdirSync(own(w)).sort() : [];
}

/** Path, kind, mode, date and bytes of all below `root`: everything a copy must keep. */
function everything(root: string, withDates = true): string[] {
  const lines: string[] = [];
  const walk = (rel: string) => {
    const path = join(root, rel);
    const stat = lstatSync(path);
    const content = stat.isSymbolicLink()
      ? `-> ${readlinkSync(path)}`
      : stat.isFile()
        ? createHash('sha256').update(readFileSync(path)).digest('hex')
        : 'folder';
    lines.push(
      `${rel} ${(stat.mode & 0o777).toString(8)} ${withDates ? Math.round(stat.mtimeMs) : ''} ${content}`,
    );
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) walk(join(rel, name));
    }
  };
  walk('');
  return lines;
}

/** What the record says was not saved, but br's old snapshot, which main has. */
function unsaved({notSaved}: RetireRecord): string[] {
  return notSaved
    .map((file) => file.path)
    .filter((path) => !path.startsWith('.beads/'))
    .sort();
}

/** A tmp/ with one of each: files, a link, an empty folder, a program, a repository. */
function fillTmp(w: World): string {
  const tmp = join(w.wt, 'tmp');
  write(tmp, 'run/out.txt', 'the result\n');
  write(tmp, 'odd "name" \\ here.txt', 'odd\n');
  write(tmp, 'tool', '#!/bin/sh\necho hello\n');
  chmodSync(join(tmp, 'tool'), 0o755);
  symlinkSync('run/out.txt', join(tmp, 'link'));
  mkdirSync(join(tmp, 'empty/deep'), {recursive: true});
  const repo = join(tmp, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  identify(repo);
  commit(repo, 'mine.txt', 'never pushed\n');
  // All of it, or a folder's date differs in the last nanoseconds.
  execFileSync('/usr/bin/find', [
    tmp,
    ...['-exec', '/usr/bin/touch', '-h', '-t', '202611020304.05', '{}', '+'],
  ]);
  return tmp;
}

/** The file as an SDK wrote it that did not know these fields. */
function older(file: string, drop: readonly string[]): void {
  const text = readFileSync(file, 'utf-8');
  const json: unknown = JSON.parse(text, (key, value: unknown) =>
    drop.includes(key) ? undefined : value,
  );
  writeFileSync(file, JSON.stringify(json));
}

/** A plain tmp/ and the switch on. */
function withTmp(seed: Record<string, unknown> = {}): World {
  const w = world();
  switchOn(w, undefined, {remove: true, ...seed});
  write(w.wt, 'tmp/a.txt', 'one\n');
  write(w.wt, 'tmp/b/c.txt', 'two\n');
  return w;
}

/** finish left it alone, for this reason, and the world is as it was. */
async function staysFor(
  w: World,
  why: string,
  seams: FinishSeams = {},
): Promise<string> {
  const {code, text} = await finish(w, {seams});
  expect(code).toBe(1);
  expect(text).toContain(why);
  expect(existsSync(join(w.wt, 'tmp/a.txt'))).toBe(true);
  expect(text).toContain('Left alone: 1');
  return text;
}

describe('a worktree with a tmp/', () => {
  test('[NC-archive-lists] goes only after the archive has all of it, and the restore commands bring it back identical', async () => {
    const w = world();
    const tmp = fillTmp(w);
    const before = everything(tmp);
    const record = await removeIt(w);
    expect(existsSync(w.wt)).toBe(false);
    const {archive} = record.saved;
    expect(archive).toMatchObject({
      files: before.filter((line) => !line.endsWith(' folder')).length,
    });
    const folder = archive?.folder ?? 'none';
    expect(dirname(folder)).toBe(own(w));
    expect(everything(join(folder, 'files/tmp'))).toEqual(before);
    expect(unsaved(record)).toEqual([]);
    // The sums are in the form that shasum reads, odd names too.
    execFileSync('/usr/bin/shasum', ['-a', '256', '-c', '../SHA256SUMS'], {
      cwd: join(folder, 'files'),
      stdio: 'pipe',
    });
    const readme = readFileSync(join(folder, 'README.txt'), 'utf-8');
    expect(readme).toContain(w.wt);
    expect(readme).toContain(record.head);
    for (const command of record.restore) {
      if (!command.startsWith('#')) runCommand(w, command);
    }
    expect(everything(tmp)).toEqual(before);
    expect(git(join(tmp, 'repo'), ['log', '--format=%s'])).toContain('mine');
  });

  test('an accepted folder and a tmp/ deep in a package are archived at their paths', async () => {
    const w = world();
    write(w.wt, 'artifacts/shot.png', 'picture\n');
    write(w.wt, 'src/pkg/tmp/x.txt', 'x\n');
    const {saved} = await removeIt(w);
    const files = join(saved.archive?.folder ?? '', 'files');
    expect(readFileSync(join(files, 'artifacts/shot.png'), 'utf-8')).toBe(
      'picture\n',
    );
    expect(existsSync(join(files, 'src/pkg/tmp/x.txt'))).toBe(true);
  });

  test('[NC-archive-repo] an accepted repository in a folder that can be made again is archived whole', async () => {
    const w = world();
    const repo = join(w.wt, 'node_modules/fork');
    mkdirSync(repo, {recursive: true});
    git(repo, ['init', '-q', '-b', 'main']);
    identify(repo);
    commit(repo, 'k', 'mine\n');
    const {notSaved, saved} = await removeIt(w);
    expect(saved.archive?.files ?? 0).toBeGreaterThan(5);
    const copy = join(saved.archive?.folder ?? '', 'files/node_modules');
    expect(git(join(copy, 'fork'), ['status', '--porcelain'])).toBe('');
    expect(readdirSync(copy)).toEqual(['fork']);
    expect(notSaved.filter((file) => file.path.includes('fork'))).toEqual([]);
  });

  test('a pipe is named, not copied', async () => {
    const w = withTmp();
    execFileSync('/usr/bin/mkfifo', [join(w.wt, 'tmp/pipe')]);
    const record = await removeIt(w);
    const {saved} = record;
    expect(unsaved(record)).toEqual(['tmp/pipe']);
    expect(
      readFileSync(join(saved.archive?.folder ?? '', 'README.txt'), 'utf-8'),
    ).toContain('tmp/pipe: a socket, a pipe or a device');
  });
});

describe('when the archive cannot be made, the worktree stays', () => {
  test('[NC-archive-clone] a clone that is refused', async () => {
    const w = withTmp();
    const text = await staysFor(w, 'it could not be archived: refused', {
      cloneFile: () => {
        throw new Error('refused');
      },
    });
    // Nothing is deleted, and what is there is named.
    const [partial = ''] = archives(w);
    expect(partial).toEndWith('.partial');
    expect(text).toContain(join(own(w), partial));
  });

  test('[NC-archive-sum] a copy with other bytes, of the same size and date', async () => {
    const w = withTmp();
    await staysFor(w, 'does not match its original', {
      cloneFile: (from, to) => {
        const {atime, mode, mtime} = lstatSync(from);
        const text = readFileSync(from, 'utf-8');
        writeFileSync(to, text.replace('two', 'TWO'), {mode});
        utimesSync(to, atime, mtime);
      },
    });
    expect(archives(w)[0]).toEndWith('.partial');
  });

  test('[NC-archive-meanwhile] an original that changes while it is copied', async () => {
    const w = withTmp();
    await staysFor(w, 'changed while they were being archived', {
      cloneFile: (from, to) => {
        cpSync(from, to, {preserveTimestamps: true});
        writeFileSync(join(w.wt, 'tmp/late.txt'), 'late\n');
      },
    });
  });

  test('[NC-archive-dates] a copy that lost its date', async () => {
    const w = withTmp();
    const then = new Date('2026-11-02T03:04:05Z');
    utimesSync(join(w.wt, 'tmp/a.txt'), then, then);
    await staysFor(w, 'another name, size or date', {cloneFile: copyFileSync});
  });

  test('[NC-archive-space] less than 1 GB free', async () => {
    const w = withTmp();
    await staysFor(w, 'it needs', {freeBytes: () => 9e8});
    expect(archives(w)).toEqual([]);
  });

  test('[NC-archive-unread] a file that cannot be read', async () => {
    const w = withTmp();
    chmodSync(join(w.wt, 'tmp/b/c.txt'), 0);
    await staysFor(w, 'could not be read');
  });

  test('[NC-archive-mac] a system that has no clones', async () => {
    const w = withTmp();
    const real = process.platform;
    try {
      Object.defineProperty(process, 'platform', {value: 'linux'});
      await staysFor(w, 'only on macOS');
    } finally {
      Object.defineProperty(process, 'platform', {value: real});
    }
  });

  test('the library is not loaded when the module is', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../src/worktree-retire/archive.ts'),
      'utf-8',
    );
    // At the top of the module it would stand in the first column of a statement.
    expect(source).not.toMatch(/^(?:export )?(?:const|let) [^\n]*dlopen/mu);
    expect(source).toMatch(/^ {2}const \{symbols\} = dlopen\(/mu);
  });

  test('[NC-archive-right-before] an archive that changed after it was made', async () => {
    const w = withTmp();
    await staysFor(w, 'only in the archive', {
      after: (step) => {
        if (step !== 'saved') return;
        write(join(own(w), archives(w)[0] ?? ''), 'files/tmp/x', 'x\n');
      },
    });
    expect(recordOf(w, 'done').record.state).toBe('not removed');
  });

  test('[NC-archive-held-digest] a file that an accepted folder got after all that', async () => {
    const w = world();
    switchOn(w);
    write(w.wt, 'node_modules/pkg/sign.p12', 'signing\n');
    const {acceptKey} = await evidenceOf(w);
    const {code, text} = await finish(w, {
      accept: [`primary/done=${acceptKey ?? ''}`],
      seams: {
        after: (step) => {
          if (step === 'unlocked') write(w.wt, 'node_modules/pkg/n.js', 'n\n');
        },
      },
    });
    expect(code).toBe(1);
    expect(text).toContain('ignored files changed');
  });

  test('[NC-archive-place] an archive inside the repo', async () => {
    const w = withTmp();
    switchOn(w, undefined, {
      archive: join(w.primary, 'kept'),
      remove: true,
    });
    await staysFor(w, 'the archive');
    switchOn(w, undefined, {archive: 'kept', remove: true});
    await staysFor(w, 'no absolute path');
  });

  test('[NC-archive-interlock] [NC-archive-interlock-look] an archive outside the test folder is refused before anything', async () => {
    const w = withTmp({archive: '/Users/Shared/no-such-archive'});
    expect(finish(w)).rejects.toThrow('is refused');
    const evidence = await evidenceOf(w);
    const place = {repoName: 'primary', root: '/Users/Shared/no-such-archive'};
    expect(() => archiveOutlook(evidence, place)).toThrow('is refused');
    expect(existsSync('/Users/Shared/no-such-archive')).toBe(false);
  });
});

describe('archived already', () => {
  /** What finish would find for the worktree after `change`; the archive is made first. */
  async function foundAfter(
    change: (w: World, files: string) => void,
  ): Promise<ArchiveOutlook | null> {
    const w = withTmp();
    const place = {
      repoName: 'primary',
      root: archiveOf(w),
      stamp: '2026-12-01-000000',
    };
    const made = archiveWorktree(await evidenceOf(w), place);
    if (!made.ok || made.value == null) throw new Error(JSON.stringify(made));
    change(w, join(made.value.folder, 'files'));
    const outlook = archiveOutlook(await evidenceOf(w), place);
    if (!outlook.ok) throw new Error(outlook.error);
    return outlook.value;
  }

  test('[NC-archive-once] the same bytes make no second copy', async () => {
    const w = withTmp();
    const first = await removeIt(w);
    for (const command of first.restore) {
      if (!command.startsWith('#')) runCommand(w, command);
    }
    const second = await finish(w);
    expect(`${archives(w).length} archive`).toBe('1 archive');
    expect(second.code).toBe(0);
    expect(second.text).toContain(first.saved.archive?.folder ?? 'none');
  });

  test('its own list and sums are no evidence', async () => {
    const outlook = await foundAfter((_, files) => {
      rmSync(join(files, '../SHA256SUMS'));
      writeFileSync(join(files, '../archive.json'), 'broken');
    });
    expect(outlook?.found).toEndWith('2026-12-01-000000');
  });

  const NOT_THE_SAME: [string, (w: World, files: string) => void][] = [
    [
      '[NC-archive-more] one file more in the worktree',
      (w) => write(w.wt, 'tmp/new.txt', 'new\n'),
    ],
    [
      '[NC-archive-more] one file fewer in the archive',
      (_, files) => unlinkSync(join(files, 'tmp/a.txt')),
    ],
    [
      '[NC-archive-fewer] one link more in the archive',
      (_, files) => symlinkSync('a.txt', join(files, 'tmp/x')),
    ],
    [
      'one file more in the archive',
      (_, files) => write(files, 'tmp/x.txt', 'x\n'),
    ],
    [
      '[NC-archive-byte] one byte changed in the worktree',
      (w) => write(w.wt, 'tmp/a.txt', 'onE\n'),
    ],
    [
      '[NC-archive-byte] one byte changed in the archive',
      (_, files) => {
        chmodSync(join(files, 'tmp/a.txt'), 0o644);
        writeFileSync(join(files, 'tmp/a.txt'), 'onE\n');
      },
    ],
  ];
  for (const [name, change] of NOT_THE_SAME) {
    test(`${name} makes a new one`, async () => {
      expect(String((await foundAfter(change))?.found)).toBe('null');
    });
  }

  test('[NC-archive-unfinished] an unfinished one is none', async () => {
    const outlook = await foundAfter((_, files) => {
      const folder = dirname(files);
      cpSync(folder, `${folder}-2.partial`, {
        preserveTimestamps: true,
        recursive: true,
      });
      rmSync(folder, {recursive: true});
    });
    expect(String(outlook?.found)).toBe('null');
  });
});

describe('files that can hold keys', () => {
  test('[NC-archive-key] at the top and deep in tmp/ both hold', async () => {
    const w = world();
    write(w.wt, 'tmp/a/b/server.pem', 'secret\n');
    expect(await heldBy(w)).toContain(
      'tmp/: holds files that can hold keys, which are never archived: tmp/a/b/server.pem',
    );
    rmSync(join(w.wt, 'tmp'), {recursive: true});
    expect(await heldBy(w)).toBe('');
    write(w.wt, '.env.local', 'KEY=1\n');
    expect(await heldBy(w)).toContain('C9: .env.local: 1 file');
  });

  test('[NC-archive-key-out] accepted, they go, are copied nowhere, and the record names them', async () => {
    const w = world();
    write(w.wt, 'tmp/a.txt', 'one\n');
    write(w.wt, 'tmp/repo/.env', 'KEY=secret-1\n');
    write(w.wt, '.env.local', 'KEY=secret-2\n');
    const record = await removeIt(w);
    const {saved} = record;
    expect(unsaved(record)).toEqual(['.env.local', 'tmp/repo/.env']);
    expect(saved.archive?.files).toBe(1);
    const kept = [
      ...everything(join(saved.archive?.folder ?? '')),
      ...everything(join(w.sb.path, 'state')),
    ];
    expect(kept.filter((line) => line.includes('.env'))).toEqual([]);
    expect(
      readFileSync(join(saved.archive?.folder ?? '', 'README.txt'), 'utf-8'),
    ).toContain('tmp/repo/.env: a file that can hold keys');
  });

  test('[NC-archive-key-native] nor into the record, where ios/ is copied', async () => {
    const w = world({
      files: {'app.json': '{"expo": {}}\n'},
    });
    write(w.wt, 'ios/App/Info.plist', 'mine\n');
    write(w.wt, 'ios/App/cert.p12', 'signing\n');
    const record = await removeIt(w);
    const {saved} = record;
    expect(readdirSync(join(saved.native ?? '', 'ios/App'))).toEqual([
      'Info.plist',
    ]);
    expect(unsaved(record)).toEqual(['ios/App/cert.p12']);
  });

  test('[NC-archive-key-main] [NC-archive-key-sample] an example, and one that main has too, hold nothing', async () => {
    const w = world();
    write(w.wt, 'tmp/.env.example', 'KEY=\n');
    expect(await heldBy(w)).toBe('');
    write(w.wt, 'tmp/.env', 'KEY=1\n');
    write(w.primary, 'tmp/.env', 'KEY=1\n');
    expect(await heldBy(w)).toBe('');
    write(w.primary, 'tmp/.env', 'KEY=2\n');
    expect(await heldBy(w)).toContain('tmp/.env');
  });
});

describe('the knob, in the user config only', () => {
  test('[NC-archive-knob] [NC-archive-knob-unread] only a literal false turns it off', () => {
    const w = world();
    const at = (own_: Record<string, unknown>) => {
      switchOn(w, undefined, own_);
      return archiveRoot(w.env);
    };
    const on = {ok: true as const, value: archiveOf(w)};
    expect(archiveRoot(w.env)).toEqual(on);
    expect(at({archiveTmp: false})).toEqual({ok: true, value: null});
    for (const value of [true, null, 0, 'false', 'no']) {
      expect(at({archiveTmp: value})).toEqual(on);
    }
    write(w.sb.path, 'config/justin-sdk/config.json', 'not json');
    expect(archiveRoot(w.env)).toEqual(on);
    expect(at({archive: '~/kept'})).toEqual({
      ok: true,
      value: join(w.home, 'kept'),
    });
  });

  test('[NC-archive-off] off: nothing is archived, and the record lists the names', async () => {
    const w = withTmp();
    const record = await removeIt(w, {archiveTmp: false});
    const {saved} = record;
    expect(saved.archive).toBe(null);
    expect(unsaved(record)).toEqual(['tmp/a.txt', 'tmp/b/c.txt']);
    expect(existsSync(archiveOf(w))).toBe(false);
  });

  test('a repo cannot turn it off', async () => {
    const w = world({
      files: {
        'justin-sdk.config.json': JSON.stringify({
          componentConfig: {'worktree-retire': {archiveTmp: false}},
        }),
      },
    });
    write(w.wt, 'tmp/a.txt', 'one\n');
    expect((await removeIt(w)).saved.archive?.files).toBe(1);
  });
});

describe('what a person reads', () => {
  test('[NC-archive-dry] a dry run says where, and writes nothing at all', async () => {
    const w = withTmp();
    // A ref to make, and a keep verdict to store: a dry run does neither.
    commit(w.wt, 'z.txt', 'only the reflog has it\n');
    git(w.wt, ['reset', '-q', '--hard', 'HEAD~1']);
    addLinkedWorktree(
      w.primary,
      join(w.primary, '.claude/worktrees/other'),
      'other',
    );
    const keep: Verdict = {
      key: null,
      verdict: 'keep',
      why: 'mine',
      worktree: 'primary/other',
    };
    write(w.wt, 'artifacts/shot.png', 'x\n');
    const plan = await planFile(w);
    const {acceptKey} = await evidenceOf(w);
    const verdicts = verdictsFile(w, [
      {key: acceptKey, verdict: 'junk', why: 'x', worktree: 'primary/done'},
      keep,
    ]);
    const given = {
      dryRun: true,
      paths: [],
      planFile: plan,
      verdictsFile: verdicts,
    };
    const before = everything(w.sb.path);
    const first = await finish(w, given);
    expect(first.text).toContain('archive first: 3 files');
    expect(first.text).toContain('keep commits: ');
    expect(first.text).toContain(`to a new folder in ${own(w)}/`);
    expect(first.text).toContain('delete tmp/ (2 files), archived first');
    expect(first.text).not.toContain('unsaved');
    expect(everything(w.sb.path)).toEqual(before);
    // The one that is there already is named, and still nothing is written.
    const place = {repoName: 'primary', root: archiveOf(w), stamp: 'once'};
    archiveWorktree(await evidenceOf(w), place);
    const later = everything(w.sb.path);
    const again = verdictsFile(w, [
      {key: acceptKey, verdict: 'junk', why: 'x', worktree: 'primary/done'},
      keep,
    ]);
    const second = await finish(w, {...given, verdictsFile: again});
    expect(second.text).toContain(
      `found there already and the same: ${join(own(w), 'once')}`,
    );
    const isVerdicts = (line: string) =>
      line.startsWith('verdicts.json') || line.startsWith(' ');
    expect(everything(w.sb.path).filter((line) => !isVerdicts(line))).toEqual(
      later.filter((line) => !isVerdicts(line)),
    );
  });

  test('[NC-archive-page] [NC-archive-freed] the page says archived, and does not count that space as freed', async () => {
    const w = world();
    write(w.wt, 'tmp/big.bin', 'x'.repeat(6_000_000));
    write(w.wt, 'node_modules/.DS_Store', 'x');
    const plan = await planFile(w);
    const on = await pageOf(w, plan);
    expect(on.row('primary/done')).toContain(
      `Archived first, in ${own(w)}/: tmp/ 1 file, 6.0 MB`,
    );
    expect(on.row('primary/done')).not.toContain('Lost for good');
    expect(on.row('primary/done')).not.toMatch(/ [67]\.\d MB <\/?/u);
    const freed = (html: string) =>
      /<div><b>([^<]+)<\/b>freed at most/u.exec(html)?.[1] ?? 'no size';
    expect(freed(on.html)).not.toContain('MB');
    switchOn(w, undefined, {archiveTmp: false});
    const off = await pageOf(w, plan);
    expect(off.row('primary/done')).toContain('Lost for good: tmp/ 1 file');
    expect(freed(off.html)).toContain('MB');
  });

  test('[NC-archive-old-key] the page of an older plan does not say that a key file is archived', async () => {
    const w = world();
    write(w.wt, 'tmp/a.txt', 'one\n');
    write(w.wt, '.env.local', 'KEY=1\n');
    const plan = await planFile(w);
    const {acceptKey} = await evidenceOf(w);
    older(plan, ['keys']);
    const page = await pageOf(w, plan, [
      {key: acceptKey, verdict: 'junk', why: 'x', worktree: 'primary/done'},
    ]);
    const row = page.row('primary/done');
    expect(row).toContain('Lost for good: .env.local 1 file');
    expect(row).toMatch(
      /Archived first, in \S+: tmp\/ 1 file, 4 (?:bytes|B) /u,
    );
    expect(page.html).toContain('files that can hold keys or passwords');
  });

  test('[NC-archive-log] the log names the folder', async () => {
    const w = withTmp();
    const {saved} = await removeIt(w);
    const captured = io(w);
    await runLogCommand({json: false, name: null}, captured.io);
    expect(captured.text().replaceAll(/\s+/gu, '')).toContain(
      `,in${saved.archive?.folder ?? 'none'}`,
    );
  });

  test('[NC-archive-index] [NC-archive-aside] INDEX.html lists every folder, names what it cannot read, and replaces no page of somebody else', async () => {
    const w = withTmp();
    const root = archiveOf(w);
    write(root, 'INDEX.html', 'made by hand');
    write(root, 'app/old/by-hand/files/x.txt', 'x\n');
    write(root, 'app/odd/nobody/files/x.txt', 'x\n');
    write(root, 'app/odd/broken/archive.json', '{');
    write(
      root,
      'index-2026-12-23.json',
      JSON.stringify({
        rows: [
          {
            branch: 'b',
            bytes: 2,
            dates: ['2026-11-01', '2026-11-02'],
            dest: join(root, 'app/old/by-hand'),
            files: [{bytes: 2, rel: 'x.txt', sort: 'logs'}],
            folders: [{groups: [], path: 'tmp', what: 'Scratch.'}],
            head: 'abc',
            id: 'app/old',
            links: 0,
            merged: 'merged into main',
            path: '/gone',
            skipped: [],
            subjects: ['s'],
          },
        ],
      }),
    );
    await removeIt(w);
    const page = readFileSync(join(root, 'INDEX.html'), 'utf-8');
    expect(page).toContain('Files from 2 worktrees');
    expect(page).toContain('>app/old<');
    expect(page).toContain('files/tmp/b/c.txt');
    expect(page).toContain('nothing says what app/odd/nobody is');
    expect(page).toContain('app/odd/broken/archive.json does not read');
    expect(page).not.toMatch(/<script|<link|<img|https?:/u);
    const aside = readdirSync(root).find((name) => name.startsWith('INDEX-'));
    expect(readFileSync(join(root, aside ?? 'none'), 'utf-8')).toBe(
      'made by hand',
    );
  });

  test('a page that cannot be written stops no removal, and is said', async () => {
    const w = withTmp();
    mkdirSync(join(archiveOf(w), 'INDEX.html/x'), {recursive: true});
    const {code, text} = await finish(w);
    expect(code).toBe(0);
    expect(existsSync(w.wt)).toBe(false);
    expect(text).toContain('the list of the archive could not be written');
  });
});

test('[NC-archive-old-plan] [NC-archive-old-record] a plan and a record of v0.96.0 still read', async () => {
  const w = withTmp();
  const plan = await planFile(w);
  older(plan, ['keys']);
  expect(readFileSync(plan, 'utf-8')).not.toContain('"keys"');
  const read = readPlanFile(plan);
  expect(read.ok ? 'reads' : read.error).toBe('reads');
  expect((await finish(w, {paths: [], planFile: plan})).code).toBe(0);
  const {file} = recordOf(w, 'done');
  older(file, ['archive', 'keys']);
  const record = readRecord(file);
  expect(record.ok ? record.value.saved.archive : record.error).toBe(null);
});
