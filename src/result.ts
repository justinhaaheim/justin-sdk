/**
 * result — the outcome of an operation that can fail, as a union rather than a
 * thrown error class: critical rules §6 forbid JavaScript classes, and a union
 * makes every caller handle the failed arm. home-base's reclaim and the
 * paired-device reader (physical-devices.ts) speak it.
 *
 * zod is imported for its type only, so this module costs nothing to load.
 */
import type {z} from 'zod';

/**
 * The outcome of a fallible operation. The failed arm is a distinct member, so
 * no caller can read a failure as a value (critical rule 7).
 */
export type Result<T, E = string> =
  | {error: E; ok: false}
  | {ok: true; value: T};

export function ok<T>(value: T): {ok: true; value: T} {
  return {ok: true, value};
}

export function err<E>(error: E): {error: E; ok: false} {
  return {error, ok: false};
}

/** A zod error as one "path: message" line per issue, for messages that name every problem. */
export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map(
    (issue) =>
      `${issue.path.length === 0 ? '(top level)' : issue.path.map(String).join('.')}: ${issue.message}`,
  );
}
