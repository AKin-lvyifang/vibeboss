import { VibeBossWhatsNew, type VibeBossLocalizedReleaseNote } from "@t3tools/contracts";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { VIBEBOSS_RELEASE_REPOSITORY } from "@t3tools/shared/vibebossRelease";
import { parseVibeBossReleaseNotes } from "@t3tools/shared/vibebossReleaseNotes";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import {
  VIBEBOSS_WHATS_NEW_GET_CHANNEL,
  VIBEBOSS_WHATS_NEW_SEEN_CHANNEL,
} from "../ipc/channels.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";

const SEEN_FILE = "vibeboss-whats-new.json";
const DOWNLOADED_NOTES_FILE = "vibeboss-downloaded-release-notes.json";
const SERVER_DATABASE_FILE = "statev2.sqlite";
const RELEASES_API = `https://api.github.com/repos/${VIBEBOSS_RELEASE_REPOSITORY}/releases`;
const FETCH_TIMEOUT_MS = 8_000;
// A cached body shows at once; the skipped-release count only rides along if the list is this quick.
const SKIPPED_COUNT_WAIT_MS = 1_500;

const SeenRecord = Schema.fromJsonString(Schema.Struct({ lastSeenVersion: Schema.String }));
const DownloadedNotes = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    body: Schema.String,
    releasedAt: Schema.optionalKey(Schema.String),
  }),
);
const GitHubRelease = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optional(Schema.Boolean),
  prerelease: Schema.optional(Schema.Boolean),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  published_at: Schema.optional(Schema.NullOr(Schema.String)),
});
type GitHubRelease = typeof GitHubRelease.Type;
const GitHubReleases = Schema.Array(GitHubRelease);
type GitHubReleases = typeof GitHubReleases.Type;
const encodeSeenRecord = Schema.encodeEffect(SeenRecord);
const decodeSeenRecord = Schema.decodeUnknownEffect(SeenRecord);
const encodeDownloadedNotes = Schema.encodeEffect(DownloadedNotes);
const decodeDownloadedNotes = Schema.decodeUnknownEffect(DownloadedNotes);
const decodeGitHubReleases = Schema.decodeUnknownEffect(GitHubReleases);
const decodeGitHubRelease = Schema.decodeUnknownEffect(GitHubRelease);

export type VibeBossWhatsNewDecision = "show" | "record" | "none";

/**
 * Shows once per upgrade. Without a record, existing data means the user upgraded into the first
 * build that has this dialog; no data means a fresh install, which only records its version.
 */
export function decideVibeBossWhatsNew(input: {
  readonly currentVersion: string;
  readonly lastSeenVersion: string | null;
  readonly hasExistingData: boolean;
}): VibeBossWhatsNewDecision {
  if (input.lastSeenVersion === input.currentVersion) return "none";
  if (input.lastSeenVersion === null) return input.hasExistingData ? "show" : "record";
  return compareSemverVersions(input.currentVersion, input.lastSeenVersion) > 0 ? "show" : "record";
}

const releaseVersion = (release: GitHubRelease) => release.tag_name.replace(/^v/, "");

const isStableRelease = (release: GitHubRelease) => {
  const parsed = parseSemver(releaseVersion(release));
  return !release.draft && !release.prerelease && parsed !== null && parsed.prerelease.length === 0;
};

/**
 * Published stable releases strictly between the last seen version and the current one, or
 * undefined when the list does not reach back to the last seen version (it holds one page).
 */
export function countSkippedReleases(
  releases: GitHubReleases,
  lastSeenVersion: string,
  currentVersion: string,
): number | undefined {
  const stable = releases.filter(isStableRelease);
  if (
    !stable.some((release) => compareSemverVersions(releaseVersion(release), lastSeenVersion) <= 0)
  )
    return undefined;
  return stable.filter(
    (release) =>
      compareSemverVersions(releaseVersion(release), lastSeenVersion) > 0 &&
      compareSemverVersions(releaseVersion(release), currentVersion) < 0,
  ).length;
}

/** `unreachable` is worth retrying next launch; `missing` means GitHub answered without it. */
export type VibeBossFetched<A> =
  | { readonly _tag: "ok"; readonly value: A }
  | { readonly _tag: "missing" }
  | { readonly _tag: "unreachable" };

