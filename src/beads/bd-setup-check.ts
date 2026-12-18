/**
 * BD_SETUP: doctor's setup check for a repo whose tracker is "bd"
 * (home-base-5igc3.97 D11, dispatch home-base-5igc3.97.5). READ ONLY: doctor
 * never writes bd config; it prints the one line that would.
 *
 * The thread tools create beads of three types bd 1.1.0 does not have built
 * in, so each must be in bd's `types.custom` or the create is refused
 * (`invalid issue type: session`, epic B3). Measured 2026-12-18 with `bd
 * types --json`: the built-in types are task, bug, feature, chore, epic,
 * decision, spike, story and milestone; `-t session` fails until
 * `types.custom` holds it. A request is a `task`, which is built in.
 *
 * A check that cannot run (the knob or the store cannot be read, no bd
 * binary, the sandbox refused bd's LOCK, an answer it does not know) WARNS
 * "cannot check", never passes (critical rule 7).
 */

import type {CheckResult} from '../check-runner';
import type {BrEnv} from './br';
import type {TrackerKnob} from './tracker-knob';

import {QUESTION_BEAD_TYPE, RECORD_BEAD_TYPE} from '../thread/ask-format';
import {SESSION_BEAD_TYPE} from '../thread/session-bead';
import {bdConfigGet, resolveBdBinary} from './bd-store';
import {findBeadsWorkspace, trackerOfDb} from './br';
import {readTrackerKnob} from './tracker-knob';

/** Every custom type the thread tools create, in the order they are added. */
export const BD_TOOL_TYPES: readonly string[] = [
  SESSION_BEAD_TYPE,
  QUESTION_BEAD_TYPE,
  RECORD_BEAD_TYPE,
];

/** bd keeps `types.custom` as one comma-separated value. */
export function parseCustomTypes(value: string): string[] {
  return value
    .split(',')
    .map((type) => type.trim())
    .filter((type) => type !== '');
}

/**
 * The `bd config set` line that adds `missing` and KEEPS every type already
 * set, in its order (life's `docs,question,source-email,source-message,
 * thread,ask` keeps all six, then gains `session`).
 */
export function customTypesSetLine(
  existing: readonly string[],
  missing: readonly string[],
): string {
  return `bd config set types.custom ${[...existing, ...missing].join(',')}`;
}

export interface BdSetupDeps {
  /** `bd config get types.custom`, injectable for tests. */
  configGet?: typeof bdConfigGet;
  env?: BrEnv;
  readKnob?: (repoRoot: string) => TrackerKnob;
}

function cannotCheck(why: string, fix: string): CheckResult {
  return {
    fix,
    message: `cannot check this bd repo's setup: ${why}`,
    pass: false,
    severity: 'warn',
  };
}

/** BD_SETUP for `projectRoot`, or null where the tracker is br (no check). */
export function bdSetupCheckResult(
  projectRoot: string,
  deps: BdSetupDeps = {},
): CheckResult | null {
  const knob = (deps.readKnob ?? readTrackerKnob)(projectRoot);
  if (knob.kind === 'failed') {
    return cannotCheck(
      knob.reason,
      'Fix componentConfig.thread.tracker in justin-sdk.config.json, then run doctor again',
    );
  }
  if (knob.tracker !== 'bd') return null;
  const env = deps.env ?? (process.env as BrEnv);
  const workspace = findBeadsWorkspace(projectRoot);
  if (workspace.kind !== 'found' || trackerOfDb(workspace.db) !== 'bd') {
    const why =
      workspace.kind === 'found'
        ? `the tracker is "bd" but the beads store found is not bd's: ${workspace.db}`
        : workspace.reason;
    return cannotCheck(
      why,
      'Fix what the message names, then run doctor again',
    );
  }
  const binary = resolveBdBinary(workspace.root, env as Record<string, string>);
  if (binary.kind === 'failed') {
    return {
      fix: `Run \`bun install\` in ${workspace.root} (bd is a devDependency there). doctor does not do this for you.`,
      message: binary.reason,
      pass: false,
      severity: 'warn',
    };
  }
  const got = (deps.configGet ?? bdConfigGet)(
    workspace.db,
    env,
    'types.custom',
  );
  if (got.kind === 'failed') {
    return cannotCheck(
      got.reason,
      'Run doctor again from a shell (or a session) whose sandbox can open this bd store',
    );
  }
  const existing = parseCustomTypes(got.value);
  const missing = BD_TOOL_TYPES.filter((type) => !existing.includes(type));
  if (missing.length === 0) {
    return {
      message: `bd's types.custom holds every type the thread tools create (${BD_TOOL_TYPES.join(', ')})`,
      pass: true,
    };
  }
  const line = customTypesSetLine(existing, missing);
  return {
    fix: `Run in ${workspace.root}: \`${line}\` (where bd is the repo's devDependency and not on PATH: \`bun run ${line}\`). It keeps the types already set${existing.length > 0 ? ` (${existing.join(', ')})` : ''}. bd prints a "not a recognized config key" warning and sets it anyway. doctor does not do this for you.`,
    message: `bd's types.custom lacks ${missing.join(', ')}, so the thread tools' ${missing.join(', ')} beads would be refused (invalid issue type)`,
    pass: false,
    severity: 'warn',
  };
}
