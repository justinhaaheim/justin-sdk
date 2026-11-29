/**
 * `componentConfig.thread.runApproved` (home-base-vy95a.17.1): whether
 * `thread run-approved` may run in this repo at all. One field, `enabled`,
 * default false.
 *
 * Built like spawn-knob.ts: the field resolves through the thread knobs'
 * layering, DEFAULT ← user file ← project file, so a project file that says
 * `enabled: false` wins over a user file that says true. But only the USER
 * file can turn it on (home-base-vy95a.17.3 F4): a project file's `true` is
 * ignored and named as a problem. A value of the wrong
 * shape is NAMED in the config problems and ignored, so it never reads as a
 * deliberate setting.
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {ThreadConfigSource} from './config';

import {RUN_APPROVED_DEFAULTS} from './defaults';

export interface ResolvedRunApprovedConfig {
  /** False: `thread run-approved` refuses with exit 3 and runs nothing. */
  enabled: boolean;
  enabledSource: ThreadConfigSource;
}

/** One config layer's `componentConfig.thread.runApproved`, as read (any shape). */
export interface RunApprovedLayer {
  name: ThreadConfigSource;
  section: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve the block from the layers, lowest first (user, then project).
 * Problems are appended to `problems`, the caller's list.
 */
export function resolveRunApprovedConfig(
  layers: readonly RunApprovedLayer[],
  problems: string[],
): ResolvedRunApprovedConfig {
  let enabled: boolean = RUN_APPROVED_DEFAULTS.enabled;
  let enabledSource: ThreadConfigSource = 'default';
  for (const layer of layers) {
    if (layer.section === undefined) continue;
    if (!isObject(layer.section)) {
      problems.push(
        `componentConfig.thread.runApproved in the ${layer.name} config is ${JSON.stringify(layer.section)}, which is not an object — ignoring it.`,
      );
      continue;
    }
    const raw = layer.section.enabled;
    if (raw === undefined) continue;
    if (typeof raw !== 'boolean') {
      problems.push(
        `componentConfig.thread.runApproved.enabled in the ${layer.name} config is ${JSON.stringify(raw)}, which is not true or false — ignoring it and using ${JSON.stringify(enabled)}.`,
      );
      continue;
    }
    // home-base-vy95a.17.3 criterion 1 (finding F4): only the user file can
    // turn it ON. A project file is in the repo, where any session can write
    // it, so its `true` is ignored and named; its `false` still turns it off.
    if (raw && layer.name !== 'user') {
      problems.push(
        `componentConfig.thread.runApproved.enabled is true in the ${layer.name} config, which cannot turn it on: only the user config (~/.config/justin-sdk/config.json) can — ignoring it and using ${JSON.stringify(enabled)}.`,
      );
      continue;
    }
    enabled = raw;
    enabledSource = layer.name;
  }
  return {enabled, enabledSource};
}
