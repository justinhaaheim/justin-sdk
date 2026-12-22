/**
 * --about matching (D6) and READ FIRST (D4): the items that would change what
 * the mayor does, each with the command that shows more. Pure functions over
 * the sections, so they are tested without git.
 *
 * D6: every --about value is a case-insensitive substring, matched the same way
 * against file paths, branch names and PR titles. No path-versus-word split:
 * `--about house-style` finds `src/rules/house-style.md`.
 */

import type {FetchAge} from '../fetch-age';
import type {
  AboutHit,
  BeadsValue,
  DeviceValue,
  EasBuildItem,
  EasProfileItem,
  FetchOutcome,
  HoldersPart,
  PairedDeviceItem,
  QuestionItem,
  ReadFirstItem,
  RepoSections,
  Section,
  SessionItem,
  SessionLive,
  SessionsValue,
  SourcePart,
} from './types';

import {popUpWords} from '../../thread/pop-up';

export function matchesAbout(text: string, about: string): boolean {
  return text.toLowerCase().includes(about.toLowerCase());
}

/**
 * Each --about value's hits among `files`, `name` and `title`. A value with no
 * hit is left out, so `[]` means "checked, and nothing here matches". The
 * caller decides what an unknown file list means: it passes `[]` for files it
 * could not read and reports that separately, never as a clean miss.
 */
export function aboutHits(
  about: readonly string[],
  item: {
    files: readonly string[] | null;
    name: string | null;
    title: string | null;
  },
): AboutHit[] {
  const hits: AboutHit[] = [];
  for (const value of about) {
    const files = (item.files ?? []).filter((f) => matchesAbout(f, value));
    const inName = item.name != null && matchesAbout(item.name, value);
    const inTitle = item.title != null && matchesAbout(item.title, value);
    if (files.length > 0 || inName || inTitle) {
      hits.push({about: value, files, inName, inTitle});
    }
  }
  return hits;
}

/** A local date and time to the minute: what a reader compares with a clock. */
export function localTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function lastFetchWords(age: FetchAge): string {
  if (age.kind === 'fetched') return `the last fetch, ${localTime(age.at)}`;
  if (age.kind === 'never') return 'no fetch ever made in this checkout';
  return `a last fetch whose time is unknown (${age.why})`;
}

/**
 * Null when the origin comparisons are as fresh as this run's fetch; otherwise
 * the words that qualify every one of them.
 */
export function originAsOf(fetch: FetchOutcome | null): string | null {
  if (fetch == null) return 'as of an unknown time: the repo could not be read';
  if (fetch.kind === 'checked') return null;
  return `as of ${lastFetchWords(fetch.lastFetch)}`;
}

export function plural(n: number, word: string): string {
  if (n === 1) return `${n} ${word}`;
  return `${n} ${/(?:ch|sh|s|x)$/u.test(word) ? `${word}es` : `${word}s`}`;
}

function quoteList(values: readonly string[]): string {
  return values.map((v) => `"${v}"`).join(', ');
}

function hitWords(hit: AboutHit): string {
  const parts: string[] = [];
  if (hit.files.length > 0) parts.push(`touches "${hit.about}"`);
  if (hit.inName) parts.push(`its name contains "${hit.about}"`);
  if (hit.inTitle) parts.push(`its title contains "${hit.about}"`);
  return parts.join(', and ');
}

const SECTION_NAMES: Record<keyof RepoSections, string> = {
  beads: 'BEADS AND QUESTIONS',
  branches: 'BRANCHES',
  device: 'REACHING THE DEVICE',
  main: 'MAIN',
  pullRequests: 'PULL REQUESTS',
  sessions: 'SESSIONS',
  worktrees: 'WORKTREES',
};

/** A session's id, short enough to read and long enough to find. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}

/** Why no fetch was made, as the output says it. */
export const SKIPPED_WHY = {
  callerLocks:
    'GIT_OPTIONAL_LOCKS=0 was set by the caller, so nothing was written',
  noFetchFlag: '--no-fetch',
} as const;

/**
 * The device section's reason for an app without eas.json: this tool does not
 * look, so it says so there. It is the same for every such app and nothing
 * failed, so READ FIRST leaves it out; a read that did fail has another reason.
 */
export const DEVICES_NOT_LOOKED_AT =
  'this tool looks up what a device has installed only for an app with eas.json, so they were not read';

/** triage live's states that this code has words for. */
const KNOWN_STATES: Readonly<Record<string, string>> = {
  closed: 'closed (no window open)',
  idle: 'idle, its window open',
  paused: 'paused (its process is stopped until it is resumed)',
  waking: 'waiting on its own background work, which will wake it',
};

