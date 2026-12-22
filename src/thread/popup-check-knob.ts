/**
 * `componentConfig.thread.popupCheck` (home-base-8etk4.4 H3): what `thread
 * popup-check` does with a question a session asks as a pop-up in its own tab
 * (Claude Code's AskUserQuestion tool). One field, `mode`:
 *
 *  - `off` (default): nothing.
 *  - `permission`: a pop-up that only asks permission to merge, push, publish
 *    or leave a worktree is sent back.
 *  - `inbox`: as `permission`, and every other pop-up is sent back with the
 *    `thread ask` command that files the same question.
 *
 * Built like permission-check-knob.ts, and for its reasons: either file can
 * set it, a bad value is named in the config problems and ignored, and
 * `unknown` says why the switch could not be read, because the check fails
 * OPEN (H6) and has to say that it did not run.
 *
 * zod-free on purpose: thread/config.ts imports it.
 */

import type {ThreadConfigSource} from './config';
import type {PermissionCheckLayer} from './permission-check-knob';

import {POPUP_CHECK_DEFAULTS, POPUP_CHECK_MODES} from './defaults';

export type PopupCheckMode = (typeof POPUP_CHECK_MODES)[number];

export interface ResolvedPopupCheckConfig {
  mode: PopupCheckMode;
  modeSource: ThreadConfigSource;
  /** Why `mode` cannot be trusted, or null when it was read. */
  unknown: null | string;
}

/** One config layer: its `popupCheck` as read, or why it was not read. */
export type PopupCheckLayer = PermissionCheckLayer;

function isMode(value: unknown): value is PopupCheckMode {
  return (POPUP_CHECK_MODES as readonly unknown[]).includes(value);
}

/**
 * Resolve the block from the layers, lowest first (user, then project).
 * Problems are appended to `problems`, the caller's list. A valid value in a
 * later layer settles an earlier layer's doubt.
 */
export function resolvePopupCheckConfig(
  layers: readonly PopupCheckLayer[],
  problems: string[],
): ResolvedPopupCheckConfig {
  let mode: PopupCheckMode = POPUP_CHECK_DEFAULTS.mode;
  let modeSource: ThreadConfigSource = 'default';
  let doubts: string[] = [];
  const bad = (problem: string): void => {
    problems.push(problem);
    doubts.push(problem);
  };
  for (const layer of layers) {
    if ('unreadable' in layer) {
      doubts.push(layer.unreadable);
      continue;
    }
    const {name, section} = layer;
    if (section === undefined) continue;
    if (
      section == null ||
      typeof section !== 'object' ||
      Array.isArray(section)
    ) {
      bad(
        `componentConfig.thread.popupCheck in the ${name} config is ${JSON.stringify(section)}, which is not an object — ignoring it.`,
      );
      continue;
    }
    const raw = (section as {mode?: unknown}).mode;
    if (raw === undefined) continue;
    if (!isMode(raw)) {
      bad(
        `componentConfig.thread.popupCheck.mode in the ${name} config is ${JSON.stringify(raw)}, which is not one of ${POPUP_CHECK_MODES.join(', ')} — ignoring it and using ${JSON.stringify(mode)}.`,
      );
      continue;
    }
    mode = raw;
    modeSource = name;
    doubts = [];
  }
  return {
    mode,
    modeSource,
    unknown: doubts.length > 0 ? doubts.join(' ') : null,
  };
}
