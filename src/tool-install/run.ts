/**
 * `justin-sdk tool list` and `tool fetch` (home-base-5igc3.100.2): the
 * handlers and their renderers. Every dependency is injected (env, clock,
 * git, output), so tests drive both with XDG_DATA_HOME and XDG_STATE_HOME
 * under $TMPDIR and never touch the real home folder. Only `runList` and
 * `runFetch` at the bottom read the real environment.
 */

import type {GitRunner} from './git';

import {
  type Field,
  fieldLines,
  type OutputStyle,
  outputStyle,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
} from '../cli-style';
import {formatLocalDate} from '../date';
import {writeStderrSync, writeStdout} from '../write-stdout';
import {
  type EarlierFailedAttempt,
  FETCH_RETRY_ATTEMPTS,
  FETCH_RETRY_DELAYS_MS,
  FETCH_TIMEOUT_MS,
  type FetchDeps,
  fetchInstallsWithRetries,
  type FetchOutcome,
  type FetchRetryWait,
  gitBranch,
  gitRemoteUrl,
} from './fetch';
import {runGit} from './git';
import {
  type Env,
  INSTALLED_MARKER_FILE,
  type InstallStatus,
  type ListedInstall,
  listInstallsWithStatus,
  type RecordRead,
  toolInstallPaths,
} from './tool-installs';

export interface ToolDeps {
  env: Env;
  git: GitRunner;
  gitPath?: string;
  now: () => Date;
  /** The wait between `tool fetch` retry passes; tests never really sleep. */
  sleep: (ms: number) => Promise<void>;
  style: OutputStyle;
  write: (text: string) => Promise<void> | void;
  writeError: (text: string) => void;
}

// ─── words ───────────────────────────────────────────────────────────────────

const MINUTE_MS = 60 * 1000;

function localTime(iso: string): string {
  const date = new Date(iso);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${formatLocalDate(date)} ${hh}:${mm}`;
}

/** "08:57:12": retries are seconds apart, so a retry line names seconds. */
function localClock(iso: string): string {
  const date = new Date(iso);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** "12 minutes ago", "3 hours ago", "2 days ago"; "in the future" when it is. */
export function ageWords(iso: string, now: Date): string {
  const ageMs = now.getTime() - Date.parse(iso);
  if (ageMs < -MINUTE_MS) return 'in the future';
  const minutes = Math.max(0, Math.floor(ageMs / MINUTE_MS));
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${plural(hours, 'hour')} ago`;
  return `${plural(Math.floor(hours / 24), 'day')} ago`;
}

function statusWords(status: InstallStatus, now: Date, color: boolean): string {
  switch (status.kind) {
    case 'current':
      return paint('up to date', ['green'], color);
    case 'behind':
      return paint(
        `behind ${plural(status.behind, 'commit')}, since ${localTime(status.since)} (${ageWords(status.since, now)})`,
        ['bold', 'yellow'],
        color,
      );
    case 'unknown':
      return paint('could not check', ['bold', 'red'], color);
  }
}

function checkedWords(record: RecordRead, now: Date): string {
  switch (record.kind) {
    case 'absent':
      return 'never';
    case 'unreadable':
      return 'unknown (the record cannot be read)';
    case 'read':
      return `${localTime(record.record.checkedAt)} (${ageWords(record.record.checkedAt, now)})${record.record.result === 'failed' ? ', failed' : ''}`;
  }
}

function asFetchDeps(deps: ToolDeps, recordDir: string): FetchDeps {
  return {
    env: deps.env,
    git: deps.git,
    gitPath: deps.gitPath,
    now: deps.now,
    recordDir,
    timeoutMs: FETCH_TIMEOUT_MS,
  };
}

// ─── list ────────────────────────────────────────────────────────────────────

/** What git says about one clone, for `tool list` (read-only). */
export interface CloneFacts {
  branch: string;
  remote: string;
}

