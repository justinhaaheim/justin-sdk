/**
 * `componentConfig.thread.tryCheck` (home-base-5igc3.139.1): whether `thread
 * ask` sends back a P0 that only asks Justin to try, test or judge finished
 * work. One field, `enabled`, default false, and never tied to
 * `permissionCheck` (T2).
 *
 * Read exactly as `permissionCheck` is (permission-check-knob.ts): either file
 * can turn it on or off, and `unknown` says why it could not be read, because
 * this check fails OPEN too (T8).
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {
  PermissionCheckLayer,
  ResolvedPermissionCheckConfig,
} from './permission-check-knob';

import {TRY_CHECK_DEFAULTS} from './defaults';
import {resolveCheckSwitch} from './permission-check-knob';

export type ResolvedTryCheckConfig = ResolvedPermissionCheckConfig;

export function resolveTryCheckConfig(
  layers: readonly PermissionCheckLayer[],
  problems: string[],
): ResolvedTryCheckConfig {
  return resolveCheckSwitch(
    {block: 'tryCheck', fallback: TRY_CHECK_DEFAULTS.enabled},
    layers,
    problems,
  );
}
