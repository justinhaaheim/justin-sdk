/**
 * The one typed object `repo-status status` builds, prints as text before the
 * ledger, and prints as `--json`'s key `facts` (version 1). Design: home-base-5igc3.113, decisions D1 to D9.
 *
 * D3, FAILURE IS NEVER EMPTY: every section is a tagged value. `checked` with
 * an empty list means "looked, and there are none"; `couldNotCheck` carries the
 * reason and the command that failed; `notApplicable` says why the question
 * does not arise. A list that could not be read is never printed as empty.
 */

import type {BlockingVerdict} from '../../thread/blocking-units';
import type {PopUpAsk} from '../../thread/pop-up';
import type {FetchAge} from '../fetch-age';
import type {PrDetail} from '../report';

export const JSON_VERSION = 1;

export type Section<T> =
  | {command: string | null; kind: 'couldNotCheck'; reason: string}
  | {kind: 'checked'; value: T}
  | {kind: 'notApplicable'; reason: string};

/**
 * The narrow fetch of D5. `couldNotCheck` covers both a refused fetch (no
 * origin, or a refspec other than the one default) and a failed one; `ranAt`
 * is null when it was refused before running. `lastFetch` is FETCH_HEAD's age
 * read BEFORE the attempt, so a failure can never make it look fresh.
 */
export type FetchOutcome =
  | {
      command: string;
      /** What happened to FETCH_HEAD, which a failed fetch rewrites (measured). */
      fetchHead: string;
      kind: 'couldNotCheck';
      lastFetch: FetchAge;
      ranAt: string | null;
      reason: string;
      refused: boolean;
    }
  | {command: string; durationMs: number; kind: 'checked'; ranAt: string}
  /** `why`: --no-fetch, or the caller set GIT_OPTIONAL_LOCKS=0 (M3). */
  | {
      kind: 'skipped';
      lastFetch: FetchAge;
      why: 'callerLocks' | 'noFetchFlag';
    };

/** One --about value's hits on one item. Absent when nothing matched. */
export interface AboutHit {
  about: string;
  /** File names that contain the value. */
  files: string[];
  /** The branch name (or a PR's head) contains the value. */
  inName: boolean;
  /** A PR title contains the value. Always false for branches and worktrees. */
  inTitle: boolean;
}

export interface MainValue {
  /** The default branch every row was measured against. */
  branch: string;
  /** The command that lists the commits on each side. */
  more: string;
  /**
   * Null when origin comparisons are as fresh as this run's fetch; otherwise
   * the words that qualify them ("as of the last fetch, 2026-12-21 10:35").
   */
  originAsOf: string | null;
  /** `none`: no upstream and no origin/<branch>, so it exists here only. */
  upstream:
    | 'none'
    | {
        ahead: number;
        behind: number;
        kind: 'same-name' | 'tracked';
        ref: string;
      };
}

/** How a local branch's copy on origin compares with it. */
export type OriginCopy =
  | {
      command: string;
      kind: 'unknown';
      reason: string;
    }
  | {
      /** Files the origin copy changed against main; null when not read. */
      files: string[] | null;
      kind: 'differs';
      /** Commits here that origin's copy lacks. */
      localOnly: number;
      /** Commits on origin's copy that this branch lacks. */
      originOnly: number;
      ref: string;
    }
  | {kind: 'inSync'; ref: string}
  | {kind: 'none'};

export interface BranchItem {
  aheadOfMain: number | null;
  behindMain: number | null;
  /** Null when the list was not read: its footprint is unknown, never empty. */
  changedFiles: string[] | null;
  disposition: string;
  /** Why repo-status hides it by default, or null when it shows it. */
  hiddenByDefault: 'archive' | `older than ${number} days` | null;
  hits: AboutHit[];
  lastCommitDate: string;
  lastWork: string | null;
  more: string;
  name: string;
  origin: OriginCopy;
  /** Every PR whose head is this branch. NULL: "PR not checked", never "no PR". */
  prs: PrDetail[] | null;
  where: 'local' | 'remote-only';
  worktree: string | null;
}

