/**
 * What git ignores INSIDE a submodule (home-base-qxz04.31.13). Nothing is copied or
 * archived out of a submodule, so each part of that reading must hold the worktree or
 * be named in what goes. The cases tagged sub-native, sub-results and sub-idle fail on
 * the code before it: it kept only the paths that hold and dropped the rest.
 */

import type {World} from './worktree-retire-fixtures';

import {afterEach, describe, expect, test} from 'bun:test';
import {existsSync, readFileSync, utimesSync} from 'fs';
import {join} from 'path';

import {write} from './git-fixtures';
import {cleanWorlds, evidenceOf, world} from './worktree-retire-fixtures';
import {
  declare,
  finish,
  heldBy,
  initSubmodule,
  recordOf,
  switchOn,
  withSubmodule,
} from './worktree-retire-review-fixtures';

afterEach(cleanWorlds);

const DAY = 86_400_000;
const FOLDERS = [
  ...['.beads/', '.expo/', '.husky/_/', 'android/', 'artifacts/', 'ios/'],
  'tmp/',
];

/** A world with `sub`, an Expo app of its own, initialised in the worktree. */
function expoSubmodule(): World {
  const w = world();
  withSubmodule(w, {
    '.gitignore': `${FOLDERS.join('\n')}\n`,
    'app.json': '{"expo":{}}\n',
  });
  initSubmodule(w);
  return w;
}

describe('a file that a removal copies first in the worktree itself', () => {
  for (const path of [
    '.expo/notes.txt',
    'android/app/src/Hand.kt',
    'ios/.env',
    'ios/App/Hand.swift',
  ]) {
    test(`[NC-sub-native] ${path} holds, and is named`, async () => {
      const w = expoSubmodule();
      expect(await heldBy(w)).toBe('');
      write(w.wt, `sub/${path}`, 'mine\n');
      expect(await heldBy(w)).toBe(
        `C8: submodule sub: ignored inside it: ${path}: nothing copies files out of a submodule`,
      );
      expect((await evidenceOf(w)).acceptKey).toBeNull();
    });
  }

  test('[NC-sub-native] a file in .husky/_ holds unless it is the main checkout’s', async () => {
    const w = expoSubmodule();
    write(w.primary, 'sub/.husky/_/pre-commit', 'shim\n');
    write(w.wt, 'sub/.husky/_/pre-commit', 'shim\n');
    expect(await heldBy(w)).toBe('');
    write(w.wt, 'sub/.husky/_/pre-commit', 'mine\n');
    expect(await heldBy(w)).toBe(
      'C8: submodule sub: ignored inside it: .husky/_/pre-commit: nothing copies files out of a submodule',
    );
  });

  test('[NC-sub-native-finish] finish leaves the worktree, and the file in it', async () => {
    const w = expoSubmodule();
    switchOn(w);
    write(w.wt, 'sub/ios/App/Hand.swift', 'mine\n');
    const {code, text} = await finish(w);
    const file = join(w.wt, 'sub/ios/App/Hand.swift');
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf-8')).toBe('mine\n');
    expect(text).toContain('ios/App/Hand.swift: nothing copies files out');
    expect(code).toBe(1);
  });
});

describe('a file written after the second full reading', () => {
  for (const [path, made] of [
    ['sub/ios/App/Hand.swift', expoSubmodule],
    [
      'sub/stray.txt',
      () => {
        const w = world();
        withSubmodule(w);
        return w;
      },
    ],
  ] as const) {
    test(`[NC-sub-last-look] ${path} keeps the worktree`, async () => {
      const w = made();
      switchOn(w);
      const {code, text} = await finish(w, {
        seams: {
          after: (step) => {
            if (step === 'unlocked') write(w.wt, path, 'mine\n');
          },
        },
      });
      expect(existsSync(join(w.wt, path))).toBe(true);
      expect(text).toContain('its submodules changed: ');
      expect(text).toContain(path.replace('sub/', ''));
      expect(code).toBe(1);
    });
  }
});

describe('what goes from the worktree itself, archived, copied or by the user config', () => {
  test('[NC-sub-tmp] its tmp/ is not archived, so it holds', async () => {
    const w = expoSubmodule();
    write(w.wt, 'sub/tmp/notes.md', 'mine\n');
    write(w.wt, 'sub/tmp/.env', 'SECRET=1\n');
    expect(await heldBy(w)).toContain(
      'C8: submodule sub: ignored inside it: tmp/',
    );
    expect((await evidenceOf(w)).acceptKey).toBeNull();
  });

  test('[NC-sub-beads] its beads database is not copied, so it holds', async () => {
    const w = expoSubmodule();
    write(w.wt, 'sub/.beads/beads.db', 'pretend sqlite\n');
    expect(await heldBy(w)).toContain(
      'C8: submodule sub: ignored inside it: .beads/',
    );
  });

  test('[NC-sub-declared] what the user config calls generated is so in the worktree only', async () => {
    const w = expoSubmodule();
    declare(w, ['artifacts/', 'sub/artifacts/']);
    write(w.wt, 'sub/artifacts/run.bin', 'paid for\n');
    expect(await heldBy(w)).toContain(
      'C8: submodule sub: ignored inside it: artifacts/',
    );
  });
});

describe('test results in a folder of it that can be made again', () => {
  const RESULTS = 'sub/ios/build/Run.xcresult';

  test('[NC-sub-results] the dry run says that they go', async () => {
    const w = expoSubmodule();
    write(w.wt, `${RESULTS}/Data/x`, 'result\n');
    expect(await heldBy(w)).toBe('');
    const {text} = await finish(w, {dryRun: true});
    expect(text).toContain('delete sub/ (1 files) unsaved, the test results');
  });

  test('[NC-sub-results-record] the record names them', async () => {
    const w = expoSubmodule();
    write(w.wt, `${RESULTS}/Data/x`, 'result\n');
    switchOn(w);
    const {code, text} = await finish(w);
    expect({code, text: code === 0 ? '' : text}).toEqual({code: 0, text: ''});
    const {notSaved} = recordOf(w, 'done').record;
    expect(notSaved.map((file) => file.path).join('\n')).toContain(RESULTS);
  });

  test('[NC-sub-results-recheck] new ones since the first reading keep the worktree', async () => {
    const w = expoSubmodule();
    switchOn(w);
    const {code} = await finish(w, {
      seams: {
        after: (step) => {
          if (step === 'saved') write(w.wt, `${RESULTS}/Data/x`, 'result\n');
        },
      },
    });
    expect(existsSync(w.wt)).toBe(true);
    expect(code).toBe(1);
  });
});

test('[NC-sub-idle] a file written in its build folder is recent work', async () => {
  const w = expoSubmodule();
  write(w.wt, 'sub/ios/build/x.o', 'object\n');
  const now = new Date(Date.now() + 10 * DAY);
  expect(await heldBy(w, {idle: true, seams: {now}})).toBe('');
  const day9 = new Date(now.getTime() - DAY);
  utimesSync(join(w.wt, 'sub/ios/build/x.o'), day9, day9);
  expect(await heldBy(w, {idle: true, seams: {now}})).toContain(
    'C14: worked in less than 3 days ago: sub/ios/build/x.o',
  );
});
