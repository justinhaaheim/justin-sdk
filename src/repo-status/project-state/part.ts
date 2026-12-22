#!/usr/bin/env bun
/**
 * One part of a run, in a process of its own: gather.ts starts this file so
 * that parts made of synchronous git calls can run at the same time. The
 * request is JSON on stdin and the answer JSON on stdout. Not a command for
 * people: --help says so and does nothing.
 */

import type {CheckoutsReport} from '../checkouts';
import type {ReportOptions, RepoStatusReport} from '../report';
import type {DeviceFixture} from './device';
import type {DeviceValue, FetchOutcome, RepoSections, Section} from './types';

import {readFileSync} from 'node:fs';

import {writeStdout} from '../../write-stdout';

export type PartRequest =
  | {
      about: string[];
      fetch: FetchOutcome;
      kind: 'sections';
      root: string;
    }
  | {kind: 'checkouts'; paths: string[]; root: string}
  | {kind: 'device'; now: number; roots: string[]}
  | {kind: 'fetch'; root: string}
  | {kind: 'ledger'; options: ReportOptions};

type AnyPartAnswer =
  | {kind: 'checkouts'; report: CheckoutsReport}
  /** `report` null: not a git repository, or no baseline branch. */
  | {kind: 'device'; sections: Section<DeviceValue>[]}
  | {kind: 'fetch'; outcome: FetchOutcome}
  | {kind: 'ledger'; report: RepoStatusReport | null}
  | {kind: 'sections'; sections: RepoSections};

export type PartAnswer<K extends PartRequest['kind']> = Extract<
  AnyPartAnswer,
  {kind: K}
>;

async function answer(request: PartRequest): Promise<AnyPartAnswer> {
  switch (request.kind) {
    case 'checkouts': {
      const {collectCheckouts} = await import('./collect');
      return {
        kind: 'checkouts',
        report: collectCheckouts(request.root, request.paths),
      };
    }
    case 'device': {
      // Loaded here only: it reaches zod.
      const {collectDevice, fixtureDeviceDeps, realDeviceDeps} = await import(
        './device'
      );
      const now = new Date(request.now);
      const fixture = process.env.PROJECT_STATE_DEVICE_FIXTURE;
      const deps =
        fixture != null && fixture !== ''
          ? fixtureDeviceDeps(
              JSON.parse(readFileSync(fixture, 'utf8')) as DeviceFixture,
              now,
            )
          : realDeviceDeps(now);
      return {
        kind: 'device',
        sections: request.roots.map((root) => collectDevice(root, deps)),
      };
    }
    case 'fetch': {
      const {runFetch} = await import('./fetch');
      return {kind: 'fetch', outcome: runFetch(request.root, () => new Date())};
    }
    case 'ledger': {
      const {buildReport} = await import('../report');
      return {kind: 'ledger', report: buildReport(request.options)};
    }
    case 'sections': {
      const {collectSections} = await import('./collect');
      return {
        kind: 'sections',
        sections: collectSections(request.root, request),
      };
    }
  }
}

if (import.meta.main) {
  if (process.argv.length > 2) {
    console.log(
      'part.ts: one part of a repo-status run, started by gather.ts with a JSON request on stdin. Run repo-status instead: repo-status --help',
    );
  } else {
    const request = JSON.parse(readFileSync(0, 'utf8')) as PartRequest;
    await writeStdout(JSON.stringify(await answer(request)));
  }
}