/** "working", "idle (window open)", "closed", "unknown (why)", or the state itself. */
export function liveWords(live: SessionLive | null): string {
  if (live == null) return 'state not checked (not asked)';
  if (live.kind === 'couldNotCheck') {
    return `state could not be checked: ${live.reason}`;
  }
  // home-base-5igc3.123.1 A6: stopped at a pop-up in its tab, never "waiting
  // on its own background work".
  if (live.state === 'asking') {
    return live.ask == null
      ? 'waiting on you: a pop-up in its tab (its question was not given)'
      : `waiting on you: ${popUpWords(live.ask, new Date())}`;
  }
  if (live.state === 'working') {
    return live.helpersRunning > 0
      ? `working now (${plural(live.helpersRunning, 'helper')} running)`
      : 'working now';
  }
  const known = KNOWN_STATES[live.state];
  if (known != null) return known;
  const why = live.reason ?? 'no reason given';
  return live.state === 'unknown'
    ? `unknown (${why})`
    : `${live.state} (triage live's word, which this version does not know${live.reason == null ? '' : `: ${live.reason}`})`;
}

function sessionName(s: SessionItem): string {
  return `"${s.title ?? '(no title)'}" (${shortId(s.sessionId)})`;
}

function questionCount(s: SessionItem): string {
  const p0 = s.openQuestions.filter((q) => q.priority === 0).length;
  const p1 = s.openQuestions.filter((q) => q.priority === 1).length;
  if (s.openQuestions.length > 0) {
    return `${plural(s.openQuestions.length, 'open question')} (${p0} P0${p1 > 0 ? `, ${p1} P1` : ''})`;
  }
  if (s.inbox?.openQuestions != null && s.inbox.openQuestions > 0) {
    return `${plural(s.inbox.openQuestions, 'open question')} by the threads inbox`;
  }
  return "no open question in this repo's beads";
}

function touchesWords(s: SessionItem): string {
  if (s.footprints.length === 0) {
    return `its checkout is not known: ${s.footprintNote ?? 'no working directory'}`;
  }
  const where = s.footprints
    .map(
      (fp) =>
        `${fp.checkout}${fp.isPrimary ? ' (the primary checkout: its uncommitted paths are shared with every session there)' : ''}, branch ${fp.branch ?? 'detached HEAD'}${fp.isLast ? '' : ' (worked there earlier)'}`,
    )
    .join('; and ');
  const hits = s.hits.filter((h) => h.files.length > 0 || h.inTitle);
  if (hits.length === 0) return `in ${where}`;
  return `in ${where}; ${hits.map((h) => (h.files.length > 0 ? `its checkouts touch "${h.about}"` : `its title contains "${h.about}"`)).join(', ')}`;
}

/** Each checkout of a session, one per line; the primary marked once (F5). */
function checkoutLines(s: SessionItem): string {
  if (s.footprints.length === 0) {
    return `not known: ${s.footprintNote ?? 'no working directory'}`;
  }
  let primaryMarked = false;
  return s.footprints
    .map((fp) => {
      const primary = fp.isPrimary && !primaryMarked;
      if (primary) primaryMarked = true;
      return `${fp.checkout}  ${fp.branch ?? 'detached HEAD'}${primary ? ' (primary: its uncommitted paths are shared with every session there)' : ''}${fp.isLast ? '' : ' (worked there earlier)'}`;
    })
    .join('\n');
}

function touchesLines(s: SessionItem): string | null {
  const hits = s.hits.filter((h) => h.files.length > 0 || h.inTitle);
  if (hits.length === 0) return null;
  return hits
    .map((h) =>
      h.files.length > 0
        ? `"${h.about}": ${h.files.join(', ')}`
        : `"${h.about}": in its title`,
    )
    .join('\n');
}

/** What triage live says, in the words a contested headline quotes. */
function triageWords(live: SessionLive): string {
  if (live.kind === 'couldNotCheck') {
    return `triage live could not be checked (${live.reason})`;
  }
  if (live.state === 'closed') return 'triage live says closed';
  if (live.state === 'working') return 'triage live says working';
  return `triage live says ${liveWords(live)}`;
}

/**
 * V4 (home-base-5igc3.113.12): every source other than triage live that says
 * the session is running now, when triage live does not say working. A
 * process under an idle window agrees with triage, and so does one that
 * triage calls waking or paused, so it is no claim. Empty when nothing
 * contests triage's answer.
 */