export interface BranchesValue {
  /** Every branch with work not on main, and every branch origin holds more of. */
  listed: BranchItem[];
  merged: number;
  mirrored: number;
  /** Null when PRs were read; the reason when they were not. */
  prsNotChecked: string | null;
  total: number;
}

export interface PrItem {
  base: string;
  /**
   * The PR's changed files, measured as `filesAgainst` says; null when its
   * head is not in this clone or the diff could not be read.
   */
  files: string[] | null;
  /**
   * What `files` is measured against (home-base-5igc3.113.10 F2). `base`: a
   * stacked PR whose base is in this clone, so the files are its own (base
   * tip...head tip, origin's copies). `main`: a PR into main. `mainNotBase`: its
   * base is not in this clone, so the files are measured against main and
   * include the base's changes.
   */
  filesAgainst:
    | {base: string; kind: 'base'}
    | {includes: string; kind: 'mainNotBase'; main: string}
    | {kind: 'main'; main: string};
  head: string;
  /** The head branch has a row in this clone. */
  headInClone: boolean;
  hits: AboutHit[];
  isDraft: boolean;
  more: string;
  number: number;
  title: string;
  url: string;
}

export interface PullRequestsValue {
  indexCount: number;
  indexLimit: number;
  prs: PrItem[];
}

export interface WorktreeItem {
  branch: string | null;
  exists: boolean;
  failures: string[];
  hits: AboutHit[];
  isPrimary: boolean;
  more: string;
  path: string;
  /** Every uncommitted path; null when it could not be read. */
  uncommitted: string[] | null;
  uncommittedReason: string | null;
  upstream:
    | 'none'
    | {
        ahead: number;
        behind: number;
        kind: 'same-name' | 'tracked';
        ref: string;
      }
    | null;
}

export interface WorktreesValue {
  checkouts: WorktreeItem[];
  failures: string[];
}

/**
 * One source a section is built from, read once (home-base-5igc3.113.4, D3):
 * `read`, or `couldNotCheck` with the reason and the command that failed. A
 * source that could not be read makes its part of the section unknown, never
 * an empty list.
 */
export type SourcePart =
  | {command: string | null; kind: 'couldNotCheck'; reason: string}
  | {kind: 'read'; tookMs: number | null};

/** `triage live --json`'s four states (D7); `unknown` is never idle. */
/**
 * triage live's state, word for word: working, waking, paused, idle, closed or
 * unknown today. Open, because home-base can add one before a repo updates its
 * SDK, and a state this code does not know is shown as itself.
 */
export type LiveState = string;

export type SessionLive =
  | {
      /** home-base-5igc3.123.1: the pop-up of an asking session; absent or null otherwise. */
      ask?: PopUpAsk | null;
      cutOffAt: string | null;
      helpersRunning: number;
      kind: 'read';
      newestRecordAt: string | null;
      reason: string | null;
      state: LiveState;
      turnEndedAt: string | null;
      windowSeenAt: string | null;
    }
  | {kind: 'couldNotCheck'; reason: string};

/** An open question bead (issue_type question, or label `ask`). */
export interface QuestionItem {
  /** Whole days since it was filed; null when it carries no date. */
  ageDays: number | null;
  /**
   * Whether it holds its session back, by the SDK's one rule (`blockingOf`,
   * B1 to B4, through `verdictOf`, as triage uses it); null when it does not.
   * Group `blocking` is open at P0 or P1 (home-base-5igc3.113.12 V5).
   */
  blocking: BlockingVerdict | null;
  createdAt: string | null;
  id: string;
  priority: number | null;
  /** From its `sid:` label; null when it has none. */
  sessionId: string | null;
  /** The session's title when SESSIONS knows it. */
  sessionTitle: string | null;
  status: string;
  title: string;
}

/**
 * What a session's checkout holds (D8): its uncommitted paths and its
 * branch's changed files. Labelled as the checkout's, never the session's own
 * edits: several sessions can share one checkout.
 */
