/**
 * A bd store's export must not hide a session's own beads
 * (home-base-5igc3.97.8; measurements in that bead's notes).
 *
 * The thread readers read `.beads/issues.jsonl`, not the tracker
 * (session-tree.ts says why). In a bd store the SDK writes that export itself,
 * under its own lock, after each write (epic home-base-5igc3.97 D7, F1). But
 * Justin's own `bd` (auto-export on) and life's daily loop export without that
 * lock. One that read the store before an SDK write and renamed after the
 * SDK's export leaves the export WITHOUT the write, and nothing repairs it
 * until the next export: measured once in 144 overlapping trials at life's
 * size. In that state `thread status` said "No requests filed." and Answered,
 * the `[thread]` line said "requests: none yet", and `thread request` filed the
 * request a second time.
 *
 * So, in a bd store only, a reader of a session's own beads first looks at the
 * export's stamp (`../beads/bd-export-stamp.ts`): an export the SDK wrote, or
 * one a check already found complete for this session, at the current epoch,
 * is trusted with no process. Any other export (bd itself replaced it) is
 * checked against bd: `bd list -l sid:<id> --all`, about 0.8 s at life's
 * size. Then, by mode:
 *   - `status` (`thread status`, at turn end): the 60 s spawn timeout; an
 *     export lacking a bead is written again under the store's lock (which
 *     stamps it) and checked.
 *   - `prompt` (the `[thread]` line, on every prompt): a 2.5 s timeout, and no
 *     repair (a 2.4 s write at life's size); a lacking export is `behind`,
 *     which the line shows as unknown, and `thread status` repairs it.
 * An export found complete is stamped for this session. A check that cannot be
 * made is `failed`, which the reader shows as a problem, never as no requests
 * (critical rule 7).
 *
 * A br store, or a bd workspace whose repo did not choose bd, is `notBd`: no
 * process runs and nothing is read beyond one directory listing.
 */

import type {ExportIdentity} from '../beads/bd-export-stamp';
import type {EnvLike} from './paths';

import {closeSync, fstatSync, openSync, readFileSync, statSync} from 'fs';
import {join} from 'path';

import {
  exportIdentityOf,
  exportStampTrusted,
  readExportEpoch,
  stampDirOf,
  writeExportStamp,
} from '../beads/bd-export-stamp';
import {
  brList,
  brRefreshExport,
  brSpawnEnv,
  describeBrFailed,
  isBdWorkspaceDir,
  resolveRecordedBeadsDb,
  trackerOfDb,
} from '../beads/br';
import {BEADS_JSONL} from '../beads/jsonl';
import {sdkRun} from '../sdk-invocation';
import {probeErrorMessage} from './paths';
import {sidLabel} from './session-bead';

/** How long the prompt-time check waits for bd (a separate bound from the 60 s spawn timeout). */
export const PROMPT_BD_TIMEOUT_MS = 2_500;

/**
 * Moves PROMPT_BD_TIMEOUT_MS, in ms (a whole number from 1): for tests on a
 * loaded Mac, where a cold bd can take longer than the limit.
 */
export const PROMPT_BD_TIMEOUT_ENV_VAR = 'JUSTIN_SDK_BD_PROMPT_TIMEOUT_MS';

function promptTimeoutMs(env: EnvLike): number {
  const raw = env[PROMPT_BD_TIMEOUT_ENV_VAR];
  const value = raw == null || raw === '' ? Number.NaN : Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : PROMPT_BD_TIMEOUT_MS;
}

export type OwnExportMode = 'prompt' | 'status';

export type OwnExportCheck =
  /** bd held a bead the export lacked; the export was written again. */
  | {ids: string[]; kind: 'refreshed'}
  /** `prompt` only: bd holds beads the export lacks; not repaired here. */
  | {ids: string[]; kind: 'behind'; reason: string}
  /** Not a bd store this repo chose: nothing was checked. */
  | {kind: 'notBd'}
  /**
   * The export holds every bead of the session: its stamp said so (`stamp`, no
   * process ran), or bd did (`bd`).
   */
  | {how: 'bd' | 'stamp'; kind: 'current'}
  | {kind: 'failed'; reason: string};

/**
 * Which of `ids` no record of the export at `path` carries, and the identity
 * of the file read (from the same open file), or why unknown.
 */