export function runningClaims(s: SessionItem): string[] {
  const triage = s.live.kind === 'read' ? s.live.state : null;
  if (triage === 'working') return [];
  const claims: string[] = [];
  if (
    s.liveProcess === true &&
    triage !== 'idle' &&
    triage !== 'waking' &&
    triage !== 'paused' &&
    triage !== 'asking'
  ) {
    claims.push('a claude process is running it');
  }
  const inbox = s.inbox;
  if (
    inbox != null &&
    (inbox.ending === 'workingNow' || inbox.status.includes('Working'))
  ) {
    claims.push(
      `threads --json says "${inbox.status}"${inbox.ending === 'workingNow' ? ' (ending: workingNow)' : ''}`,
    );
  }
  return claims;
}

/**
 * The session's state as READ FIRST heads it: the least reassuring source
 * wins. When another source says it runs and triage live does not say
 * working, each source is quoted on one line, and it is never "stopped".
 */
function stateWords(s: SessionItem, waiting: boolean): string {
  const claims = runningClaims(s);
  if (claims.length > 0) {
    return `${claims.join('; ')}; ${triageWords(s.live)}${waiting ? '; a blocking question waits on you' : ''}`;
  }
  return `${liveWords(s.live)}${waiting ? '; stopped, waiting on you' : ''}`;
}

function sessionDisplay(
  s: SessionItem,
  waiting: boolean,
): ReadFirstItem['display'] {
  const fields: {label: string; value: string}[] = [
    {
      label: 'state',
      value: `${stateWords(s, waiting)}${s.disagreements.length > 0 ? '\nthe sources disagree about it: see SESSIONS' : ''}`,
    },
    {label: 'questions', value: questionCount(s)},
    {label: 'checkouts', value: checkoutLines(s)},
  ];
  const touches = touchesLines(s);
  if (touches != null) fields.push({label: 'touches', value: touches});
  return {fields, head: `Session ${sessionName(s)}`};
}

/**
 * States whose session holds its checkout now: running, about to run again, or
 * stopped halfway with its edits in place. All three belong on the first
 * screen, and none is "stopped, waiting on you".
 */
export function isActive(state: string): boolean {
  return (
    state === 'working' ||
    state === 'waking' ||
    state === 'paused' ||
    state === 'asking'
  );
}

function sessionItems(sessions: SessionsValue): ReadFirstItem[] {
  const items: ReadFirstItem[] = [];
  for (const s of sessions.shown) {
    const working = s.live.kind === 'read' && isActive(s.live.state);
    // V4: a session another source says is running counts as possibly
    // working, so it is on the first screen even when triage says closed.
    const contested = runningClaims(s);
    const matched = s.hits.length > 0;
    if (!working && contested.length === 0 && !s.waitingOnYou && !matched) {
      continue;
    }
    const files = [...new Set(s.hits.flatMap((h) => h.files))];
    const disagree =
      s.disagreements.length > 0
        ? ' The sources disagree about it: see SESSIONS.'
        : '';
    const mayRun = working || contested.length > 0;
    items.push({
      display: sessionDisplay(s, !working && s.waitingOnYou),
      files,
      kind: 'session',
      more: mayRun
        ? s.footprints[0] == null
          ? s.resume
          : `git -C ${s.footprints[0].checkout} status`
        : s.resume,
      text: working
        ? `Session ${sessionName(s)} is ${liveWords(s.live)}${s.live.kind === 'read' && s.live.state !== 'working' ? `, with ${questionCount(s)}` : ''}, ${touchesWords(s)}.${disagree}`
        : contested.length > 0
          ? `Session ${sessionName(s)}: ${stateWords(s, s.waitingOnYou)}; ${questionCount(s)}; ${touchesWords(s)}.${disagree}`
          : s.waitingOnYou
            ? `Session ${sessionName(s)} is stopped, waiting on you: ${questionCount(s)}; ${liveWords(s.live)}; ${touchesWords(s)}.${disagree}`
            : `Session ${sessionName(s)} is ${liveWords(s.live)}, with ${questionCount(s)}, ${touchesWords(s)}.${disagree}`,
    });
  }
  return items;
}

function ageWords(q: QuestionItem): string {
  if (q.ageDays == null) return 'age unknown (no date)';
  return `${plural(q.ageDays, 'day')} old (filed ${localTime(q.createdAt ?? '')})`;
}

/**
 * V5 (home-base-5igc3.113.12): an open question below P0 whose title or
 * description matches an --about value. Every P0 is in READ FIRST already
 * (D9); an in-progress one is a bead item.
 */
