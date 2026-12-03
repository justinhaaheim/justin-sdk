/**
 * `componentConfig.thread.budget` (home-base-5pvrz.2, epic home-base-5pvrz
 * D6): the estimates ledger's switch. One field, `estimates`, default true.
 *
 * Built like spawn-knob.ts: the field resolves through the thread knobs'
 * layering, DEFAULT ← user file ← project file. A value of the wrong shape is
 * NAMED in the config problems and ignored, so it never reads as a deliberate
 * setting.
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {ThreadConfigSource} from './config';

import {BUDGET_DEFAULTS} from './defaults';

export interface ResolvedBudgetConfig {
  /**
   * False: `thread estimate` exits 3 and writes nothing. `thread estimates`
   * reads the ledger whatever this says.
   */
  estimates: boolean;
  estimatesSource: ThreadConfigSource;
}

/** One config layer's `componentConfig.thread.budget`, as read (any shape). */
export interface BudgetLayer {
  name: ThreadConfigSource;
  section: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve the budget block from the layers, lowest first (user, then project).
 * Problems are appended to `problems`, the caller's list.
 */
export function resolveBudgetConfig(
  layers: readonly BudgetLayer[],
  problems: string[],
): ResolvedBudgetConfig {
  let estimates: boolean = BUDGET_DEFAULTS.estimates;
  let estimatesSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    if (layer.section === undefined) continue;
    if (!isObject(layer.section)) {
      problems.push(
        `componentConfig.thread.budget in the ${layer.name} config is ${JSON.stringify(layer.section)}, which is not an object — ignoring it.`,
      );
      continue;
    }
    const raw = layer.section.estimates;
    if (raw === undefined) continue;
    if (typeof raw !== 'boolean') {
      problems.push(
        `componentConfig.thread.budget.estimates in the ${layer.name} config is ${JSON.stringify(raw)}, which is not true or false — ignoring it and using ${JSON.stringify(estimates)}.`,
      );
      continue;
    }
    estimates = raw;
    estimatesSource = layer.name;
  }
  return {estimates, estimatesSource};
}
