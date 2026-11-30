/**
 * Where a loaded session's handoff pickup stands, read the one way `thread
 * status` and `thread inbox` both read it (home-base-j2k6m).
 *
 * `pickupState` (handoff-auto-pickup.ts) decides; this file gives it a loaded
 * session's export labels, the database read and the capture lock. The database
 * is read only for a session that is marked as a successor and whose export
 * lacks `picked-up`: an unmarked session pays no br read.
 */

import type {PickupLabelsRead, PickupState} from './handoff-auto-pickup';
import type {EnvLike} from './paths';
import type {SessionModel} from './session-model';

import {readCaptureLockHolder} from './capture-lock';
import {readBeadFromDb} from './export-behind';
import {pickupState} from './handoff-auto-pickup';
import {sessionBeadSighting} from './session-index';

/** The session bead's labels in the database, read once if the model has them. */
export function readModelBeadFromDb(
  model: SessionModel,
  env: EnvLike,
): PickupLabelsRead {
  if (model.exportBehind != null) {
    return {kind: 'read', labels: model.exportBehind.labels};
  }
  const sighting = sessionBeadSighting(model.sightings);
  if (sighting == null) {
    return {kind: 'failed', reason: 'the sessions index names no session bead'};
  }
  return readBeadFromDb({
    beadId: sighting.beadId,
    beadsDir: sighting.beadsDir,
    env,
  });
}

/**
 * The pickup state of one loaded session. `env` is the caller's: the launch
 * variable counts only when it is this session's own environment, so the inbox
 * sees a successor by its first user line or a recorded failure.
 */
export function sessionPickupState(
  model: SessionModel,
  input: {
    autoPickup: boolean;
    env: EnvLike;
    /** The database read; default `readModelBeadFromDb`. Tests count calls. */
    readLabels?: typeof readModelBeadFromDb;
  },
): PickupState {
  const {env} = input;
  const readLabels = input.readLabels ?? readModelBeadFromDb;
  return pickupState({
    autoPickup: input.autoPickup,
    env,
    exportLabels: model.beads.session?.labels ?? null,
    // home-base-ttztr: while an attempt holds the lock, the state is `running`.
    lockHolder: () => readCaptureLockHolder(model.sessionId, env),
    ownSession: env.CLAUDE_CODE_SESSION_ID === model.sessionId,
    readLabels: () => readLabels(model, env),
    sessionId: model.sessionId,
  });
}