function matchedQuestionItems(
  beads: BeadsValue,
  brDb: string,
): ReadFirstItem[] {
  const at = beads.source.kind === 'git' ? ` at ${beads.source.rev}` : '';
  const matched = new Map(beads.matches.map((m) => [m.id, m.about]));
  return beads.openQuestions
    .filter(
      (q) =>
        q.priority !== 0 && q.status !== 'in_progress' && matched.has(q.id),
    )
    .map((q) => {
      const priority =
        q.priority == null ? 'priority unknown' : `P${q.priority}`;
      const about = quoteList(matched.get(q.id) ?? []);
      const blocks =
        q.blocking == null
          ? 'does not hold its session back'
          : `holds its session back: ${q.blocking.why} (${q.blocking.rule})`;
      return {
        display: {
          fields: [
            {label: 'matches', value: about},
            {label: 'blocking', value: blocks},
            {label: 'age', value: ageWords(q)},
            {
              label: 'session',
              value:
                q.sessionId == null
                  ? 'none (no sid: label)'
                  : `${q.sessionTitle == null ? '' : `"${q.sessionTitle}" `}(${shortId(q.sessionId)})`,
            },
          ],
          head: `Open ${priority} question ${q.id}${at}: ${q.title}`,
        },
        files: [],
        kind: 'question' as const,
        more: `${brDb} show ${q.id}`,
        text: `Open ${priority} question ${q.id}${at} matches ${about}, ${ageWords(q)}; it ${blocks}: ${q.title}`,
      };
    });
}

function questionItems(beads: BeadsValue, brDb: string): ReadFirstItem[] {
  const at = beads.source.kind === 'git' ? ` at ${beads.source.rev}` : '';
  return beads.openQuestions
    .filter((q) => q.priority === 0)
    .map((q) => ({
      display: {
        fields: [
          {label: 'age', value: ageWords(q)},
          {
            label: 'session',
            value:
              q.sessionId == null
                ? 'none (no sid: label)'
                : `${q.sessionTitle == null ? '' : `"${q.sessionTitle}" `}(${shortId(q.sessionId)})`,
          },
        ],
        head: `Open P0 question ${q.id}${at}: ${q.title}`,
      },
      files: [],
      kind: 'question' as const,
      more: `${brDb} show ${q.id}`,
      text: `Open P0 question ${q.id}${at}, ${ageWords(q)}, from ${q.sessionId == null ? 'no session (no sid: label)' : `session ${q.sessionTitle == null ? '' : `"${q.sessionTitle}" `}(${shortId(q.sessionId)})`}: ${q.title}`,
    }));
}

export function holderLines(holders: HoldersPart | null): string[] {
  if (holders == null) return [];
  if (holders.kind === 'notLookedUp') {
    return [`holders not looked up: run ${holders.command}`];
  }
  if (holders.kind === 'couldNotCheck') {
    return [
      `holders not checked: ${holders.reason}`,
      `run in that repo: ${holders.command}`,
    ];
  }
  if (holders.kind === 'failed') {
    return [`holders could not be checked: ${holders.reason}`];
  }
  if (holders.kind === 'notFound') {
    return [
      `holders could not be checked: br did not find the bead now (searched ${holders.searched.length > 0 ? holders.searched.join(', ') : 'no beads DB'})`,
    ];
  }
  if (holders.holders.length === 0)
    return ['held by no session (no sid: label)'];
  return holders.holders.map(
    (h) =>
      `held by ${h.sessionBeadId ?? '(session bead unknown)'} "${h.title ?? '(title unknown)'}" (${shortId(h.sessionId)}): ${h.inbox ?? `inbox status unknown (${h.problem ?? 'not loaded'})`}; ${liveWords(h.live)}`,
  );
}

function beadItems(beads: BeadsValue, brDb: string): ReadFirstItem[] {
  return beads.matches
    .filter((m) => m.status === 'in_progress')
    .map((m) => ({
      details: holderLines(m.holders),
      display: {
        fields: [
          {
            label: 'status',
            value: `in progress${m.isRequest ? ', a request' : ''}${m.priority == null ? '' : `, P${m.priority}`}`,
          },
          {label: 'matches', value: quoteList(m.about)},
        ],
        head: `Bead ${m.id}: ${m.title}`,
      },
      files: [],
      kind: 'bead' as const,
      more: `${brDb} show ${m.id}`,
      text: `Bead ${m.id} (in progress${m.isRequest ? ', a request' : ''}${m.priority == null ? '' : `, P${m.priority}`}) matches ${quoteList(m.about)}: ${m.title}`,
    }));
}

const SOURCE_NAMES: Record<keyof SessionsValue['sources'], string> = {
  liveProcesses: 'The live-process read (readLiveSessions)',
  scan: "repo-status's session scan",
  threads: 'threads --json',
  triageLive: 'triage live --json',
};

