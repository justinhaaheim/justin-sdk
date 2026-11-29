/**
 * The chain name at a spawned session's birth (home-base-9fp8c.6).
 *
 * THE RACE IT CLOSES. `thread spawn` reserves a first session's chain name
 * (home-base-9fp8c.2), and the session's capture used to claim it only in its
 * chain-name step (healChainName), several br calls after filing the bead. In
 * that window the inbox or the threads dashboard could read the bead, find no
 * `chain:` label, and have the registry hand its root an ordinary name; the
 * claim then found the root named, and the bead kept that name while the
 * Claude app and the cmux tab showed the reserved one.
 *
 * THE ORDER, and why:
 *
 * 1. HOLD, before the br create: a hold line in the registry, under its lock
 *    (holdChainNameReservation). The claim is exclusive from here: a `/clear`
 *    in the same process (a new session id, the same environment) finds the
 *    reservation claimed and gets an ordinary name. The bead id is not known
 *    yet, which is why this is a hold and not the claim.
 * 2. CREATE, with `chain:<name>` among the create's labels, so the bead is
 *    never without its name. Readers that hand names out (walkedSessionMarks)
 *    ask the registry only for a bead with no `chain:` label.
 * 3. CLAIM, at once after the create, before any other write: the claim line
 *    (claimChainNameReservation), the bead's first line in the registry, so
 *    every root -> name reader and `thread show <name>` reach the bead.
 *
 * FAILURE IS NOT EMPTY (critical rule 7). Each step that fails says why, in
 * the session bead's detail in capture.jsonl, and falls back to what the
 * capture did before:
 *
 * - The hold fails or is refused: the bead is filed without a name, and the
 *   chain-name step offers the reservation as before (home-base-9fp8c.2).
 * - The create fails: the hold stays this session's, and the next capture's
 *   create finds it and files the bead with the name.
 * - The claim line cannot be appended: the bead carries the name, the hold
 *   keeps the claim exclusive, and the registry names no chain for the bead.
 *   Until the claim line exists, `thread show <name>` finds no chain and the
 *   chain walks (`thread show`, `thread messages`) show the bead's chain with
 *   no name. The chain-name step of the same capture run appends it
 *   (healChainName, which asks the registry for a labelled first session
 *   whose environment carries a reservation).
 *
 * A successor (JUSTIN_SDK_CONTINUES typed before `claude`) claims nothing at
 * birth: its name is its chain's, which its link passes on.
 */

import type {EnvLike} from './paths';
import type {SessionBeadBirth} from './session-bead';

import {chainNameLabel, chainNameText} from './chain-name';
import {
  claimChainNameReservation,
  holdChainNameReservation,
} from './chain-names';
import {
  BR_LABEL_MAX,
  BR_LABEL_SHAPE,
  CHAIN_NAME_RESERVATION_ENV,
  CONTINUES_ENV,
} from './session-bead';

const NOTHING: SessionBeadBirth = {
  created: () => null,
  labels: [],
  note: null,
  unfiledNote: null,
};

/**
 * The birth step for the session `sessionId`, from the reservation id in its
 * environment. No reservation: nothing added and nothing said. Never throws.
 */
export function chainNameBirth(input: {
  /** TESTS ONLY: runs between the create and the claim line. */
  beforeClaim?: () => void;
  env: EnvLike;
  now?: Date;
  /** TESTS ONLY: a small pool. */
  pool?: readonly string[];
  sessionId: string;
}): SessionBeadBirth {
  const {env, sessionId} = input;
  const reservation = env[CHAIN_NAME_RESERVATION_ENV]?.trim() ?? '';
  if (reservation === '') return NOTHING;
  const unnamed = (why: string): SessionBeadBirth => ({
    ...NOTHING,
    note: `reservation ${reservation} not claimed at birth, so the bead is filed without a chain name and the capture's chain-name step decides: ${why}`,
  });
  if ((env[CONTINUES_ENV]?.trim() ?? '') !== '') {
    return unnamed(
      `${CONTINUES_ENV} marks a successor, whose name is its chain's`,
    );
  }
  const held = holdChainNameReservation({
    env,
    reservation,
    sessionId,
    ...(input.now != null ? {now: input.now} : {}),
    ...(input.pool != null ? {pool: input.pool} : {}),
  });
  if (held.kind !== 'held') return unnamed(held.reason);
  const text = chainNameText(held.name);
  const label = chainNameLabel(held.name);
  if (!BR_LABEL_SHAPE.test(label) || label.length > BR_LABEL_MAX) {
    return unnamed(
      `${text} (held for session ${sessionId}) makes the label ${label}, which br refuses`,
    );
  }
  const heldNote = held.before ? ', held by this session before' : '';
  return {
    created: (beadId) => {
      input.beforeClaim?.();
      const claimed = claimChainNameReservation({
        env,
        reservation,
        root: beadId,
        sessionId,
        ...(input.now != null ? {now: input.now} : {}),
        ...(input.pool != null ? {pool: input.pool} : {}),
      });
      return claimed.kind === 'claimed'
        ? `chain name ${text} labelled at birth: claimed reservation ${reservation}${heldNote}`
        : `chain name ${text} labelled at birth from reservation ${reservation}${heldNote}, but its claim line was NOT appended: ${claimed.reason}; the registry names no chain for ${beadId} until the capture's chain-name step appends it`;
    },
    labels: [label],
    note: null,
    unfiledNote: `chain name ${text} stays held for this session under reservation ${reservation}${heldNote}, so the next capture files the bead with it`,
  };
}
