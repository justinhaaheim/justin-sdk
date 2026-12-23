/**
 * What a build folder holds that a rebuild does not give back: installed apps,
 * archives, packaged apps, and debug symbols. ONE search for two tools
 * (home-base-qxz04.31.1, closing home-base-7omom.1.39): reclaim's build recipes,
 * where it was written (home-base-rlep1), and worktree-retire's C9 guard.
 *
 * A search that could not read one folder says so in `problem`. Its lists are
 * then incomplete, and "found nothing" may not be read from them (critical
 * rule 7).
 */

import {basename, join, sep} from 'node:path';

import {walkTree} from './tree-walk';

export interface EntryScan {
  archives: string[];
  /** Absolute paths of every `.XCInstall/*.app`. */
  installs: string[];
  /** Absolute paths of every `.app` built for the Mac (isMacBuildPath). */
  macBuilds: string[];
  /**
   * Everything else that was built to be kept: a packaged app (.apk, .aab,
   * .dmg, .pkg), a `.XCInstall` folder, and any .app or .dSYM that is not a
   * simulator build. worktree-retire reads it; reclaim has its own rules for
   * these (it copies Release dSYMs out first) and does not.
   */
  others: string[];
}

/**
 * Xcode's suffixes for builds that run on a device or simulator, not the Mac.
 * A `<config>` ending in anything else counts as a Mac build, including an
 * unknown suffix and `-maccatalyst`: a false match only bars an entry from its
 * group, while a miss could let a group delete a Mac app (rlep1.10 G5).
 */
const NON_MAC_CONFIG =
  /-(?:appletvos|appletvsimulator|iphoneos|iphonesimulator|watchos|watchsimulator|xros|xrsimulator)$/;

const SIMULATOR_CONFIG =
  /-(?:appletvsimulator|iphonesimulator|watchsimulator|xrsimulator)$/;

const PACKAGED = /\.(?:aab|apks?|dmg|pkg|prefpane|saver)$/i;

/** Something packed. A build seldom writes one, and a person may have. */
const PACKED = /\.(?:7z|tar|tar\.[a-z0-9]+|tgz|zip)$/;

/** An app, an archive or debug symbols, packed by hand or by a build script. */
const ZIPPED = /\.(?:app|dsym|ipa|xcarchive)\.(?:7z|tar|tar\.gz|tgz|zip)$/;

/**
 * What an app is signed with. A lost upload key cannot be made again. Every
 * React Native project has the same public debug.keystore.
 */
const SIGNING =
  /\.(?:jks|keystore)|\.(?:mobileprovision|p12|p8|pfx|provisionprofile)$|^key(?:store)?\.properties$/;
/** The same, but packages ship files of these names too, such as a roots.pem. */
const SIGNING_OR_SHIPPED = /\.(?:cer|key|pem)$/;

/** Where SwiftPM clones packages: its own folders, never a person's. */
export const SWIFTPM_CLONE =
  /(?:^|\/)(?:SourcePackages|\.build)\/(?:checkouts|repositories)\//u;

/**
 * The same and the binary packages it downloads, which come as archives:
 * artifacts, and prebuilts (swift-syntax, in home-base src/triage/app, 2026-12-22).
 */
const SWIFTPM_OWN =
  /(?:^|\/)(?:SourcePackages|\.build)\/(?:artifacts|checkouts|prebuilts|repositories)\//u;

/**
 * rlep1.10 G5: `rel` (from the entry) is a `.app` directly in the top-level
 * `Build/Products/<config>` of a Mac config. An iOS bundle under `Debug-iphoneos`
 * or `Index.noindex/Build/Products/…` is ordinary build output and does not count.
 */
function isMacBuildPath(rel: string): boolean {
  const [build, products, config, name, ...rest] = rel.split(sep);
  return (
    build === 'Build' &&
    products === 'Products' &&
    config != null &&
    !NON_MAC_CONFIG.test(config) &&
    name?.toLowerCase().endsWith('.app') === true &&
    rest.length === 0
  );
}

