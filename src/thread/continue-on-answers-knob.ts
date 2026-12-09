/**
 * `componentConfig.thread.continueOnAnswers` (home-base-qzftf.42.1): whether
 * `thread continue-request` may write a request that starts a turn in an open
 * session after Justin submits answers in the Triage app. A boolean, default
 * false (THREAD_DEFAULT_CONTINUE_ON_ANSWERS).
 *
 * Read as runApproved is (run-approved-knob.ts): DEFAULT ← user file ←
 * project file, but only the USER file can turn it on. A project file is in
 * the repo, where any session can write it, so its `true` is ignored and
 * named; its `false` still turns it off. A value that is not a boolean is
 * named and ignored. A config file that cannot be read is not a layer at all
 * (config.ts names it in `problems`), so the switch then stays off: only an
 * explicit `true` in a readable user file turns it on.
 *
 * The continue-on-answers mod reads the same rule with its own copy
 * (`resolveSwitch` in mods/continue-on-answers/hooks/decide.ts, which imports
 * nothing); scripts/continue-on-answers-mod.test.ts holds the two equal.
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {ThreadConfigSource} from './config';

import {THREAD_DEFAULT_CONTINUE_ON_ANSWERS} from './defaults';

export interface ResolvedContinueOnAnswersConfig {
  /** False: `thread continue-request` refuses and writes nothing. */
  enabled: boolean;
  enabledSource: ThreadConfigSource;
}

/** One config layer's `componentConfig.thread.continueOnAnswers`, as read (any shape). */
export interface ContinueOnAnswersLayer {
  name: ThreadConfigSource;
  value: unknown;
}

/**
 * Resolve the switch from the layers, lowest first (user, then project).
 * Problems are appended to `problems`, the caller's list.
 */
export function resolveContinueOnAnswersConfig(
  layers: readonly ContinueOnAnswersLayer[],
  problems: string[],
): ResolvedContinueOnAnswersConfig {
  let enabled: boolean = THREAD_DEFAULT_CONTINUE_ON_ANSWERS;
  let enabledSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    if (layer.value === undefined) continue;
    if (typeof layer.value !== 'boolean') {
      problems.push(
        `componentConfig.thread.continueOnAnswers in the ${layer.name} config is ${JSON.stringify(layer.value)}, which is not true or false — ignoring it and using ${JSON.stringify(enabled)}.`,
      );
      continue;
    }
    if (layer.value && layer.name !== 'user') {
      problems.push(
        `componentConfig.thread.continueOnAnswers is true in the ${layer.name} config, which cannot turn it on: only the user config (~/.config/justin-sdk/config.json) can — ignoring it and using ${JSON.stringify(enabled)}.`,
      );
      continue;
    }
    enabled = layer.value;
    enabledSource = layer.name;
  }
  return {enabled, enabledSource};
}
