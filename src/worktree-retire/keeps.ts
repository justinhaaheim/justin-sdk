/**
 * KEEP VERDICTS THAT LAST (home-base-qxz04.31.5, F1). A verdict of "keep" or
 * "merge" once held its worktree only in the call it was given to, so the next
 * sweep removed it. Now `finish` stores each one, and C17 holds on it in every
 * reading: plan, finish, run and sweep. The page of `plan --report` reads them
 * and stores none: a verdict on a page is a draft (home-base-qxz04.31.6).
 *
 * keeps.jsonl in the state folder is only ever appended to, so two runs at once
 * lose nothing; the last line for a worktree counts, and `finish --forget-keep`
 * adds one that says so. One line that does not read makes the whole file
 * unread, and then every worktree holds.
 *
 * NOT COVERED: a worktree that `git worktree move` gave another name.
 */

import type {Measured} from '../worktree-salvage/status';
import type {Verdict} from './accept';

import {appendFileSync, mkdirSync, readFileSync} from 'fs';
import {join} from 'path';
import {z} from 'zod';

import {isAbsent} from '../tree-walk';
import {nameKey} from './names';
import {stateDir} from './places';
import {readRetireSettings} from './settings';

type Env = Record<string, string | undefined>;

const KeepSchema = z.object({
  at: z.string(),
  verdict: z.enum(['forget', 'keep', 'merge']),
  why: z.string(),
  /** `<repo>/<name>`. */
  worktree: z.string(),
});
export type Keep = z.infer<typeof KeepSchema>;

/** A git repository, or a checkout, directly in ~/Dev. `owner` came out of a key. */
function isRepoInDev(home: string, owner: string): boolean {
  if (['', '.', '..'].includes(owner)) return false;
  try {
    return !isAbsent(join(home, 'Dev', owner, '.git'));
  } catch {
    // Not proven to be one, so the key is bad and holds.
    return false;
  }
}

/**
 * The keys of the user config's `keep` list that keep nothing although they may
 * be meant for a worktree of this repo, each with why (R4). Whoever wrote one
 * believes that a worktree is safe, so until it is corrected every worktree it
 * could mean stays. Another repo's key is good only when that repo, in ~/Dev, HAS a
 * worktree of that name (M5). Any other key, "./app/b", one with a folder that is no
 * repo, or one of a worktree that is gone, could mean any worktree (L2).
 */
export function badKeepKeys(
  keys: readonly string[],
  repo: {
    home: string;
    /** Every worktree of every repo in ~/Dev, as `<repo>/<name>`. */
    inDev: Measured<{name: string}[]>;
    name: string;
    worktrees: readonly string[];
  },
): string[] {
  const {inDev} = repo;
  const known = new Set(
    repo.worktrees.map((name) => nameKey(`${repo.name}/${name}`)),
  );
  const others = new Set(
    (inDev.ok ? inDev.value : []).map((one) => nameKey(one.name)),
  );
  return keys.flatMap((key) => {
    const [owner = '', name = '', ...rest] = nameKey(key).split('/');
    const mine = owner === nameKey(repo.name);
    if ((mine ? known : others).has(nameKey(key))) return [];
    return [
      `${JSON.stringify(key)} on the keep list of the user config ${
        !mine && !isRepoInDev(repo.home, owner)
          ? 'names no repo in ~/Dev'
          : rest.length > 0 || name === ''
            ? 'is not <repo>/<name>'
            : !mine && !inDev.ok
              ? `could not be checked: ${inDev.error}`
              : `names no worktree of ${mine ? repo.name : owner}`
      }`,
    ];
  });
}

export function keepsFile(env: Env): string {
  return join(stateDir(env), 'keeps.jsonl');
}

/** What is kept now. Only a file that does not exist means that nothing is. */
export function readKeeps(env: Env): Measured<Keep[]> {
  const path = keepsFile(env);
  const last = new Map<string, Keep>();
  try {
    if (isAbsent(path)) {
      return {ok: true, value: []};
    }
    for (const line of readFileSync(path, 'utf-8').split('\n')) {
      if (line === '') continue;
      const keep = KeepSchema.parse(JSON.parse(line));
      last.set(nameKey(keep.worktree), keep);
    }
  } catch (error) {
    return {
      error: `the stored keep verdicts in ${path} could not be read: ${String(error)}`,
      ok: false,
    };
  }
  return {
    ok: true,
    value: [...last.values()].filter((keep) => keep.verdict !== 'forget'),
  };
}

/** Every keep that stands, stored by `finish` or on the user config's list, as verdicts. */
export function readStanding(env: Env): Measured<Verdict[]> {
  const stored = readKeeps(env);
  if (!stored.ok) return stored;
  const settings = readRetireSettings(env);
  if (!settings.ok) return settings;
  return {
    ok: true,
    value: [
      ...stored.value.flatMap(({verdict, why, worktree}) =>
        verdict === 'forget' ? [] : [{key: null, verdict, why, worktree}],
      ),
      ...Object.entries(settings.value.keep).map(([worktree, why]) => ({
        key: null,
        verdict: 'keep' as const,
        why: `on the keep list of the user config: ${why}`,
        worktree,
      })),
    ],
  };
}

function append(env: Env, keeps: readonly Keep[]): string | null {
  try {
    mkdirSync(stateDir(env), {recursive: true});
    appendFileSync(
      keepsFile(env),
      keeps.map((keep) => `${JSON.stringify(keep)}\n`).join(''),
    );
    return null;
  } catch (error) {
    return `${keepsFile(env)} could not be written: ${String(error)}`;
  }
}

/** Store every keep and merge verdict. Null when each one holds now, else why not. */
export function rememberKeeps(
  env: Env,
  verdicts: readonly Verdict[],
): string | null {
  const wanted = verdicts.flatMap(({verdict, why, worktree}) =>
    verdict === 'junk' || verdict === 'unclear'
      ? []
      : [{at: new Date().toISOString(), verdict, why, worktree}],
  );
  if (wanted.length === 0) return null;
  const known = readKeeps(env);
  if (!known.ok) return known.error;
  const problem = append(
    env,
    wanted.filter(
      (one) =>
        !known.value.some(
          (keep) =>
            keep.worktree === one.worktree &&
            keep.verdict === one.verdict &&
            keep.why === one.why,
        ),
    ),
  );
  if (problem != null) return problem;
  const now = readKeeps(env);
  if (!now.ok) return now.error;
  const names = new Set(now.value.map((keep) => nameKey(keep.worktree)));
  const lost = wanted.find((one) => !names.has(nameKey(one.worktree)));
  return lost == null
    ? null
    : `the verdict for ${lost.worktree} did not read back`;
}

/** Take one off. Null when it is off now, else why not. */
export function forgetKeep(env: Env, worktree: string): string | null {
  const known = readKeeps(env);
  if (!known.ok) return known.error;
  const stored = known.value.find(
    (keep) => nameKey(keep.worktree) === nameKey(worktree),
  );
  return stored == null
    ? `no keep verdict is stored for ${worktree} (worktree-retire log lists them)`
    : append(env, [
        {
          at: new Date().toISOString(),
          verdict: 'forget',
          why: '--forget-keep',
          worktree: stored.worktree,
        },
      ]);
}
