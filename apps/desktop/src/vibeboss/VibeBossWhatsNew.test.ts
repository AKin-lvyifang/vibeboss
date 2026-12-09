import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import {
  countSkippedReleases,
  decideVibeBossWhatsNew,
  makeVibeBossWhatsNew,
  writeFileAtomically,
  type VibeBossFetched,
  type VibeBossWhatsNewSources,
} from "./VibeBossWhatsNew.ts";

const BODY = [
  "# 0.1.60 · 标题",
  "## 中文",
  "### 更新内容",
  "- **一条。** 说明",
  "## English",
  "**0.1.60 · Title**",
  "### What's new",
  "- **One.** Detail",
].join("\n");

const RELEASES = [
  { tag_name: "v0.1.60", body: BODY, published_at: "2026-12-09T10:33:29Z" },
  { tag_name: "v0.1.59" },
  { tag_name: "v0.1.58" },
  { tag_name: "v0.1.57" },
];

function harness(overrides: Partial<VibeBossWhatsNewSources> = {}) {
  const calls = { releases: 0, release: 0, seen: [] as string[] };
  const sources: VibeBossWhatsNewSources = {
    currentVersion: "0.1.60",
    lastSeenVersion: "0.1.57",
    hasExistingData: true,
    cachedNotes: Effect.succeedNone,
    fetchReleases: Effect.sync(() => {
      calls.releases += 1;
      return { _tag: "ok", value: RELEASES } as const;
    }),
    fetchRelease: () =>
      Effect.sync(() => {
        calls.release += 1;
        return { _tag: "missing" } as const;
      }),
    writeSeen: (version) => Effect.sync(() => void calls.seen.push(version)),
    ...overrides,
  };
  return makeVibeBossWhatsNew(sources).pipe(Effect.map((whatsNew) => ({ calls, whatsNew })));
}

const unreachable: VibeBossFetched<never> = { _tag: "unreachable" };

describe("decideVibeBossWhatsNew", () => {
  it("shows once per upgrade and stays quiet on fresh installs and downgrades", () => {
    const decide = (lastSeenVersion: string | null, hasExistingData = true) =>
      decideVibeBossWhatsNew({ currentVersion: "0.1.60", lastSeenVersion, hasExistingData });
    expect(decide("0.1.59")).toBe("show");
    expect(decide("0.1.60")).toBe("none");
    expect(decide("0.1.61")).toBe("record");
    expect(decide(null, false)).toBe("record");
    expect(decide(null, true)).toBe("show");
  });
});

describe("countSkippedReleases", () => {
  it("counts stable releases in between, and gives up when the list does not reach back", () => {
    const releases = [
      { tag_name: "v0.1.60" },
      { tag_name: "v0.1.59" },
      { tag_name: "v0.1.58" },
      { tag_name: "v0.1.58-nightly.1" },
      { tag_name: "v0.1.57", draft: true },
      { tag_name: "v0.1.56" },
    ];
    expect(countSkippedReleases(releases, "0.1.56", "0.1.60")).toBe(2);
    expect(countSkippedReleases(releases, "0.1.59", "0.1.60")).toBe(0);
    expect(countSkippedReleases(releases, "0.1.40", "0.1.60")).toBeUndefined();
  });
});

describe("makeVibeBossWhatsNew", () => {
  it.effect("falls back to GitHub when the cached body does not parse", () =>
    Effect.gen(function* () {
      const { whatsNew } = yield* harness({
        cachedNotes: Effect.succeedSome({ body: "<p>broken</p>" }),
      });
      const result = yield* whatsNew.get;
      expect(result?.notes.zh?.title).toBe("标题");
      expect(result?.skippedReleaseCount).toBe(2);
    }),
  );

  it.effect("shows a valid cache without waiting for a slow network", () =>
    Effect.gen(function* () {
      const { whatsNew } = yield* harness({
        cachedNotes: Effect.succeedSome({ body: BODY }),
        fetchReleases: Effect.never,
      });
      const fiber = yield* whatsNew.get.pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("2 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result?.notes.en?.title).toBe("Title");
      expect(result?.skippedReleaseCount).toBeUndefined();
    }),
  );

  it.effect("fetches by tag when the list lacks this version", () =>
    Effect.gen(function* () {
      let tagged = "";
      const { whatsNew } = yield* harness({
        fetchReleases: Effect.succeed({ _tag: "ok", value: RELEASES.slice(1) }),
        fetchRelease: (version) =>
          Effect.sync(() => {
            tagged = version;
            return { _tag: "ok", value: RELEASES[0]! } as const;
          }),
      });
      expect((yield* whatsNew.get)?.version).toBe("0.1.60");
      expect(tagged).toBe("0.1.60");
    }),
  );

  it.effect("records an unparsable body so the next launch does not ask GitHub again", () =>
    Effect.gen(function* () {
      const { whatsNew, calls } = yield* harness({
        fetchReleases: Effect.succeed({
          _tag: "ok",
          value: [{ tag_name: "v0.1.60", body: "## What's Changed\n- fix" }],
        }),
      });
      expect(yield* whatsNew.get).toBeNull();
      expect(calls.seen).toEqual(["0.1.60"]);
    }),
  );

  it.effect("retries next launch only when GitHub is unreachable", () =>
    Effect.gen(function* () {
      const { whatsNew, calls } = yield* harness({
        fetchReleases: Effect.succeed(unreachable),
        fetchRelease: () => Effect.succeed(unreachable),
      });
      expect(yield* whatsNew.get).toBeNull();
      expect(calls.seen).toEqual([]);
    }),
  );

  it.effect("asks GitHub once per launch and never reshows after it is acknowledged", () =>
    Effect.gen(function* () {
      const { whatsNew, calls } = yield* harness();
      expect(yield* whatsNew.get).not.toBeNull();
      expect(yield* whatsNew.get).not.toBeNull();
      expect(calls.releases).toBe(1);
      yield* whatsNew.markSeen("0.1.60");
      expect(yield* whatsNew.get).toBeNull();
      expect(calls.seen).toEqual(["0.1.60"]);
    }),
  );
});

describe("writeFileAtomically", () => {
  it.effect("gives every write its own temporary file and removes it when the rename fails", () =>
    Effect.gen(function* () {
      const written: string[] = [];
      const removed: string[] = [];
      let failRename = false;
      const fileSystem = FileSystem.makeNoop({
        writeFileString: (path) => Effect.sync(() => void written.push(path)),
        rename: (from) =>
          failRename
            ? Effect.fail(
                PlatformError.systemError({
                  module: "FileSystem",
                  method: "rename",
                  _tag: "PermissionDenied",
                  pathOrDescriptor: from,
                }),
              )
            : Effect.void,
        remove: (path) => Effect.sync(() => void removed.push(path)),
      });

      yield* Effect.all(
        [
          writeFileAtomically(fileSystem, "/state/seen.json", "a"),
          writeFileAtomically(fileSystem, "/state/seen.json", "b"),
        ],
        { concurrency: "unbounded" },
      );
      expect(new Set(written).size).toBe(2);

      failRename = true;
      yield* writeFileAtomically(fileSystem, "/state/seen.json", "c").pipe(Effect.ignore);
      expect(removed).toEqual([written.at(-1)]);
    }),
  );
});
