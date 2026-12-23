/**
 * ACCEPTING A HOLD (home-base-qxz04.31, design). A hold that carries an
 * acceptKey may be accepted by naming the key, which is a hash of exactly what
 * was found: `--accept <repo>/<name>=<key>`, or a verdicts file whose verdict is
 * "junk". When what is there changes, the key no longer matches, and the
 * worktree holds. A hold without a key can never be accepted, by anyone.
 *
 * A verdict of "merge" or "keep" holds its worktree whatever its key says, also
 * one that no check holds: somebody decided that it stays. It holds the worktrees
 * around that one too, because they would take it with them (K1).
 */

import type {Measured} from '../worktree-salvage/status';
import type {Hold, WorktreeEvidence} from './evidence-types';

import {readFileSync} from 'fs';
import {z} from 'zod';

import {nameKey} from './names';

const VerdictsSchema = z.array(
  z.object({
    key: z.string().nullable(),
    verdict: z.enum(['junk', 'keep', 'merge']),
    why: z.string(),
    /** `<repo>/<name>`. */
    worktree: z.string(),
  }),
);
/** "unclear" is never given: `settleVerdicts` makes it. */
export type Verdict = Omit<
  z.infer<typeof VerdictsSchema>[number],
  'verdict'
> & {
  verdict: 'junk' | 'keep' | 'merge' | 'unclear';
};

const KEY = /^[0-9a-f]{16}$/u;

/** `<repo>/<name>=<key>`, as a verdict of junk. */
export function parseAccept(text: string): Measured<Verdict> {
  const at = text.lastIndexOf('=');
  const worktree = text.slice(0, Math.max(at, 0));
  const key = text.slice(at + 1);
  if (!KEY.test(key) || !/^[^/]+\/[^/]+$/u.test(worktree)) {
    return {
      error: `--accept takes <repo>/<name>=<key>, not ${JSON.stringify(text)}`,
      ok: false,
    };
  }
  return {
    ok: true,
    value: {key, verdict: 'junk', why: 'accepted with --accept', worktree},
  };
}

export function readVerdictsFile(path: string): Measured<Verdict[]> {
  try {
    const parsed = VerdictsSchema.safeParse(
      JSON.parse(readFileSync(path, 'utf-8')),
    );
    if (parsed.success) return {ok: true, value: parsed.data};
    const [issue] = parsed.error.issues;
    return {
      error: `${path} is not a verdicts file: ${issue?.path.join('.') ?? ''}: ${issue?.message ?? ''}`,
      ok: false,
    };
  } catch (error) {
    return {error: `cannot read ${path}: ${String(error)}`, ok: false};
  }
}

export type Decision =
  | {accepted: {hold: Hold; why: string}[]; go: true}
  | {go: false; reasons: string[]};

/**
 * The given verdicts as they count over these worktrees. A name that two of them
 * share says of neither which one was judged, so both stay (K6), and the rest of
 * the batch goes on. The page and `finish` both ask this.
 */
export function settleVerdicts(
  given: readonly Verdict[],
  names: readonly string[],
): Verdict[] {
  const twice = new Set(
    names.filter((name, index) => names.indexOf(name) !== index),
  );
  const named = new Set(given.map((entry) => entry.worktree));
  return [
    ...given,
    ...[...twice]
      .filter((name) => named.has(name))
      .map((worktree) => ({
        key: null,
        verdict: 'unclear' as const,
        why: `two worktrees are called ${worktree}, so a verdict or a key for that name could mean either. Both stay`,
        worktree,
      })),
  ];
}

/**
 * May this worktree go? Only when nothing holds it, or every hold on it is
 * accepted by its own key or by the one key made of all of them.
 */
export function decide(
  evidence: WorktreeEvidence,
  worktree: string,
  verdicts: readonly Verdict[],
): Decision {
  const names = (entry: Verdict, name: string) =>
    nameKey(entry.worktree) === nameKey(name);
  const own = verdicts.filter((entry) => names(entry, worktree));
  const stays = verdicts.filter((entry) => entry.verdict !== 'junk');
  const reasonsToStay = [
    ...stays
      .filter((entry) => names(entry, worktree))
      .map(({verdict, why}) =>
        verdict === 'unclear' ? why : `the verdict is ${verdict}: ${why}`,
      ),
    ...evidence.inside.flatMap((inner) =>
      stays
        .filter((entry) => names(entry, inner))
        .map(
          (entry) =>
            `${inner} lies inside it, and the verdict on that one is ${entry.verdict}: ${entry.why}`,
        ),
    ),
  ];
  if (reasonsToStay.length > 0) return {go: false, reasons: reasonsToStay};
  if (evidence.verdict === 'eligible') return {accepted: [], go: true};
  const why = new Map(
    own.flatMap((entry) => (entry.key == null ? [] : [[entry.key, entry.why]])),
  );
  const whole =
    evidence.acceptKey == null ? undefined : why.get(evidence.acceptKey);
  const accepted: {hold: Hold; why: string}[] = [];
  const reasons: string[] = [];
  for (const entry of evidence.holds) {
    const given =
      entry.acceptKey == null ? undefined : (whole ?? why.get(entry.acceptKey));
    if (given == null) reasons.push(`${entry.check}: ${entry.detail}`);
    else accepted.push({hold: entry, why: given});
  }
  if (reasons.length === 0) return {accepted, go: true};
  if (own.length > 0) {
    reasons.push(
      `the key given for it does not match what is there now${evidence.acceptKey == null ? '' : ` (now ${evidence.acceptKey})`}`,
    );
  }
  return {go: false, reasons};
}