function cloneFacts(deps: ToolDeps, currentDir: string): CloneFacts {
  const fetchDeps = asFetchDeps(deps, '');
  const remote = gitRemoteUrl(fetchDeps, currentDir);
  const branch = gitBranch(fetchDeps, currentDir);
  return {
    branch: branch.branch ?? `unknown: ${branch.error}`,
    remote: remote.url ?? `unknown: ${remote.error}`,
  };
}

function installFields(
  install: ListedInstall,
  facts: CloneFacts | null,
  now: Date,
  color: boolean,
): Field[] {
  const fields: Field[] = [
    {label: 'status', value: statusWords(install.status, now, color)},
  ];
  if (install.status.kind === 'unknown') {
    fields.push({label: 'why', value: install.status.why});
  }
  if (install.kind === 'install') {
    fields.push({label: 'checked', value: checkedWords(install.record, now)});
    const record =
      install.record.kind === 'read' &&
      install.record.record.result === 'checked'
        ? install.record.record
        : null;
    if (record?.dirty === true) {
      fields.push({
        label: 'local changes',
        value: paint(
          `yes: uncommitted changes besides ${INSTALLED_MARKER_FILE}`,
          ['yellow'],
          color,
        ),
      });
    }
    if (record != null && record.ahead > 0) {
      fields.push({
        label: 'ahead',
        value: paint(
          `${plural(record.ahead, 'commit')} the remote does not have`,
          ['yellow'],
          color,
        ),
      });
    }
  }
  if (facts != null) {
    fields.push({label: 'remote', value: facts.remote});
    fields.push({label: 'branch', value: facts.branch});
  }
  if (install.kind === 'install') {
    fields.push({
      label: 'commit',
      value:
        install.head.kind === 'read'
          ? install.head.sha.slice(0, 7)
          : `unknown: ${install.head.error}`,
    });
    fields.push({
      label: 'installed',
      value: `${localTime(install.marker.installedAt)} (${install.marker.sha.slice(0, 7)})`,
    });
  }
  fields.push({label: 'path', value: install.currentDir});
  return fields;
}

/** The `tool list` report, pure: tests render it with PLAIN_STYLE. */
export function renderList(input: {
  facts: ReadonlyMap<string, CloneFacts>;
  listing: ReturnType<typeof listInstallsWithStatus>;
  now: Date;
  style: OutputStyle;
}): string {
  const {facts, listing, now, style} = input;
  const {color, width} = style;
  const headerFields: Field[] = [
    {label: 'data folder', value: listing.dataDir},
    {label: 'records', value: listing.recordDir},
  ];
  if (listing.kind === 'unreadable') {
    headerFields.push({
      label: 'installs',
      value: paint(`could not list: ${listing.error}`, ['bold', 'red'], color),
    });
  } else {
    headerFields.push({
      label: 'installs',
      value:
        listing.installs.length === 0
          ? 'none found'
          : String(listing.installs.length),
    });
  }
  const header = [
    sectionHeader('Tool installs', {color, emoji: '📦'}),
    '',
    fieldLines(headerFields, {color, indent: stepColumn(0), width}),
  ].join('\n');
  const blocks =
    listing.kind === 'listed'
      ? listing.installs.map((install) =>
          [
            `${' '.repeat(stepColumn(0))}${paint(install.name, ['bold'], color)}`,
            fieldLines(
              installFields(
                install,
                facts.get(install.name) ?? null,
                now,
                color,
              ),
              {color, indent: stepColumn(1), width},
            ),
          ].join('\n'),
        )
      : [];
  return `${spacedList([header, ...blocks])}\n`;
}

function listJson(
  listing: ReturnType<typeof listInstallsWithStatus>,
  facts: ReadonlyMap<string, CloneFacts>,
): string {
  if (listing.kind === 'unreadable') {
    return `${JSON.stringify(listing, null, 2)}\n`;
  }
  return `${JSON.stringify(
    {
      dataDir: listing.dataDir,
      installs: listing.installs.map((install) => ({
        ...install,
        branch: facts.get(install.name)?.branch ?? null,
        remote: facts.get(install.name)?.remote ?? null,
      })),
      kind: listing.kind,
      recordDir: listing.recordDir,
    },
    null,
    2,
  )}\n`;
}

