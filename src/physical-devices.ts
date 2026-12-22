/**
 * physical-devices — the one reader of `xcrun devicectl list devices`, shared
 * by home-base's reclaim (its device-support recipe) and repo-status
 * (home-base-5igc3.116.3 moved it here).
 *
 * devicectl writes its JSON to the file `--json-output` names; stdout is a
 * table. The list holds simulators too, so a device with
 * reality === 'simulated' is left out. Every other device counts, including one
 * whose reality is missing or null: a real iPhone was listed without it on
 * 2026-11-03 (Xcode 27.1).
 *
 * It imports zod, so anything on the CLI's eager path must load it lazily.
 */
import type {CommandRunner} from './command-runner';

import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod';

import {describeCommand, describeFailure} from './command-runner';
import {err, formatZodIssues, ok, type Result} from './result';

/**
 * One physical device. home-base's reclaim reads only `osVersion` and
 * `productType`; the other fields were added for repo-status's REACHING THE
 * DEVICE (home-base-5igc3.113.5), so it reads devicectl through this one
 * parser. Each is null when devicectl did not report it.
 */
export interface PhysicalDevice {
  /** `hardwareProperties.marketingName` ("iPhone 15"). */
  marketingName: string | null;
  /** `deviceProperties.name`, the name the device owner gave it. */
  name: string | null;
  /** null when devicectl did not report it. */
  osVersion: string | null;
  /** `connectionProperties.pairingState` ("paired"). */
  pairingState: string | null;
  productType: string;
  /**
   * `connectionProperties.tunnelState`. devicectl's table prints "available
   * (paired)" for `connected` or `disconnected` and "unavailable" for
   * `unavailable` (measured 2026-12-21, Xcode 27, jsonVersion 6).
   */
  tunnelState: string | null;
  /** `hardwareProperties.udid`, the id `devicectl device … --device` takes. */
  udid: string | null;
}

// The fields added for repo-status are `z.unknown()` and read with
// `stringOrNull`, so the schema accepts exactly what it accepted before they
// were added: reclaim's verdicts cannot change because of them.
const DevicectlSchema = z.looseObject({
  info: z.looseObject({outcome: z.string()}),
  result: z.looseObject({
    devices: z.array(
      z.looseObject({
        connectionProperties: z.unknown().optional(),
        deviceProperties: z
          .looseObject({
            name: z.unknown().optional(),
            osVersionNumber: z.string().optional(),
          })
          .optional(),
        hardwareProperties: z.looseObject({
          marketingName: z.unknown().optional(),
          productType: z.string(),
          reality: z.string().nullish(),
          udid: z.unknown().optional(),
        }),
      }),
    ),
  }),
});

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function fieldOf(value: unknown, key: string): unknown {
  return value != null && typeof value === 'object'
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The argv for one listing; the JSON lands in `file`. */
export function devicectlArgv(file: string): string[] {
  return ['xcrun', 'devicectl', 'list', 'devices', '--json-output', file];
}

/**
 * Every physical device devicectl knows, or why it could not say. It needs
 * only a runner.
 */
export function listPhysicalDevices(ctx: {
  run: CommandRunner;
}): Result<PhysicalDevice[]> {
  const dir = mkdtempSync(join(tmpdir(), 'reclaim-devicectl-'));
  const file = join(dir, 'devices.json');
  const argv = devicectlArgv(file);
  try {
    const result = ctx.run(argv, {timeoutMs: 60_000});
    if (result.status !== 0) return err(describeFailure(argv, result));
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      return err(
        `\`${describeCommand(argv)}\` wrote no readable JSON (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    const parsed = DevicectlSchema.safeParse(json);
    if (!parsed.success) {
      return err(
        `\`${describeCommand(argv)}\` wrote JSON in a shape this tool does not understand: ${formatZodIssues(parsed.error).join('; ')}`,
      );
    }
    if (parsed.data.info.outcome !== 'success') {
      return err(
        `\`${describeCommand(argv)}\` reported outcome "${parsed.data.info.outcome}"`,
      );
    }
    return ok(
      parsed.data.result.devices
        .filter((device) => device.hardwareProperties.reality !== 'simulated')
        .map((device) => ({
          marketingName: stringOrNull(device.hardwareProperties.marketingName),
          name: stringOrNull(device.deviceProperties?.name),
          osVersion: device.deviceProperties?.osVersionNumber ?? null,
          pairingState: stringOrNull(
            fieldOf(device.connectionProperties, 'pairingState'),
          ),
          productType: device.hardwareProperties.productType,
          tunnelState: stringOrNull(
            fieldOf(device.connectionProperties, 'tunnelState'),
          ),
          udid: stringOrNull(device.hardwareProperties.udid),
        })),
    );
  } finally {
    // Our own temp folder, made above; nothing else is ever removed here.
    rmSync(dir, {force: true, recursive: true});
  }
}
