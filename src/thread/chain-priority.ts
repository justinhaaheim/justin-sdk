/**
 * A session chain's own priority (home-base-qzftf.44, P1 and P3): the label
 * `chain-priority:<0-4>` on the chain's ROOT session bead, the first session
 * of the chain (no `continues:` label), whose id is the chain key that triage
 * prints. The root never changes across handoffs, so the priority follows the
 * chain with no carry step.
 *
 * This file is the one spelling of the label and the one reader of it, kept
 * free of br and of the chain walk so triage can import it cheaply. The
 * command that writes it is chain-priority-command.ts.
 *
 * Critical rule 7: no label is no priority (`none`), never a default number;
 * a label that does not parse, or two labels, is `unreadable` with why, never
 * dropped and never guessed.
 */

export const CHAIN_PRIORITY_LABEL_PREFIX = 'chain-priority:';

export type ChainPriority = 0 | 1 | 2 | 3 | 4;

const PRIORITY_TEXT = /^[0-4]$/u;

/** The label that stores `priority`. */
export function chainPriorityLabel(priority: ChainPriority): string {
  return `${CHAIN_PRIORITY_LABEL_PREFIX}${priority}`;
}

/** The `chain-priority:` labels among `labels`, sorted, exactly as stored. */
export function chainPriorityLabelsOf(labels: readonly string[]): string[] {
  return labels
    .filter((label) => label.startsWith(CHAIN_PRIORITY_LABEL_PREFIX))
    .sort();
}

export type ChainPriorityRead =
  | {kind: 'none'}
  | {kind: 'priority'; priority: ChainPriority}
  | {kind: 'unreadable'; reason: string};

function priorityOfText(text: string): ChainPriority | null {
  return PRIORITY_TEXT.test(text) ? (Number(text) as ChainPriority) : null;
}

/** The priority a root bead's labels hold (P1). */
export function readChainPriority(
  labels: readonly string[],
): ChainPriorityRead {
  const found = chainPriorityLabelsOf(labels);
  const [only] = found;
  if (only == null) return {kind: 'none'};
  if (found.length > 1) {
    return {
      kind: 'unreadable',
      reason: `it carries ${found.length} ${CHAIN_PRIORITY_LABEL_PREFIX} labels (${found.join(', ')}), so which one holds the priority is unknown`,
    };
  }
  const priority = priorityOfText(
    only.slice(CHAIN_PRIORITY_LABEL_PREFIX.length),
  );
  return priority == null
    ? {
        kind: 'unreadable',
        reason: `its label ${only} is not a priority from 0 to 4`,
      }
    : {kind: 'priority', priority};
}

export type ChainPriorityArgument =
  | {kind: 'bad'; reason: string}
  | {kind: 'none'}
  | {kind: 'set'; priority: ChainPriority};

/** The command's `<0-4|none>` argument (P2); anything else is bad input. */
export function parseChainPriorityArgument(
  text: null | string | undefined,
): ChainPriorityArgument {
  const typed = text?.trim() ?? '';
  if (typed === '') {
    return {
      kind: 'bad',
      reason: 'give the priority: a number from 0 to 4, or none to clear it',
    };
  }
  if (typed === 'none') return {kind: 'none'};
  const priority = priorityOfText(typed);
  return priority == null
    ? {
        kind: 'bad',
        reason: `"${typed}" is not a priority: give a number from 0 to 4, or none to clear it`,
      }
    : {kind: 'set', priority};
}