export interface VibeBossWhatsNewSources {
  readonly currentVersion: string;
  readonly lastSeenVersion: string | null;
  readonly hasExistingData: boolean;
  /** The body cached when this version was downloaded, if it is this version's. */
  readonly cachedNotes: Effect.Effect<Option.Option<{ body: string; releasedAt?: string }>>;
  readonly fetchReleases: Effect.Effect<VibeBossFetched<GitHubReleases>>;
  readonly fetchRelease: (version: string) => Effect.Effect<VibeBossFetched<GitHubRelease>>;
  readonly writeSeen: (version: string) => Effect.Effect<void>;
}

/**
 * One per launch: the answer is worked out once and kept, and acknowledging it updates memory first
 * so a remounted renderer never shows the same notes again.
 */
export const makeVibeBossWhatsNew = Effect.fn("desktop.vibeboss.makeWhatsNew")(function* (
  sources: VibeBossWhatsNewSources,
) {
  const { currentVersion, lastSeenVersion } = sources;
  const decision = decideVibeBossWhatsNew(sources);
  let seenVersion = lastSeenVersion;
  const markSeen = (version: string) =>
    Effect.suspend(() => {
      seenVersion = version;
      return sources.writeSeen(version);
    });
  if (decision === "record") yield* markSeen(currentVersion);

  const skippedCount = (releases: VibeBossFetched<GitHubReleases>) =>
    lastSeenVersion !== null && releases._tag === "ok"
      ? countSkippedReleases(releases.value, lastSeenVersion, currentVersion)
      : undefined;

  const build = (
    notes: VibeBossLocalizedReleaseNote,
    releasedAt: string | null | undefined,
    skippedReleaseCount: number | undefined,
  ): VibeBossWhatsNew => ({
    version: currentVersion,
    notes,
    ...(releasedAt ? { releasedAt } : {}),
    ...(skippedReleaseCount ? { skippedReleaseCount } : {}),
  });

  const resolve = Effect.gen(function* () {
    if (decision !== "show") return null;
    const cached = yield* sources.cachedNotes;
    const cachedNotes = Option.flatMap(cached, (entry) =>
      Option.fromNullishOr(parseVibeBossReleaseNotes(entry.body)),
    );
    if (Option.isSome(cached) && Option.isSome(cachedNotes)) {
      const releases =
        lastSeenVersion === null
          ? undefined
          : yield* sources.fetchReleases.pipe(Effect.timeoutOption(SKIPPED_COUNT_WAIT_MS));
      return build(
        cachedNotes.value,
        cached.value.releasedAt,
        releases && Option.isSome(releases) ? skippedCount(releases.value) : undefined,
      );
    }

    const releases = yield* sources.fetchReleases;
    const listed =
      releases._tag === "ok"
        ? releases.value.find((release) => releaseVersion(release) === currentVersion)
        : undefined;
    const release: VibeBossFetched<GitHubRelease> = listed
      ? { _tag: "ok", value: listed }
      : yield* sources.fetchRelease(currentVersion);
    if (release._tag === "unreachable") return null;
    const notes = release._tag === "ok" ? parseVibeBossReleaseNotes(release.value.body) : null;
    if (release._tag === "missing" || !notes) {
      // GitHub answered but there is nothing to show; asking again next launch would not change that.
      yield* markSeen(currentVersion);
      return null;
    }
    return build(notes, release.value.published_at, skippedCount(releases));
  });
  const resolveOnce = yield* Effect.cached(resolve);

  return {
    get: Effect.suspend(() =>
      seenVersion === currentVersion ? Effect.succeed(null) : resolveOnce,
    ),
    markSeen,
  };
});

let temporaryFileSequence = 0;

/** Each write gets its own temporary file, so overlapping writes can never interleave in one. */
export const writeFileAtomically = (
  fileSystem: FileSystem.FileSystem,
  filePath: string,
  text: string,
) =>
  Effect.suspend(() => {
    temporaryFileSequence += 1;
    const temporary = `${filePath}.${process.pid}-${temporaryFileSequence}.tmp`;
    return fileSystem.writeFileString(temporary, text).pipe(
      Effect.andThen(fileSystem.rename(temporary, filePath)),
      Effect.tapError(() => fileSystem.remove(temporary, { force: true }).pipe(Effect.ignore)),
    );
  });

