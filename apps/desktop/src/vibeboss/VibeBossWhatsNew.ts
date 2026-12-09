import { VibeBossWhatsNew } from "@t3tools/contracts";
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
const RELEASES_URL = `https://api.github.com/repos/${VIBEBOSS_RELEASE_REPOSITORY}/releases?per_page=100`;
const FETCH_TIMEOUT_MS = 8_000;

const SeenRecord = Schema.fromJsonString(Schema.Struct({ lastSeenVersion: Schema.String }));
const DownloadedNotes = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    body: Schema.String,
    releasedAt: Schema.optionalKey(Schema.String),
  }),
);
const GitHubReleases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    prerelease: Schema.optional(Schema.Boolean),
    body: Schema.optional(Schema.NullOr(Schema.String)),
    published_at: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
type GitHubReleases = typeof GitHubReleases.Type;
const encodeSeenRecord = Schema.encodeEffect(SeenRecord);
const decodeSeenRecord = Schema.decodeUnknownEffect(SeenRecord);
const encodeDownloadedNotes = Schema.encodeEffect(DownloadedNotes);
const decodeDownloadedNotes = Schema.decodeUnknownEffect(DownloadedNotes);
const decodeGitHubReleases = Schema.decodeUnknownEffect(GitHubReleases);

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

const isStableTag = (tag: string) => {
  const parsed = parseSemver(tag);
  return parsed !== null && parsed.prerelease.length === 0;
};

/** Published stable releases strictly between the last seen version and the current one. */
export function countSkippedReleases(
  releases: GitHubReleases,
  lastSeenVersion: string,
  currentVersion: string,
): number {
  return releases.filter(
    (release) =>
      !release.draft &&
      !release.prerelease &&
      isStableTag(release.tag_name) &&
      compareSemverVersions(release.tag_name.replace(/^v/, ""), lastSeenVersion) > 0 &&
      compareSemverVersions(release.tag_name.replace(/^v/, ""), currentVersion) < 0,
  ).length;
}

/** Called when an update finishes downloading, so the next launch has notes without the network. */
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
          input.fileSystem.writeFileString(
            input.path.join(input.stateDir, DOWNLOADED_NOTES_FILE),
            text,
          ),
        ),
        Effect.ignore,
      );

const fetchReleases = Effect.tryPromise({
  try: async () => {
    const response = await Electron.net.fetch(RELEASES_URL, {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`GitHub releases responded ${response.status}`);
    return (await response.json()) as unknown;
  },
  catch: () => "github-unreachable" as const,
}).pipe(Effect.flatMap(decodeGitHubReleases), Effect.option);

export const installVibeBossWhatsNew = Effect.fn("desktop.vibeboss.installWhatsNew")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = environment.path;
  const currentVersion = environment.appVersion;
  const seenPath = path.join(environment.stateDir, SEEN_FILE);
  const notesPath = path.join(environment.stateDir, DOWNLOADED_NOTES_FILE);

  const writeSeen = (version: string) =>
    encodeSeenRecord({ lastSeenVersion: version }).pipe(
      Effect.flatMap((text) => fileSystem.writeFileString(seenPath, text)),
      Effect.ignore,
    );

  const lastSeenVersion = yield* fileSystem.readFileString(seenPath).pipe(
    Effect.flatMap(decodeSeenRecord),
    Effect.map((record) => record.lastSeenVersion),
    Effect.orElseSucceed(() => null),
  );
  // Read before the backend starts, which creates the database on a fresh install.
  const hasExistingData = yield* fileSystem
    .exists(path.join(environment.stateDir, SERVER_DATABASE_FILE))
    .pipe(Effect.orElseSucceed(() => false));
  const decision = decideVibeBossWhatsNew({ currentVersion, lastSeenVersion, hasExistingData });
  if (decision === "record") yield* writeSeen(currentVersion);

  const resolveWhatsNew = Effect.gen(function* () {
    if (decision !== "show") return null;
    const downloaded = yield* fileSystem
      .readFileString(notesPath)
      .pipe(
        Effect.flatMap(decodeDownloadedNotes),
        Effect.option,
        Effect.map(Option.filter((notes) => notes.version === currentVersion)),
      );
    const releases =
      Option.isSome(downloaded) && lastSeenVersion === null ? Option.none() : yield* fetchReleases;
    const listed = Option.flatMap(releases, (list) =>
      Option.fromNullishOr(
        list.find((release) => release.tag_name.replace(/^v/, "") === currentVersion),
      ),
    );
    const body = Option.isSome(downloaded)
      ? downloaded.value.body
      : Option.isSome(listed)
        ? listed.value.body
        : null;
    const notes = parseVibeBossReleaseNotes(body);
    if (!notes) return null;
    const releasedAt = Option.isSome(listed)
      ? (listed.value.published_at ?? undefined)
      : Option.isSome(downloaded)
        ? downloaded.value.releasedAt
        : undefined;
    const skippedReleaseCount =
      lastSeenVersion !== null && Option.isSome(releases)
        ? countSkippedReleases(releases.value, lastSeenVersion, currentVersion)
        : undefined;
    return {
      version: currentVersion,
      notes,
      ...(releasedAt ? { releasedAt } : {}),
      ...(skippedReleaseCount ? { skippedReleaseCount } : {}),
    };
  });

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: VIBEBOSS_WHATS_NEW_GET_CHANNEL,
      payload: Schema.Void,
      result: Schema.NullOr(VibeBossWhatsNew),
      handler: () => resolveWhatsNew,
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: VIBEBOSS_WHATS_NEW_SEEN_CHANNEL,
      payload: Schema.String,
      result: Schema.Void,
      handler: writeSeen,
    }),
  );
});
