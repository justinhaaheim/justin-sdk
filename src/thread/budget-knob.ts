/**
 * `componentConfig.thread.budget`: the estimates ledger's switch
 * (home-base-5pvrz.2, epic home-base-5pvrz D6) and the chain budget's knob
 * (home-base-5pvrz.3, epic B3 and B10): `mode`, `defaultUsd`,
 * `mayorDefaultUsd` and `warnPercent`.
 *
 * Built like spawn-knob.ts: each field resolves on its own through the thread
 * knobs' layering, DEFAULT ← user file ← project file. A value of the wrong
 * shape is NAMED in the config problems and ignored, so it never reads as a
 * deliberate setting.
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {ThreadConfigSource} from './config';

import {BUDGET_DEFAULTS, BUDGET_MODES, type BudgetMode} from './defaults';

export interface ResolvedBudgetConfig {
  /** Dollars a chain may spend before asking, mayor chains aside (B3). */
  defaultUsd: number;
  defaultUsdSource: ThreadConfigSource;
  /**
   * False: `thread estimate` exits 3 and writes nothing. `thread estimates`
   * reads the ledger whatever this says.
   */
  estimates: boolean;
  estimatesSource: ThreadConfigSource;
  /** The default budget of a mayor chain (B3). */
  mayorDefaultUsd: number;
  mayorDefaultUsdSource: ThreadConfigSource;
  /** A mayor chain's weekly budget; null: none (home-base-5igc3.41). */
  mayorWeeklyUsd: null | number;
  mayorWeeklyUsdSource: ThreadConfigSource;
  /** off: `thread budget ask` exits 3. notify: asks, no brake. enforce: brake (B10). */
  mode: BudgetMode;
  modeSource: ThreadConfigSource;
  /** The first heads-up, in percent of the chain's budget (B4). */
  warnPercent: number;
  warnPercentSource: ThreadConfigSource;
  /**
   * A chain's budget for its spend inside the current usage week, mayor
   * chains aside; null: none (home-base-5igc3.41).
   */
  weeklyUsd: null | number;
  weeklyUsdSource: ThreadConfigSource;
}

/** One config layer's `componentConfig.thread.budget`, as read (any shape). */
export interface BudgetLayer {
  name: ThreadConfigSource;
  section: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isMode(value: unknown): value is BudgetMode {
  return (
    typeof value === 'string' &&
    (BUDGET_MODES as readonly string[]).includes(value)
  );
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * One field across the layers: the last layer with a valid value wins; an
 * invalid value is named and skipped.
 */
function resolveField<T>(input: {
  fallback: T;
  key: string;
  layers: readonly {
    name: ThreadConfigSource;
    section: Record<string, unknown>;
  }[];
  problems: string[];
  valid: (value: unknown) => value is T;
  want: string;
}): {source: ThreadConfigSource; value: T} {
  let value = input.fallback;
  let source: ThreadConfigSource = 'default';
  for (const layer of input.layers) {
    const raw = layer.section[input.key];
    if (raw === undefined) continue;
    if (!input.valid(raw)) {
      input.problems.push(
        `componentConfig.thread.budget.${input.key} in the ${layer.name} config is ${JSON.stringify(raw)}, which is not ${input.want} — ignoring it and using ${JSON.stringify(value)}.`,
      );
      continue;
    }
    value = raw;
    source = layer.name;
  }
  return {source, value};
}

/**
 * Resolve the budget block from the layers, lowest first (user, then project).
 * Problems are appended to `problems`, the caller's list.
 */
export function resolveBudgetConfig(
  layers: readonly BudgetLayer[],
  problems: string[],
): ResolvedBudgetConfig {
  const objects: {
    name: ThreadConfigSource;
    section: Record<string, unknown>;
  }[] = [];
  for (const layer of layers) {
    if (layer.section === undefined) continue;
    if (!isObject(layer.section)) {
      problems.push(
        `componentConfig.thread.budget in the ${layer.name} config is ${JSON.stringify(layer.section)}, which is not an object — ignoring it.`,
      );
      continue;
    }
    objects.push({name: layer.name, section: layer.section});
  }
  const common = {layers: objects, problems};
  const estimates = resolveField<boolean>({
    ...common,
    fallback: BUDGET_DEFAULTS.estimates,
    key: 'estimates',
    valid: (value): value is boolean => typeof value === 'boolean',
    want: 'true or false',
  });
  const mode = resolveField<BudgetMode>({
    ...common,
    fallback: BUDGET_DEFAULTS.mode,
    key: 'mode',
    valid: isMode,
    want: `one of ${BUDGET_MODES.join(', ')}`,
  });
  const defaultUsd = resolveField<number>({
    ...common,
    fallback: BUDGET_DEFAULTS.defaultUsd,
    key: 'defaultUsd',
    valid: isPositiveNumber,
    want: 'a positive number of dollars',
  });
  const mayorDefaultUsd = resolveField<number>({
    ...common,
    fallback: BUDGET_DEFAULTS.mayorDefaultUsd,
    key: 'mayorDefaultUsd',
    valid: isPositiveNumber,
    want: 'a positive number of dollars',
  });
  // null is a deliberate "no weekly budget", so a project can turn off a
  // user file's weekly budget.
  const weeklyField = (key: string, fallback: null | number) =>
    resolveField<null | number>({
      ...common,
      fallback,
      key,
      valid: (value): value is null | number =>
        value === null || isPositiveNumber(value),
      want: 'null or a positive number of dollars',
    });
  const weeklyUsd = weeklyField('weeklyUsd', BUDGET_DEFAULTS.weeklyUsd);
  const mayorWeeklyUsd = weeklyField(
    'mayorWeeklyUsd',
    BUDGET_DEFAULTS.mayorWeeklyUsd,
  );
  const warnPercent = resolveField<number>({
    ...common,
    fallback: BUDGET_DEFAULTS.warnPercent,
    key: 'warnPercent',
    valid: (value): value is number => isPositiveNumber(value) && value <= 100,
    want: 'a number above 0 and at most 100',
  });
  return {
    defaultUsd: defaultUsd.value,
    defaultUsdSource: defaultUsd.source,
    estimates: estimates.value,
    estimatesSource: estimates.source,
    mayorDefaultUsd: mayorDefaultUsd.value,
    mayorDefaultUsdSource: mayorDefaultUsd.source,
    mayorWeeklyUsd: mayorWeeklyUsd.value,
    mayorWeeklyUsdSource: mayorWeeklyUsd.source,
    mode: mode.value,
    modeSource: mode.source,
    warnPercent: warnPercent.value,
    warnPercentSource: warnPercent.source,
    weeklyUsd: weeklyUsd.value,
    weeklyUsdSource: weeklyUsd.source,
  };
}
