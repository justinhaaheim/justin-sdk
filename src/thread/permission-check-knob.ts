/**
 * `componentConfig.thread.permissionCheck` (home-base-8etk4.1): whether
 * `thread ask` refuses a P0 that only asks permission to merge, push, publish
 * or leave a worktree. One field, `enabled`, default false.
 *
 * Built like run-approved-knob.ts (DEFAULT ← user file ← project file, a bad
 * value named in the config problems and ignored), with two differences:
 *
 *  - EITHER file can turn it on. It grants nothing: it only sends a question
 *    back, and `--anyway` files it.
 *  - `unknown` says why the switch could not be read. The check fails OPEN
 *    (decision P2): `thread ask` then files the question and says on stderr
 *    that the check did not run, because swallowing a question is the harm
 *    here. A file that is absent, or says nothing, is not unknown: that is off.
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {ThreadConfigSource} from './config';

import {PERMISSION_CHECK_DEFAULTS} from './defaults';

export interface ResolvedPermissionCheckConfig {
  /** False: `thread ask` files every valid question, as before. */
  enabled: boolean;
  enabledSource: ThreadConfigSource;
  /**
   * Why `enabled` cannot be trusted: a config file that could decide it could
   * not be read, or holds a value that is not true or false. Null when it was
   * read. A valid value in a later layer settles an earlier layer's doubt.
   */
  unknown: null | string;
}

/** One config layer: its `permissionCheck` as read, or why it was not read. */
export type PermissionCheckLayer =
  | {name: ThreadConfigSource; section: unknown}
  | {name: ThreadConfigSource; unreadable: string};

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve one block with one `enabled` field from the layers, lowest first
 * (user, then project); change-check-knob.ts uses it too. Problems are
 * appended to `problems`, the caller's list. An unreadable file is already
 * named there by config.ts, so it only adds to `unknown`.
 */
export function resolveCheckSwitch(
  knob: {block: string; fallback: boolean},
  layers: readonly PermissionCheckLayer[],
  problems: string[],
): ResolvedPermissionCheckConfig {
  let enabled = knob.fallback;
  let enabledSource: ThreadConfigSource = 'default';
  let doubts: string[] = [];
  for (const layer of layers) {
    if ('unreadable' in layer) {
      doubts.push(layer.unreadable);
      continue;
    }
    if (layer.section === undefined) continue;
    if (!isObject(layer.section)) {
      const problem = `componentConfig.thread.${knob.block} in the ${layer.name} config is ${JSON.stringify(layer.section)}, which is not an object — ignoring it.`;
      problems.push(problem);
      doubts.push(problem);
      continue;
    }
    const raw = layer.section.enabled;
    if (raw === undefined) continue;
    if (typeof raw !== 'boolean') {
      const problem = `componentConfig.thread.${knob.block}.enabled in the ${layer.name} config is ${JSON.stringify(raw)}, which is not true or false — ignoring it and using ${JSON.stringify(enabled)}.`;
      problems.push(problem);
      doubts.push(problem);
      continue;
    }
    enabled = raw;
    enabledSource = layer.name;
    doubts = [];
  }
  return {
    enabled,
    enabledSource,
    unknown: doubts.length > 0 ? doubts.join(' ') : null,
  };
}

/** The `permissionCheck` block. */
export function resolvePermissionCheckConfig(
  layers: readonly PermissionCheckLayer[],
  problems: string[],
): ResolvedPermissionCheckConfig {
  return resolveCheckSwitch(
    {block: 'permissionCheck', fallback: PERMISSION_CHECK_DEFAULTS.enabled},
    layers,
    problems,
  );
}