/**
 * `tool list`: read-only. Exit 0 when the data folder could be listed (an
 * install that reads unknown is shown, not an error), 1 when it could not.
 */
export async function listWith(
  deps: ToolDeps,
  options: {json: boolean},
): Promise<number> {
  const now = deps.now();
  const listing = listInstallsWithStatus({
    now,
    paths: toolInstallPaths(deps.env),
  });
  const facts = new Map<string, CloneFacts>();
  if (listing.kind === 'listed') {
    for (const install of listing.installs) {
      if (install.kind === 'install') {
        facts.set(install.name, cloneFacts(deps, install.currentDir));
      }
    }
  }
  await deps.write(
    options.json
      ? listJson(listing, facts)
      : renderList({facts, listing, now, style: deps.style}),
  );
  return listing.kind === 'listed' ? 0 : 1;
}

// ─── fetch ───────────────────────────────────────────────────────────────────

type FetchLine =
  | {install: ListedInstall & {kind: 'broken' | 'unreadable'}; kind: 'skipped'}
  | {
      /** The attempts that failed before the final one (F4), oldest first. */
      failedAttempts: EarlierFailedAttempt[];
      kind: 'fetched';
      outcome: FetchOutcome;
    };

/** One field per earlier failed attempt: what failed, and when. */
function earlierAttemptFields(
  failedAttempts: readonly EarlierFailedAttempt[],
  color: boolean,
): Field[] {
  return failedAttempts.map((failure) => ({
    label: `attempt ${failure.attempt}`,
    value: paint(
      `failed at ${localClock(failure.failedAt)}: ${failure.error}`,
      ['yellow'],
      color,
    ),
  }));
}

function fetchBlock(line: FetchLine, now: Date, style: OutputStyle): string {
  const {color, width} = style;
  const failed = (text: string): string => paint(text, ['bold', 'red'], color);
  let name: string;
  let fields: Field[];
  if (line.kind === 'skipped') {
    name = line.install.name;
    fields = [
      {label: 'result', value: failed('not fetched')},
      {label: 'why', value: line.install.status.why},
    ];
  } else {
    const {outcome} = line;
    const earlier = earlierAttemptFields(line.failedAttempts, color);
    name = outcome.name;
    switch (outcome.kind) {
      case 'checked': {
        const {record} = outcome;
        const status: InstallStatus =
          record.behind > 0 && record.behindSince != null
            ? {behind: record.behind, kind: 'behind', since: record.behindSince}
            : {kind: 'current'};
        fields = [
          {label: 'result', value: statusWords(status, now, color)},
          ...earlier,
          {label: 'record', value: outcome.recordPath},
        ];
        break;
      }
      case 'failed':
        fields = [
          {label: 'result', value: failed('could not check')},
          ...earlier,
          {
            label:
              line.failedAttempts.length === 0
                ? 'why'
                : `why (attempt ${line.failedAttempts.length + 1})`,
            value: outcome.error,
          },
          {
            label: 'record',
            value:
              outcome.writeError == null
                ? 'written as failed'
                : failed(`NOT written: ${outcome.writeError}`),
          },
        ];
        break;
      case 'unwritten':
        fields = [
          {
            label: 'result',
            value: failed('measured, but the record was NOT written'),
          },
          ...earlier,
          {label: 'why', value: outcome.error},
        ];
        break;
    }
  }
  return [
    `${' '.repeat(stepColumn(0))}${paint(name, ['bold'], color)}`,
    fieldLines(fields, {color, indent: stepColumn(1), width}),
  ].join('\n');
}

/** The stderr line before a retry pass, so a run by hand does not look hung. */
function retryWaitLine(wait: FetchRetryWait): string {
  return `justin-sdk tool fetch: could not fetch ${wait.names.join(', ')}; trying again in ${Math.round(wait.delayMs / 1000)} s (attempt ${wait.attempt} of ${wait.attempts}).\n`;
}