export interface SessionFootprint {
  branch: string | null;
  /** The branch's changed files against main; null when not known. */
  branchFiles: string[] | null;
  /** Why `branchFiles` is null or empty, in words. */
  branchFilesNote: string | null;
  checkout: string;
  /** The session's last working directory is in this checkout. */
  isLast: boolean;
  isPrimary: boolean;
  /** Every uncommitted path in the checkout; null when not read. */
  uncommitted: string[] | null;
}

export interface SessionItem {
  beadId: string | null;
  /** The session's checkout, from its working directory; null when unknown. */
  cwd: string | null;
  /** Each way the sources disagree about this session, in words. */
  disagreements: string[];
  /** Why `footprints` is empty or partial, in words; null when complete. */
  footprintNote: string | null;
  /**
   * Every checkout of WORKTREES its transcript worked in, the last one
   * first. A session that entered a worktree and came back still touches it.
   * Empty when none is known; `footprintNote` says why.
   */
  footprints: SessionFootprint[];
  hits: AboutHit[];
  /** threads --json's card for it; null when threads does not list it. */
  inbox: {
    ending: string | null;
    openQuestions: number | null;
    requests: number | null;
    section: string;
    status: string;
  } | null;
  /**
   * When it was last active. `transcript`: its last user or assistant
   * record (home-base-5igc3.113.3); `threads`: the inbox's stored time,
   * used only when the transcript was not read.
   */
  lastActive: {at: string; source: 'threads' | 'transcript'} | null;
  live: SessionLive;
  /** A claude process runs it: true, false, or null when that was not read. */
  liveProcess: boolean | null;
  /** Its open questions in this repo's beads, P0 first. */
  openQuestions: QuestionItem[];
  /** Its request beads that are not closed, in this repo's beads. */
  openRequests: number;
  resume: string | null;
  sessionId: string;
  /** Which sources list it. */
  sources: {
    liveProcess: boolean;
    scan: boolean;
    threads: boolean;
  };
  title: string | null;
  /**
   * Not working and waiting on Justin: an open question the SDK's blocking
   * rule puts in its "blocking" group (P0 or P1, `blockingOf`), or the inbox
   * says so (V5).
   */
  waitingOnYou: boolean;
}

export interface SessionsValue {
  /** The rest, counted in one line each by why they are not listed. */
  notListed: {count: number; why: string}[];
  /** Sessions not listed whose sources disagree, counted. */
  notListedDisagreements: number;
  /** Working now, idle with a window open, or stopped with open work. */
  shown: SessionItem[];
  sources: {
    liveProcesses: SourcePart;
    scan: SourcePart;
    threads: SourcePart;
    triageLive: SourcePart;
  };
  /** The scan's window in days (repo-status's 14-day session scan). */
  windowDays: number;
}

export type HoldersPart =
  | {
      holders: {
        inbox: string | null;
        live: SessionLive | null;
        problem: string | null;
        sessionBeadId: string | null;
        sessionId: string;
        title: string | null;
      }[];
      kind: 'found';
    }
  | {command: string; kind: 'notLookedUp'}
  /**
   * F7 (home-base-5igc3.113.10): not looked up, because opening the repo's
   * database with home-base's br could migrate it. `command` is `thread
   * holders`, to run in that repo, where its own br runs.
   */
  | {command: string; kind: 'couldNotCheck'; reason: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'notFound'; searched: string[]};

export interface BeadMatch {
  /** Which --about values its title or description contains. */
  about: string[];
  holders: HoldersPart | null;
  id: string;
  isRequest: boolean;
  priority: number | null;
  status: string;
  title: string;
}

export interface BeadsValue {
  /** Every bead not closed whose title or description matches, in progress first. */
  matches: BeadMatch[];
  /** Every open question, P0 first, then by priority. */
  openQuestions: QuestionItem[];
  /** Which file was read: the export now, or the export at a past commit. */
  source:
    | {kind: 'export'; modifiedAt: string; path: string}
    | {kind: 'git'; path: string; rev: string};
  /** In-progress requests that match no --about value, counted. */
  unmatchedInProgressRequests: {command: string; count: number};
  /** Export lines that did not parse: any could be a question. */
  unparsed: {count: number; firstReason: string | null};
}