function sourceItems(sessions: SessionsValue): ReadFirstItem[] {
  const items: ReadFirstItem[] = [];
  for (const name of [
    'scan',
    'threads',
    'liveProcesses',
    'triageLive',
  ] as const) {
    const part: SourcePart = sessions.sources[name];
    if (part.kind !== 'couldNotCheck') continue;
    items.push({
      files: [],
      kind: 'couldNotCheck',
      more: part.command,
      text: `SESSIONS: ${SOURCE_NAMES[name]} could not be read, so its part is unknown: ${part.reason}`,
    });
  }
  return items;
}

/** A device's name and UDID, as a reader finds it in devicectl's list. */
export function deviceName(d: PairedDeviceItem): string {
  return `${d.name ?? '(no name)'} (${d.udid ?? 'no UDID'})`;
}

/** A profile builds for devices handed out directly: internal, not a simulator. */
export function isInternalDeviceProfile(p: EasProfileItem): boolean {
  return p.distribution === 'internal' && !p.simulator;
}

/** The newest FINISHED build of `profile` among those eas listed. */
export function newestFinished(
  builds: readonly EasBuildItem[],
  profile: string,
): EasBuildItem | null {
  const finished = builds
    .filter((b) => b.profile === profile && b.status === 'FINISHED')
    .sort((a, b) =>
      (b.createdAt ?? b.finishedAt ?? '').localeCompare(
        a.createdAt ?? a.finishedAt ?? '',
      ),
    );
  return finished[0] ?? null;
}

function devicePart(
  what: string,
  section: Section<unknown>,
): ReadFirstItem | null {
  if (section.kind !== 'couldNotCheck') return null;
  if (section.reason === DEVICES_NOT_LOOKED_AT) return null;
  return {
    files: [],
    kind: 'couldNotCheck',
    more: section.command,
    text: `REACHING THE DEVICE: ${what} could not be checked: ${section.reason}`,
  };
}

/**
 * What would stop a result reaching a device (D4, home-base-5igc3.113.5): an
 * internal profile whose newest finished build has another runtime than the
 * checkout, or none at all, or whose file has passed its expiration date; an
 * app on a device whose build has another runtime; no paired device
 * available; an app without eas.json that names no ship script; and every part
 * that could not be checked.
 */
function deviceItems(v: DeviceValue): ReadFirstItem[] {
  const items: ReadFirstItem[] = [];
  const unknown: ReadFirstItem[] = [];
  const runtime = v.runtime.kind === 'checked' ? v.runtime.value.value : null;
  const builds = v.builds.kind === 'checked' ? v.builds.value : null;

  if (v.profiles.kind === 'checked' && builds != null) {
    for (const profile of v.profiles.value.filter(isInternalDeviceProfile)) {
      const newest = newestFinished(builds.builds, profile.name);
      if (newest == null) {
        items.push({
          files: [],
          kind: 'device',
          more: builds.command,
          text: `No finished ${profile.name} build among the last ${builds.limit} iOS builds EAS lists: a device can get this checkout's work on the ${profile.name} profile only through a new build`,
        });
        continue;
      }
      const which = `the newest finished ${profile.name} build (${newest.appVersion ?? 'version unknown'}, ${newest.id})`;
      if (newest.runtime == null) {
        unknown.push({
          files: [],
          kind: 'couldNotCheck',
          more: builds.command,
          text: `REACHING THE DEVICE: ${which} has no runtime in eas's output, so whether an over-the-air update reaches it is unknown`,
        });
      } else if (runtime != null && newest.runtime !== runtime) {
        items.push({
          files: [],
          kind: 'device',
          more: builds.command,
          text: `An over-the-air update from this checkout cannot reach the ${profile.name} build on a device (build runtime ${newest.runtime}, checkout runtime ${runtime}): it needs a new build`,
        });
      }
      if (newest.expired === true) {
        items.push({
          files: [],
          kind: 'device',
          more: builds.command,
          text: `The expiration date EAS gives ${which} has passed (${localTime(newest.expiresAt ?? '')}): its file can likely no longer be installed, so a device that lacks it needs a new build`,
        });
      }
    }
  }

  if (v.devices.kind === 'checked') {
    const devices = v.devices.value;
    if (!devices.some((d) => d.available === true)) {
      items.push({
        files: [],
        kind: 'device',
        more: 'xcrun devicectl list devices',
        text:
          devices.length === 0
            ? 'No physical device is paired with this Mac'
            : `No paired device is available to this Mac now (${devices.length} paired: ${devices.map((d) => `${d.name ?? '(no name)'} ${d.state ?? 'state unknown'}`).join(', ')})`,
      });
    }
    for (const d of devices) {
      if (d.apps.kind === 'couldNotCheck') {
        unknown.push({
          files: [],
          kind: 'couldNotCheck',
          more: d.apps.command,
          text: `REACHING THE DEVICE: could not check what ${deviceName(d)} has installed: ${d.apps.reason}`,
        });
        continue;
      }
      if (d.apps.kind !== 'checked' || runtime == null) continue;
      for (const app of d.apps.value) {
        if (app.build?.runtime == null || app.build.runtime === runtime) {
          continue;
        }
        items.push({
          files: [],
          kind: 'device',
          more: `xcrun devicectl device info apps --device ${d.udid ?? ''}`,
          text: `${deviceName(d)} has ${app.name ?? app.bundleId} ${app.version ?? '(version unknown)'} (build ${app.bundleVersion ?? 'unknown'}, runtime ${app.build.runtime} by EAS build ${app.build.id}): an over-the-air update from this checkout (runtime ${runtime}) cannot reach it`,
        });
      }
    }
  }

  if (v.native?.shipsWith.kind === 'couldNotCheck') {
    const {command, reason} = v.native.shipsWith;
    const found = v.native.xcodeProjects.join(', ');
    unknown.push({
      files: [],
      kind: 'couldNotCheck',
      more: command,
      text: `REACHING THE DEVICE: could not tell how this app ships${found === '' ? '' : ` (${found})`}: ${reason}`,
    });
  }
  for (const [what, section] of [
    ['the checkout runtime', v.runtime],
    ['the eas.json build profiles', v.profiles],
    ['the EAS builds', v.builds],
    ['the paired devices', v.devices],
    ['the Mac build config', v.mac],
  ] as const) {
    const item = devicePart(what, section);
    if (item != null) unknown.push(item);
  }
  if (v.workflows == null) {
    unknown.push({
      files: [],
      kind: 'couldNotCheck',
      more: null,
      text: 'REACHING THE DEVICE: the .eas/workflows folder could not be read',
    });
  }
  if (v.macScreen.state === 'unknown') {
    unknown.push({
      files: [],
      kind: 'couldNotCheck',
      more: 'bun run justin-sdk signing-guard --status',
      text: `REACHING THE DEVICE: the Mac's screen lock could not be read (it matters for a local signing build): ${v.macScreen.reason}`,
    });
  }
  return [...items, ...unknown];
}