/**
 * `tool fetch [<name>] [--all]`. Exit 0 when every fetch worked (behind is
 * not a failure); 1 when any failed, a record could not be written, or an
 * install is broken or could not be examined; 2 for bad arguments.
 *
 * A failed fetch is retried (home-base-5igc3.100.7 F4): only the installs
 * whose fetch failed, up to {@link FETCH_RETRY_ATTEMPTS} attempts, waiting
 * {@link FETCH_RETRY_DELAYS_MS} between passes. A broken install or a folder
 * that could not be examined is not fetched, so it is not retried: it will
 * not heal in 40 s. The final attempt alone writes the record and decides
 * the exit code; the report names the attempts that failed before it.
 */
export async function fetchWith(
  deps: ToolDeps,
  options: {all: boolean; name: string | null},
): Promise<number> {
  if (options.all === (options.name != null)) {
    deps.writeError(
      'justin-sdk tool fetch: name one install, or pass --all (not both).\n',
    );
    return 2;
  }
  const paths = toolInstallPaths(deps.env);
  const listing = listInstallsWithStatus({now: deps.now(), paths});
  if (listing.kind === 'unreadable') {
    deps.writeError(
      `justin-sdk tool fetch: could not list ${listing.dataDir}: ${listing.error}\n`,
    );
    return 1;
  }
  let targets: ListedInstall[] = listing.installs;
  if (options.name != null) {
    const named = listing.installs.filter((i) => i.name === options.name);
    if (named.length === 0) {
      const known = listing.installs.map((i) => i.name);
      deps.writeError(
        `justin-sdk tool fetch: no install named "${options.name}" in ${listing.dataDir} (${known.length === 0 ? 'there are none' : `installs: ${known.join(', ')}`}).\n`,
      );
      return 2;
    }
    targets = named;
  }
  const fetchDeps = asFetchDeps(deps, paths.recordDir);
  const fetched = await fetchInstallsWithRetries(
    fetchDeps,
    targets.filter(
      (install): install is ListedInstall & {kind: 'install'} =>
        install.kind === 'install',
    ),
    {
      attempts: FETCH_RETRY_ATTEMPTS,
      delaysMs: FETCH_RETRY_DELAYS_MS,
      sleep: deps.sleep,
    },
    (wait) => deps.writeError(retryWaitLine(wait)),
  );
  const lines: FetchLine[] = targets.map((install): FetchLine => {
    if (install.kind !== 'install') return {install, kind: 'skipped'};
    const result = fetched.find((one) => one.install === install);
    if (result == null) {
      throw new Error(
        `justin-sdk tool fetch: no outcome for ${install.name} (a bug in fetchWith)`,
      );
    }
    return {
      failedAttempts: result.failedAttempts,
      kind: 'fetched',
      outcome: result.outcome,
    };
  });
  const now = deps.now();
  const {color, width} = deps.style;
  const header = [
    sectionHeader('Tool fetch', {color, emoji: '📦'}),
    '',
    fieldLines(
      [
        {label: 'data folder', value: paths.dataDir},
        {label: 'records', value: paths.recordDir},
        {
          label: 'installs',
          value: lines.length === 0 ? 'none found' : String(lines.length),
        },
      ],
      {color, indent: stepColumn(0), width},
    ),
  ].join('\n');
  await deps.write(
    `${spacedList([header, ...lines.map((line) => fetchBlock(line, now, deps.style))])}\n`,
  );
  const allWorked = lines.every(
    (line) => line.kind === 'fetched' && line.outcome.kind === 'checked',
  );
  return allWorked ? 0 : 1;
}

// ─── the real environment ────────────────────────────────────────────────────

function realDeps(): ToolDeps {
  return {
    env: process.env,
    git: runGit,
    now: () => new Date(),
    sleep: (ms) => Bun.sleep(ms),
    style: outputStyle(),
    write: (text) => writeStdout(text),
    writeError: writeStderrSync,
  };
}

export async function runList(options: {json: boolean}): Promise<number> {
  return await listWith(realDeps(), options);
}

export async function runFetch(options: {
  all: boolean;
  name: string | null;
}): Promise<number> {
  return await fetchWith(realDeps(), options);
}
