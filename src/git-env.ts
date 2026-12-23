/**
 * The environment for a git process that must look at the folder it is given
 * (home-base-qxz04.31.4, E1). Git reads GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE
 * and a dozen more before it looks at its folder, and a hook or a wrapper script
 * leaves them set for everything it starts: with GIT_DIR of a sibling checkout
 * every check of worktree-retire read the sibling. So NO `GIT_*` variable of the
 * caller is passed on, known or not, and each caller adds what it needs.
 *
 * Keep the imports to none: branch-safety, worktree-salvage and worktree-retire
 * all load it.
 */

/**
 * How long one git read may take (home-base-qxz04.31.8 K10). In a partial clone
 * any read can ask the remote for an object, so one that hangs would hang the
 * removal for ever. Running into the limit is a failed read, never an answer.
 * One `git cherry` was measured at 35 s (cherry-cache.ts), hence so long. A test
 * makes it shorter.
 */
export function gitTimeLimitMs(): number {
  const own = Number(process.env.JUSTIN_SDK_GIT_TIME_LIMIT_MS ?? '');
  return Number.isInteger(own) && own > 0 ? own : 120_000;
}

export function gitEnv(
  own: Record<string, string> = {},
): Record<string, string | undefined> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
    ),
    ...own,
  };
}