/** `owner/repo` from a PR's GitHub URL; null when the URL has another shape. */
function repoSlugOf(url: string): string | null {
  return /github\.com\/([^/]+\/[^/]+)\/pull\//u.exec(url)?.[1] ?? null;
}

/**
 * V3: one line counting every open and draft PR, each by number, a draft
 * marked and a base other than the default branch named ("3 open PRs: #7,
 * #9, draft #10 into worktree-skill-guidelines"). Null when there is none or
 * PRs could not be read (that is a could-not-check item of its own).
 */
export function pullRequestsItem(sections: RepoSections): ReadFirstItem | null {
  if (sections.pullRequests.kind !== 'checked') return null;
  const {indexCount, indexLimit, prs} = sections.pullRequests.value;
  if (prs.length === 0) return null;
  const main =
    sections.main.kind === 'checked' ? sections.main.value.branch : null;
  const each = [...prs]
    .sort((a, b) => a.number - b.number)
    .map(
      (pr) =>
        `${pr.isDraft ? 'draft ' : ''}#${pr.number}${pr.base === main ? '' : ` into ${pr.base}`}`,
    );
  const slug = prs.map((pr) => repoSlugOf(pr.url)).find((s) => s != null);
  const missing =
    indexCount >= indexLimit
      ? ` (gh listed its limit of ${indexLimit} PRs: older open ones may be missing)`
      : '';
  return {
    files: [],
    kind: 'pullRequests',
    more: slug == null ? 'gh pr list --state open' : `gh pr list -R ${slug}`,
    text: `${plural(prs.length, 'open PR')}: ${each.join(', ')}${missing}`,
  };
}

/** How many branch names the hidden-branches line spells out. */
const HIDDEN_NAMES = 12;

/**
 * V3: one line counting the branches repo-status hides by default (archive/,
 * or older than its window) that hold work not on main, by name. A branch
 * whose count of commits not on main is unknown is counted too: unknown is
 * never "nothing unmerged".
 */
export function hiddenBranchesItem(
  sections: RepoSections,
  root: string | null,
): ReadFirstItem | null {
  if (sections.branches.kind !== 'checked') return null;
  const hidden = sections.branches.value.listed.filter(
    (b) =>
      b.hiddenByDefault != null && (b.aheadOfMain == null || b.aheadOfMain > 0),
  );
  if (hidden.length === 0) return null;
  const named = hidden
    .slice(0, HIDDEN_NAMES)
    .map(
      (b) =>
        `${b.name} (${b.hiddenByDefault ?? ''}${b.aheadOfMain == null ? ', commits not on main unknown' : ''})`,
    );
  const rest =
    hidden.length > HIDDEN_NAMES
      ? `, and ${hidden.length - HIDDEN_NAMES} more in BRANCHES`
      : '';
  return {
    files: [],
    kind: 'hiddenBranches',
    more:
      root == null
        ? null
        : `bun run justin-sdk repo-status status --ledger-only --all --repo ${root}`,
    text: `${hidden.length} ${hidden.length === 1 ? 'branch' : 'branches'} repo-status hides by default ${hidden.length === 1 ? 'holds' : 'hold'} unmerged work: ${named.join(', ')}${rest}`,
  };
}