/**
 * True inside an .xcframework, a node_modules or a Pods folder: a .dSYM there
 * was shipped by a package, not built here, and comes back with it. Read from
 * the first real plan (home-base-qxz04.31.2, F1): 42 folders were held by the
 * prebuilt symbols of expo-image, expo-modules-jsi and Pods. An .app there is
 * still a built thing.
 */
function isShippedByPackage(entry: string, rel: string): boolean {
  return [basename(entry), ...rel.split(sep).slice(0, -1)].some(
    (part) =>
      part === 'node_modules' ||
      part === 'Pods' ||
      part.endsWith('.xcframework'),
  );
}

/** True below a node_modules or a Pods folder, where a package manager writes. */
function isInstalled(entry: string, rel: string): boolean {
  return [basename(entry), ...rel.split(sep).slice(0, -1)].some(
    (part) => part === 'node_modules' || part === 'Pods',
  );
}

/** True when some folder above `rel` is one of Xcode's simulator build folders. */
function isSimulatorBuild(entry: string, rel: string): boolean {
  return [basename(entry), ...rel.split(sep).slice(0, -1)].some((part) =>
    SIMULATOR_CONFIG.test(part),
  );
}

/**
 * Every installed app, Mac build, archive and other built thing anywhere under
 * `entry`, with no depth cap. A Mac build is walked into, so an archive inside
 * it is still found. Names match without case, as the disk does.
 *
 * `signing`, `packed` (any archive, R9 of home-base-qxz04.31.7) and `results`
 * (test results, .xcresult) are for worktree-retire only (home-base-qxz04.31.4,
 * A5), so they are not part of the scan reclaim reads. NOT COUNTED, because every
 * build writes them again: .framework, .bundle, .plugin, .appex, .aar.
 */
export function scanEntry(entry: string): {
  packed: string[];
  problem: string | null;
  results: string[];
  scan: EntryScan;
  signing: string[];
} {
  const packed: string[] = [];
  const results: string[] = [];
  const signing: string[] = [];
  const scan: EntryScan = {
    archives: [],
    installs: [],
    macBuilds: [],
    others: [],
  };
  const walked = walkTree(entry, ({dirent, path, rel}) => {
    const name = dirent.name.toLowerCase();
    const parent = basename(join(rel, '..')).toLowerCase();
    if (parent === '.xcinstall' && name.endsWith('.app')) {
      scan.installs.push(path);
      return 'skip';
    }
    if (name.endsWith('.ipa') || name.endsWith('.xcarchive')) {
      scan.archives.push(path);
      return 'skip';
    }
    if (name.endsWith('.xcresult')) {
      results.push(path);
    }
    if (
      !dirent.isDirectory() &&
      name !== 'debug.keystore' &&
      (SIGNING.test(name) ||
        (SIGNING_OR_SHIPPED.test(name) &&
          !isInstalled(entry, rel) &&
          !SWIFTPM_CLONE.test(path)))
    ) {
      signing.push(path);
    }
    if (
      PACKED.test(name) &&
      !dirent.isDirectory() &&
      !isInstalled(entry, rel) &&
      !SWIFTPM_OWN.test(path)
    ) {
      packed.push(path);
    }
    if (isMacBuildPath(rel)) scan.macBuilds.push(path);
    if (
      PACKAGED.test(name) ||
      ZIPPED.test(name) ||
      (dirent.isDirectory() &&
        (name === '.xcinstall' ||
          (name.endsWith('.xcframework') && !isInstalled(entry, rel)) ||
          ((name.endsWith('.app') ||
            (name.endsWith('.dsym') &&
              !name.endsWith('.xctest.dsym') &&
              !isShippedByPackage(entry, rel))) &&
            !isSimulatorBuild(entry, rel))))
    ) {
      scan.others.push(path);
    }
    return undefined;
  });
  return {
    packed,
    problem: walked.ok ? null : walked.error,
    results,
    scan,
    signing,
  };
}

/** Every built thing of a finished scan, each once, without what sits inside another. */
export function builtThings(scan: EntryScan): string[] {
  const all = [
    ...new Set([
      ...scan.archives,
      ...scan.installs,
      ...scan.macBuilds,
      ...scan.others,
    ]),
  ].sort();
  return all.filter(
    (path) => !all.some((other) => path.startsWith(`${other}${sep}`)),
  );
}