/**
 * One eas.json build profile, `extends` resolved (home-base-5igc3.113.5, D10).
 * `channel` says where the channel came from: eas.json, a static app.json, an
 * app config the tool does not evaluate, or nowhere.
 */
export interface EasProfileItem {
  channel:
    | {file: string; source: 'appConfig'}
    | {source: 'app.json'; value: string}
    | {source: 'eas.json'; value: string}
    | {source: 'none'};
  developmentClient: boolean;
  /** eas.json's `distribution`; null when unset (eas's default is store). */
  distribution: string | null;
  name: string;
  simulator: boolean;
}

/** One build from `eas build:list --json` (iOS). */
export interface EasBuildItem {
  appBuildVersion: string | null;
  appVersion: string | null;
  bundleId: string | null;
  /** The update channel EAS recorded for the build; null when it has none. */
  channel: string | null;
  createdAt: string | null;
  /** `expiresAt` is before the run; null when eas gave no date. */
  expired: boolean | null;
  /** eas's `expirationDate`; null when it gave none. */
  expiresAt: string | null;
  finishedAt: string | null;
  gitCommit: string | null;
  id: string;
  profile: string | null;
  /** `runtime.version` (eas-cli 16+), else `runtimeVersion`; null when neither. */
  runtime: string | null;
  simulator: boolean | null;
  status: string;
}

export interface EasBuildsValue {
  builds: EasBuildItem[];
  command: string;
  limit: number;
  tookMs: number;
}

/** One app of this repo installed on a device, joined to its EAS build when one matches. */
export interface InstalledApp {
  /** The EAS build whose appBuildVersion equals its bundle version; null when none of the listed builds does. */
  build: {id: string; profile: string | null; runtime: string | null} | null;
  bundleId: string;
  bundleVersion: string | null;
  name: string | null;
  version: string | null;
}

export interface PairedDeviceItem {
  /** Installed apps of this repo: couldNotCheck when the device is locked or devicectl failed; notApplicable when it is not available. */
  apps: Section<InstalledApp[]>;
  /** devicectl lists it as reachable now ("available" in its table); null when its state is unknown. */
  available: boolean | null;
  model: string;
  name: string | null;
  osVersion: string | null;
  pairingState: string | null;
  /** devicectl's tunnel state: connected, disconnected (reachable), unavailable. */
  state: string | null;
  udid: string | null;
}

export interface MacVariantItem {
  bundleId: string;
  /** `~/Applications/<Scheme>.app`'s versions; `absent` when no copy is there. */
  installed:
    | {
        build: string | null;
        kind: 'installed';
        path: string;
        version: string | null;
      }
    | {kind: 'absent'; path: string}
    | {kind: 'unreadable'; path: string; reason: string};
  scheme: string;
  variant: string;
}

/**
 * An app without eas.json that is known by an Xcode project at the repo's top
 * level or by a `ship:*` script (home-base-5igc3.115.2): how it gets out, as
 * package.json names it. The scripts are read, never run.
 */
export interface NativeApp {
  /** The `ship:*`, `install:*` and `build:*` scripts; notApplicable with no package.json. */
  scripts: Section<{command: string; name: string}[]>;
  /** The `ship:*` names; couldNotCheck when package.json names none or cannot be read. */
  shipsWith: Section<string[]>;
  /** `.xcodeproj` and `.xcworkspace` names. */
  xcodeProjects: string[];
}

export interface DeviceValue {
  appleTeamId: string | null;
  builds: Section<EasBuildsValue>;
  /** Bundle ids this repo ships, used to pick its apps out of a device's list. */
  bundleIds: string[];
  /** Always "not recorded" for now: no source says which device is Justin's for this app. */
  deviceOwner: string;
  devices: Section<PairedDeviceItem[]>;
  mac: Section<MacVariantItem[]>;
  /** The Mac's screen lock; it matters only for a local signing build. */
  macScreen:
    | {reason: string; state: 'locked'}
    | {reason: string; state: 'unknown'}
    | {state: 'unlocked'};
  /** Left out for a repo with eas.json, and for one known only by its mac-build config. */
  native?: NativeApp;
  profiles: Section<EasProfileItem[]>;
  /** The EAS build quota: no read-only source is known. */
  quota: string;
  /** The checkout's runtime, and where it was read; couldNotCheck when unreadable. */
  runtime: Section<{note: string | null; source: string; value: string}>;
  /** `.eas/workflows/*.yml` file names; null when the folder could not be read. */
  workflows: string[] | null;
}

