/**
 * home-base-dfilh.9: a session whose `thread handoff` was refused or deferred,
 * with no successor, is still the live one. Its status is derived as if no
 * handoff had run (D1), Part 1 and the inbox card add one line saying what
 * happened (D2), and a later real handoff still derives Handed off (D3).
 *
 * The session comes from refused-handoff-fixture.ts: real br, the real
 * handOff() and the real recordRefusal / recordDeferral, as `thread handoff`
 * runs them on exit 3 and 4. Nothing touches the real state folder or beads.
 */

import type {RefusedHandoffWorld as World} from './refused-handoff-fixture';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';

import {brShow} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {inboxJson, readInbox} from '../src/thread/session-inbox';
import {handedOffNotice} from '../src/thread/session-line';
import {
  loadSessionReport,
  renderThreadStatus,
} from '../src/thread/session-report';
import {
  addLabels,
  defer,
  handOffHere,
  refuse,
  REFUSED_NOW as NOW,
  REFUSED_SID as SID,
  refusedHandoffWorld,
} from './refused-handoff-fixture';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

const world = () => refusedHandoffWorld(sandboxes);

async function load(w: World, asIfYielded: boolean) {
  const report = await loadSessionReport({
    asIfYielded,
    cwd: w.repo,
    env: w.env,
    now: NOW,
    selector: null,
    sessionId: SID,
  });
  if (report.kind !== 'loaded') throw new Error(report.kind);
  return report;
}

async function partOne(w: World): Promise<string> {
  return renderThreadStatus(await load(w, false), {
    now: NOW,
    style: PLAIN_STYLE,
    timeZone: 'UTC',
  });
}

async function card(w: World): Promise<string> {
  const inbox = await readInbox({
    cwd: w.repo,
    days: 30,
    env: w.env,
    now: NOW,
    repo: null,
  });
  if (inbox.kind !== 'read') throw new Error(inbox.reason);
  const entry = inboxJson(inbox.read).sessions.find(
    (session) => session.sessionId === SID,
  );
  if (entry == null) throw new Error('the session is not in the inbox');
  return entry.card.status;
}

/** The stamp appendNote writes, as the note line holds it. */
const STAMP = String.raw`\d{4}-\d{2}-\d{2} \d{2}:\d{2}`;
const LIVE = 'no new session started; this session is still the live one.';

describe('thread status: a refused or deferred handoff (home-base-dfilh.9)', () => {
  test('D1: refused, no successor: the status it had before the handoff, never Handed off', async () => {
    const w = await world();
    const before = (await load(w, false)).status;
    const beforeYield = (await load(w, true)).status;
    expect(before.kind).toBe('openWork');
    await handOffHere(w);
    refuse(w);
    expect((await load(w, false)).status).toEqual(before);
    expect((await load(w, true)).status).toEqual(beforeYield);
    // The prompt-time notice reads the bead's own labels the same way.
    const shown = brShow({db: w.db, env: w.env}, w.beadId);
    if (shown.kind !== 'ok') throw new Error(shown.kind);
    expect(shown.issue.labels).toContain('handed-off');
    expect(handedOffNotice(shown.issue.labels)).toEqual({
      kind: 'noSuccessor',
      why: 'refused',
    });
  });

  test('D2: refused: Part 1 says Open work, adds the refused line, and never says Handed off', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    const text = await partOne(w);
    // The added line sits right under Status, in the same field group.
    expect(text).toMatch(
      new RegExp(
        String.raw`\n\* \*\*Status:\*\* ⚠️ Open work, no blocker\n\* \*\*Handoff:\*\* ⛔ Its handoff was refused at ${STAMP} \(usageHigh\): ${LIVE.replace(/\./g, String.raw`\.`)}\n`,
      ),
    );
    expect(text).toContain(
      'If you stop now the inbox will say: ⚠️ Open work, no blocker',
    );
    expect(text).not.toContain('Handed off');
  });

  test('D2: deferred: the same, with the deferred line', async () => {
    const w = await world();
    const before = (await load(w, false)).status;
    await handOffHere(w);
    defer(w);
    expect((await load(w, false)).status).toEqual(before);
    const text = await partOne(w);
    expect(text).toMatch(
      new RegExp(
        String.raw`\*\*Handoff:\*\* ⏳ Its handoff was deferred at ${STAMP} \(cmuxSlow\): no new session started`,
      ),
    );
    expect(text).not.toContain('Handed off');
  });

  test('D2: the inbox card: Open work with the refused line, not Handed off', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    const status = await card(w);
    expect(status).toMatch(
      new RegExp(
        String.raw`^⚠️ Open work, no blocker; ⛔ Its handoff was refused at ${STAMP} \(usageHigh\): no new session started; this session is still the live one\.$`,
      ),
    );
  });

  test('D3: refused, then a real handoff (successor-started): Handed off, and no refused line', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    addLabels(w, ['successor-started']);
    expect((await load(w, false)).status).toEqual({
      kind: 'handedOff',
      successor: null,
    });
    const text = await partOne(w);
    expect(text).toContain('* **Status:** 🤝 Handed off');
    expect(text).not.toContain('**Handoff:**');
  });

  test('D3: refused, then a successor linked (continued-by): Handed off to it', async () => {
    const w = await world();
    await handOffHere(w);
    refuse(w);
    addLabels(w, ['continued-by:t-next']);
    expect((await load(w, false)).status).toEqual({
      kind: 'handedOff',
      successor: 't-next',
    });
    expect(await partOne(w)).not.toContain('**Handoff:**');
  });

  test('a plain handoff with no refusal: still Handed off, as before', async () => {
    const w = await world();
    await handOffHere(w);
    expect((await load(w, false)).status).toEqual({
      kind: 'handedOff',
      successor: null,
    });
    expect(await card(w)).toBe('🤝 Handed off');
  });
});