/**
 * Called when an update finishes downloading, so the next launch has notes without the network.
 * Callers fork it: the install flow waits on the downloaded state, never on this file.
 */
export const rememberDownloadedVibeBossReleaseNotes = (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly stateDir: string;
  readonly version: string;
  readonly body: unknown;
  readonly releasedAt: string | undefined;
}) =>
  typeof input.body !== "string" || input.body.trim() === ""
    ? Effect.void
    : encodeDownloadedNotes({
        version: input.version,
        body: input.body,
        ...(input.releasedAt ? { releasedAt: input.releasedAt } : {}),
      }).pipe(
        Effect.flatMap((text) =>
          writeFileAtomically(
            input.fileSystem,
            input.path.join(input.stateDir, DOWNLOADED_NOTES_FILE),
            text,
          ),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Could not cache the downloaded release notes.", error),
        ),
      );

const fetchGitHub = <A, E>(url: string, decode: (raw: unknown) => Effect.Effect<A, E>) =>
  Effect.tryPromise({
    try: async () => {
      const response = await Electron.net.fetch(url, {
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`GitHub responded ${response.status}`);
      return (await response.json()) as unknown;
    },
    catch: () => "github-unreachable" as const,
  }).pipe(
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeed<VibeBossFetched<A>>({ _tag: "missing" })
        : decode(raw).pipe(
            Effect.map((value): VibeBossFetched<A> => ({ _tag: "ok", value })),
            Effect.orElseSucceed((): VibeBossFetched<A> => ({ _tag: "missing" })),
          ),
    ),
    Effect.orElseSucceed((): VibeBossFetched<A> => ({ _tag: "unreachable" })),
  );

export const installVibeBossWhatsNew = Effect.fn("desktop.vibeboss.installWhatsNew")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = environment.path;
  const currentVersion = environment.appVersion;
  const seenPath = path.join(environment.stateDir, SEEN_FILE);
  const notesPath = path.join(environment.stateDir, DOWNLOADED_NOTES_FILE);

  const lastSeenVersion = yield* fileSystem.readFileString(seenPath).pipe(
    Effect.flatMap(decodeSeenRecord),
    Effect.map((record) => record.lastSeenVersion),
    Effect.orElseSucceed(() => null),
  );
  // Read before the backend starts, which creates the database on a fresh install.
  const hasExistingData = yield* fileSystem
    .exists(path.join(environment.stateDir, SERVER_DATABASE_FILE))
    .pipe(Effect.orElseSucceed(() => false));

  const whatsNew = yield* makeVibeBossWhatsNew({
    currentVersion,
    lastSeenVersion,
    hasExistingData,
    cachedNotes: fileSystem
      .readFileString(notesPath)
      .pipe(
        Effect.flatMap(decodeDownloadedNotes),
        Effect.option,
        Effect.map(Option.filter((notes) => notes.version === currentVersion)),
      ),
    fetchReleases: fetchGitHub(`${RELEASES_API}?per_page=100`, decodeGitHubReleases),
    fetchRelease: (version) =>
      fetchGitHub(`${RELEASES_API}/tags/v${encodeURIComponent(version)}`, decodeGitHubRelease),
    writeSeen: (version) =>
      encodeSeenRecord({ lastSeenVersion: version }).pipe(
        Effect.flatMap((text) => writeFileAtomically(fileSystem, seenPath, text)),
        Effect.catch((error) =>
          Effect.logWarning("Could not record the last release notes seen.", error),
        ),
      ),
  });

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: VIBEBOSS_WHATS_NEW_GET_CHANNEL,
      payload: Schema.Void,
      result: Schema.NullOr(VibeBossWhatsNew),
      handler: () => whatsNew.get,
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: VIBEBOSS_WHATS_NEW_SEEN_CHANNEL,
      payload: Schema.String,
      result: Schema.Void,
      handler: whatsNew.markSeen,
    }),
  );
});