function couldNotCheck(
  name: keyof RepoSections,
  section: Section<unknown>,
): ReadFirstItem | null {
  if (section.kind !== 'couldNotCheck') return null;
  return {
    files: [],
    kind: 'couldNotCheck',
    more: section.command,
    text: `${SECTION_NAMES[name]} could not be checked: ${section.reason}`,
  };
}

/**
 * READ FIRST for one repo, in the order of D4 as this dispatch builds it:
 * main against origin, the fetch, every match of an --about value (with its
 * files), every footprint that could not be read while --about was given,
 * then every section that could not be checked. With no --about it says so.
 */
export function buildReadFirst(input: {
  about: readonly string[];
  /** `br --db <the repo's beads.db>`, for the commands beside beads. */
  brDb?: string;
  fetch: FetchOutcome | null;
  /** The repo's main checkout, for the commands of the counted lines. */
  root?: string;
  sections: RepoSections;
}): ReadFirstItem[] {
  const {about, fetch, sections} = input;
  const brDb = input.brDb ?? 'br';
  const items: ReadFirstItem[] = [];
  const pendingUnknown: ReadFirstItem[] = [];
  const asOf = originAsOf(fetch);

  const main = sections.main;
  if (main.kind === 'checked') {
    const {branch, upstream} = main.value;
    if (upstream === 'none') {
      items.push({
        files: [],
        kind: 'origin',
        more: null,
        text: `${branch} has no upstream and no origin/${branch}: its commits exist on this machine only`,
      });
    } else if (upstream.ahead > 0 || upstream.behind > 0) {
      const parts: string[] = [];
      if (upstream.ahead > 0) {
        parts.push(
          `${plural(upstream.ahead, 'commit')} ahead of ${upstream.ref} (not pushed)`,
        );
      }
      if (upstream.behind > 0) {
        parts.push(
          `${plural(upstream.behind, 'commit')} behind it (not pulled)`,
        );
      }
      items.push({
        files: [],
        kind: 'origin',
        more: main.value.more,
        text: `${branch} is ${parts.join(' and ')}${asOf == null ? '' : `, ${asOf}`}`,
      });
    }
  }

  if (fetch != null && fetch.kind !== 'checked') {
    items.push({
      files: [],
      kind: 'fetch',
      more: fetch.kind === 'skipped' ? null : fetch.command,
      text:
        fetch.kind === 'skipped'
          ? `No fetch was made (${SKIPPED_WHY[fetch.why]}): every comparison with origin is ${asOf ?? 'fresh'}`
          : `${fetch.reason}. Every comparison with origin is ${asOf ?? 'fresh'}`,
    });
  }

  // V3 (home-base-5igc3.113.12): open PRs and hidden unmerged branches are
  // on the first screen whatever --about says, each counted in one line.
  const prLine = pullRequestsItem(sections);
  if (prLine != null) items.push(prLine);
  const hiddenLine = hiddenBranchesItem(sections, input.root ?? null);
  if (hiddenLine != null) items.push(hiddenLine);

  if (sections.sessions.kind === 'checked') {
    items.push(...sessionItems(sections.sessions.value));
  }

  if (about.length === 0) {
    items.push({
      files: [],
      kind: 'noAbout',
      more: null,
      text: 'No --about was given, so nothing was matched against the request. Run again with --about <part of a path, a branch or a title>.',
    });
  } else {
    let matched = 0;
    const unknown: ReadFirstItem[] = [];
    if (sections.branches.kind === 'checked') {
      for (const branch of sections.branches.value.listed) {
        for (const hit of branch.hits) {
          matched += 1;
          const ahead =
            branch.aheadOfMain == null
              ? 'commits not on main: unknown'
              : `${plural(branch.aheadOfMain, 'commit')} not on main`;
          const hidden =
            branch.hiddenByDefault == null
              ? ''
              : `, hidden by repo-status by default: ${branch.hiddenByDefault}`;
          items.push({
            files: hit.files,
            kind: 'match',
            more: branch.more,
            text: `Branch ${branch.name} (${branch.where}, ${ahead}${hidden}) ${hitWords(hit)}`,
          });
        }
        if (branch.changedFiles == null) {
          unknown.push({
            files: [],
            kind: 'couldNotCheck',
            more: branch.more,
            text: `Could not check whether branch ${branch.name} touches ${quoteList(about)}: its changed files could not be read`,
          });
        }
        if (branch.origin.kind === 'differs' && branch.origin.originOnly > 0) {
          const originFiles = branch.origin.files;
          if (originFiles == null) {
            unknown.push({
              files: [],
              kind: 'couldNotCheck',
              more: branch.more,
              text: `Could not check whether ${branch.origin.ref} (${plural(branch.origin.originOnly, 'commit')} not in local ${branch.name}) touches ${quoteList(about)}: its changed files could not be read`,
            });
          } else {
            for (const hit of aboutHits(about, {
              files: originFiles,
              name: null,
              title: null,
            })) {
              matched += 1;
              items.push({
                files: hit.files,
                kind: 'match',
                more: `git -C ${branch.worktree ?? '.'} log --oneline ${branch.name}..${branch.origin.ref}`,
                text: `${branch.origin.ref} holds ${plural(branch.origin.originOnly, 'commit')} that local ${branch.name} lacks, and it touches "${hit.about}"${asOf == null ? '' : `, ${asOf}`}`,
              });
            }
          }
        }
        if (branch.origin.kind === 'unknown') {
          unknown.push({
            files: [],
            kind: 'couldNotCheck',
            more: branch.origin.command,
            text: `Could not compare branch ${branch.name} with its copy on origin: ${branch.origin.reason}`,
          });
        }
      }
    }
    if (sections.pullRequests.kind === 'checked') {
      for (const pr of sections.pullRequests.value.prs) {
        for (const hit of pr.hits) {
          matched += 1;
          items.push({
            files: hit.files,
            kind: 'match',
            more: pr.more,
            text: `${pr.isDraft ? 'Draft PR' : 'Open PR'} #${pr.number} (${pr.head} into ${pr.base}) ${hitWords(hit)}`,
          });
        }
        if (pr.files == null) {
          unknown.push({
            files: [],
            kind: 'couldNotCheck',
            more: pr.more,
            text: `Could not check whether PR #${pr.number} touches ${quoteList(about)}: its head branch ${pr.head} is not in this clone`,
          });
        }
      }
    }
    if (sections.worktrees.kind === 'checked') {
      for (const wt of sections.worktrees.value.checkouts) {
        for (const hit of wt.hits) {
          matched += 1;
          items.push({
            files: hit.files,
            kind: 'match',
            more: wt.more,
            text: `Uncommitted changes in ${wt.path} (${wt.branch ?? 'detached HEAD'}) touch "${hit.about}"`,
          });
        }
        if (wt.uncommitted == null) {
          unknown.push({
            files: [],
            kind: 'couldNotCheck',
            more: wt.more,
            text: `Could not check whether uncommitted changes in ${wt.path} touch ${quoteList(about)}: ${wt.uncommittedReason ?? 'they could not be read'}`,
          });
        }
      }
    }
    if (matched === 0) {
      items.push({
        files: [],
        kind: 'noMatch',
        more: null,
        text: `Nothing unmerged, in an open PR, or uncommitted matches ${quoteList(about)} (in the sections that could be checked)`,
      });
    }
    pendingUnknown.push(...unknown);
  }

  if (sections.beads.kind === 'checked') {
    const beads = sections.beads.value;
    items.push(...questionItems(beads, brDb));
    items.push(...matchedQuestionItems(beads, brDb));
    items.push(...beadItems(beads, brDb));
    if (about.length > 0 && beads.matches.length === 0) {
      items.push({
        files: [],
        kind: 'noMatch',
        more: null,
        text: `No bead that is not closed has ${quoteList(about)} in its title or description`,
      });
    }
    if (beads.unparsed.count > 0) {
      items.push({
        files: [],
        kind: 'couldNotCheck',
        more: null,
        text: `${plural(beads.unparsed.count, 'line')} of the beads export could not be read, and any of them could be an open question (${beads.unparsed.firstReason ?? 'no reason'})`,
      });
    }
  }
  if (sections.device.kind === 'checked') {
    items.push(...deviceItems(sections.device.value));
  }
  items.push(...pendingUnknown);
  if (sections.sessions.kind === 'checked') {
    items.push(...sourceItems(sections.sessions.value));
  }

  for (const name of [
    'main',
    'branches',
    'pullRequests',
    'worktrees',
    'sessions',
    'beads',
    'device',
  ] as const) {
    const item = couldNotCheck(name, sections[name]);
    if (item != null) items.push(item);
  }
  return items;
}