export interface RepoSections {
  beads: Section<BeadsValue>;
  branches: Section<BranchesValue>;
  device: Section<DeviceValue>;
  main: Section<MainValue>;
  pullRequests: Section<PullRequestsValue>;
  sessions: Section<SessionsValue>;
  worktrees: Section<WorktreesValue>;
}

export type ReadFirstKind =
  | 'bead'
  | 'couldNotCheck'
  | 'device'
  | 'fetch'
  /** Branches repo-status hides by default that hold unmerged work, counted (V3). */
  | 'hiddenBranches'
  | 'match'
  | 'noAbout'
  | 'noMatch'
  | 'origin'
  /** Every open and draft PR, counted in one line, whatever --about says (V3). */
  | 'pullRequests'
  | 'question'
  | 'session';

/**
 * How the text output stacks an item of several facts (home-base-5igc3.113.10
 * F5): a first line, then one labelled field per fact. Text only: `--json`
 * leaves it out, so the JSON keeps `text` as the one sentence it always was.
 */
export interface ReadFirstDisplay {
  fields: {label: string; value: string}[];
  head: string;
}

export interface ReadFirstItem {
  /** Lines printed under the item (a matched bead's holders); absent when none. */
  details?: string[];
  /** Text output only; never in --json (F5). */
  display?: ReadFirstDisplay;
  files: string[];
  kind: ReadFirstKind;
  /** The command that shows more, printed beside the item. */
  more: string | null;
  text: string;
}

/**
 * What READ FIRST's closing lines state (coverage.ts). A source is null when
 * its section could not be checked, never a zero. `matching` is null when no
 * --about was given, because nothing was compared.
 */
export interface ReadFirstCoverage {
  /** Branches with work not on main, whose changed files were read. */
  branches: {
    /** Of `read`: under archive/. */
    archived: number;
    /** Not in `read`: every commit is in an archive/ branch, which is. */
    copiedInArchive: number;
    /** Branches whose name, files or copy on origin match. */
    matching: number | null;
    /** Not in `read`: nothing in them is missing from main. */
    merged: number;
    /** Of `read`: older than repo-status's default window. */
    old: number;
    read: number;
    /** Of `read`: no local branch has the name. */
    remoteOnly: number;
  } | null;
  /** Checkouts whose uncommitted paths were read. */
  checkouts: {matching: number | null; read: number} | null;
  /** Open PRs, drafts included, whose changed files were read. */
  pullRequests: {matching: number | null; read: number} | null;
  /**
   * What was not read or not compared, in words. Only `[]` lets the output say
   * that nothing else matches.
   */
  unknown: string[];
}

export interface RepoState {
  /** Null when the repo could not be read at all, so nothing was fetched. */
  fetch: FetchOutcome | null;
  input: string;
  path: string;
  readFirst: ReadFirstItem[];
  readFirstCoverage: ReadFirstCoverage;
  /** The repo's main checkout; null when the path is not a readable repo. */
  root: string | null;
  sections: RepoSections;
  tookMs: number;
}

export interface ProjectState {
  about: string[];
  /** `--beads-at` values: each repo whose beads were read at a past commit. */
  beadsAt: {path: string; rev: string}[];
  fetch: boolean;
  /**
   * V8 (home-base-5igc3.113.12): each test-only fixture variable that is set,
   * with what it replaces; empty when none is. Non-empty, the output's first
   * lines say FIXTURE DATA, so a stray variable never passes as real data;
   * `--json` prints this as the object's first key.
   */
  fixtureData: string[];
  generatedAt: string;
  repos: RepoState[];
  version: typeof JSON_VERSION;
}