function missingFromExport(
  path: string,
  ids: readonly string[],
):
  | {identity: ExportIdentity; ids: string[]; ok: true}
  | {ok: false; reason: string} {
  let text: string;
  let identity: ExportIdentity;
  try {
    const fd = openSync(path, 'r');
    try {
      identity = exportIdentityOf(fstatSync(fd));
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return {
      ok: false,
      reason: `could not read ${path}: ${probeErrorMessage(error)}`,
    };
  }
  const lines = text.split('\n');
  const missing: string[] = [];
  for (const id of ids) {
    const needle = JSON.stringify(id);
    // The substring is a prefilter; the record's own id decides.
    const held = lines.some((line) => {
      if (!line.includes(needle)) return false;
      try {
        const record: unknown = JSON.parse(line);
        return (
          record != null &&
          typeof record === 'object' &&
          (record as {id?: unknown}).id === id
        );
      } catch {
        return false;
      }
    });
    if (!held) missing.push(id);
  }
  return {identity, ids: missing, ok: true};
}

/** The export's identity now, or null when it cannot be read (then: ask bd). */
function identityNow(path: string): ExportIdentity | null {
  try {
    return exportIdentityOf(statSync(path));
  } catch {
    return null;
  }
}

/**
 * Check, for one recorded `.beads/` directory, that its export holds every
 * bead the bd store holds for `sessionId`. See the header for the modes.
 */
export function checkOwnBeadsExported(input: {
  beadsDir: string;
  env: EnvLike;
  mode: OwnExportMode;
  sessionId: string;
}): OwnExportCheck {
  if (!isBdWorkspaceDir(input.beadsDir)) return {kind: 'notBd'};
  const resolved = resolveRecordedBeadsDb(input.beadsDir);
  // `none` is a bd workspace whose repo did not choose bd (D3): the readers
  // keep what they did before. `failed` is named by the export read itself,
  // which locates its file through the same resolver.
  if (resolved.kind !== 'found' || trackerOfDb(resolved.db) !== 'bd') {
    return {kind: 'notBd'};
  }
  const exportPath = join(resolved.beadsDir, BEADS_JSONL);
  const stampDir = stampDirOf(resolved.db, brSpawnEnv(input.env));
  if (stampDir != null) {
    const identity = identityNow(exportPath);
    if (
      identity != null &&
      exportStampTrusted({
        dir: stampDir,
        identity,
        sessionId: input.sessionId,
      })
    ) {
      return {how: 'stamp', kind: 'current'};
    }
  }
  // Read before bd lists the store: a write after it makes the stamp moot.
  const epoch = stampDir == null ? undefined : readExportEpoch(stampDir);
  const target = {db: resolved.db, env: input.env};
  const listed = brList(
    target,
    {all: true, labels: [sidLabel(input.sessionId)]},
    input.mode === 'prompt' ? {bdTimeoutMs: promptTimeoutMs(input.env)} : {},
  );
  if (listed.kind !== 'ok') {
    return {
      kind: 'failed',
      reason: `whether ${exportPath} holds every bead of this session could not be checked against the bd store: ${describeBrFailed(listed)}`,
    };
  }
  const ids = listed.issues
    .filter((issue) => issue.status !== 'tombstone')
    .map((issue) => issue.id);
  const before = missingFromExport(exportPath, ids);
  if (!before.ok) return {kind: 'failed', reason: before.reason};
  if (before.ids.length === 0) {
    if (stampDir != null) {
      writeExportStamp({
        dir: stampDir,
        epoch,
        identity: before.identity,
        scope: {kind: 'session', sessionId: input.sessionId},
      });
    }
    return {how: 'bd', kind: 'current'};
  }
  const named = before.ids.join(', ');
  if (input.mode === 'prompt') {
    return {
      ids: before.ids,
      kind: 'behind',
      reason: `the bd store holds ${named}, which ${exportPath} lacks (an export written by bd itself replaced the SDK's); ${sdkRun('thread status')} writes it again`,
    };
  }
  // The repair's export stamps itself (bd-store.ts exportUnderLock).
  const refreshed = brRefreshExport(target);
  if (refreshed.kind === 'failed') {
    return {
      kind: 'failed',
      reason: `the bd store holds ${named}, which ${exportPath} lacks (an export written by bd itself replaced the SDK's), and writing the export again failed: ${describeBrFailed(refreshed)}`,
    };
  }
  const after = missingFromExport(exportPath, before.ids);
  if (!after.ok) return {kind: 'failed', reason: after.reason};
  if (after.ids.length > 0) {
    return {
      kind: 'failed',
      reason: `the bd store holds ${after.ids.join(', ')}, which ${exportPath} still lacks after it was written again`,
    };
  }
  return {ids: before.ids, kind: 'refreshed'};
}

/** `checkOwnBeadsExported` for each distinct directory, in order. */
export function ownBeadsExportChecks(input: {
  beadsDirs: readonly string[];
  env: EnvLike;
  mode: OwnExportMode;
  sessionId: string;
}): OwnExportCheck[] {
  return [...new Set(input.beadsDirs)].map((beadsDir) =>
    checkOwnBeadsExported({
      beadsDir,
      env: input.env,
      mode: input.mode,
      sessionId: input.sessionId,
    }),
  );
}

/** The reasons of the checks that could not be made, or found the export behind. */
export function ownBeadsExportProblems(
  checks: readonly OwnExportCheck[],
): string[] {
  return checks.flatMap((checked) =>
    checked.kind === 'failed' || checked.kind === 'behind'
      ? [checked.reason]
      : [],
  );
}
