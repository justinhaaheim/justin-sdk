/**
 * `componentConfig.thread.changeCheck` (home-base-5igc3.127.3): whether `thread
 * ask` sends back a question that asks Justin to approve a change and names
 * none. One field, `enabled`, default true.
 *
 * Read exactly as `permissionCheck` is (permission-check-knob.ts): either file
 * can turn it on or off, and `unknown` says why it could not be read, because
 * this check fails OPEN too (decision N7).
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {
  PermissionCheckLayer,
  ResolvedPermissionCheckConfig,
} from './permission-check-knob';

import {CHANGE_CHECK_DEFAULTS} from './defaults';
import {resolveCheckSwitch} from './permission-check-knob';

export type ResolvedChangeCheckConfig = ResolvedPermissionCheckConfig;

export function resolveChangeCheckConfig(
  layers: readonly PermissionCheckLayer[],
  problems: string[],
): ResolvedChangeCheckConfig {
  return resolveCheckSwitch(
    {block: 'changeCheck', fallback: CHANGE_CHECK_DEFAULTS.enabled},
    layers,
    problems,
  );
}
