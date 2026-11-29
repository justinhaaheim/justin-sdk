/**
 * One-value flags as yargs hands them back (home-base-qx61b.2.3 F8).
 *
 * yargs gives an ARRAY for a string flag typed twice (`--to a --to b` is
 * `to: ['a', 'b']`), and reads `--no-to` as the negation of `--to` (`to:
 * false`; `--to a --no-to` is `to: ['a', false]`). Measured on yargs 18.0.0,
 * 2026-11-28. A handler that passed such a value on as a string reached
 * `.trim()` on an array and threw. These helpers name the repeated flags, so
 * the command refuses them in one line (exit 2), and hand every other value
 * on as text or null.
 */

/** The names in `names` whose value yargs handed back as an array: each was given more than once. */
export function repeatedFlags(
  argv: Readonly<Record<string, unknown>>,
  names: readonly string[],
): string[] {
  return names.filter((name) => Array.isArray(argv[name]));
}

/** The one-line refusal for repeated flags, or null when there are none. */
export function repeatedFlagsReason(names: readonly string[]): null | string {
  if (names.length === 0) return null;
  const flags = names.map((name) => `--${name}`);
  return flags.length === 1
    ? `${flags[0]} was given more than once; give it once`
    : `${flags.join(', ')} were each given more than once; give each once`;
}

/**
 * A one-value flag's text: the string as typed, a number as its digits, and
 * null for anything else (absent, an array, or a `--no-` form's boolean).
 * Call it after `repeatedFlags`, so an array never reaches this as "absent"
 * without a refusal.
 */
export function flagText(value: unknown): null | string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return null;
}
