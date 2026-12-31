import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { fetchNotices } from "./Notices.ts";

const development = {
  appVersion: "0.1.117",
  platform: "darwin",
  isDevelopment: true,
  isPackaged: false,
} as const;
const local = "http://127.0.0.1:19483";
const serverTimeAt = 1_798_646_400_000;
const notice = {
  id: "21408257-0766-48b5-a94d-89ce926c5054",
  size: "s",
  zh: { title: "维护通知" },
  audience: "all",
  platform: "all",
  timing: "launch",
  repeat: "once",
  startsAt: serverTimeAt,
  endsAt: serverTimeAt + 3600000,
} as const;

it.effect("keeps known notices in order and constructs image URLs from the local feed only", () =>
  Effect.gen(function* () {
    const large = {
      ...notice,
      id: "76523d95-d20b-4447-85c5-4ef859fbf429",
      size: "l",
      zh: { title: "用量", button: "查看" },
      en: { title: "Usage", button: "View" },
      image: "f".repeat(64),
      action: { type: "page", page: "usage" },
      timing: "page",
      page: "agents",
      version: { op: "gte", value: "0.1.116" },
    } as const;
    const result = yield* fetchNotices(development, local, async () =>
      Response.json({
        serverTimeAt,
        notices: [
          { ...notice, imageUrl: "https://example.org/unused" },
          { ...notice, size: "future" },
          { ...large, action: { type: "unknown" } },
          { ...large, action: { type: "url", url: "http://example.org" } },
          { ...large, page: "new-page" },
          { ...large, image: "../invalid" },
          { ...large, imageUrl: "https://example.org/untrusted" },
        ],
      }),
    );
    assert.deepStrictEqual(result, {
      ok: true,
      version: development.appVersion,
      platform: "mac",
      serverTimeAt,
      notices: [notice, { ...large, imageUrl: local + "/api/vb/notices/images/" + large.image }],
    });
  }),
);

it.effect("keeps English-only and legacy notices around a notice with no copy", () =>
  Effect.gen(function* () {
    const { zh, ...base } = notice;
    const english = {
      ...base,
      size: "l",
      en: { title: "Maintenance", button: "Details" },
      action: { type: "url", url: "https://example.org" },
      imageEn: "a".repeat(64),
    } as const;
    const legacy = {
      ...base,
      id: "76523d95-d20b-4447-85c5-4ef859fbf429",
      size: "l",
      zh,
      image: "b".repeat(64),
    } as const;
    const images = local + "/api/vb/notices/images/";
    const result = yield* fetchNotices(development, local, async () =>
      Response.json({
        serverTimeAt,
        notices: [
          { ...english, imageEnUrl: "https://example.org/unused" },
          { ...base, id: "895461ed-cb61-4f33-9d1d-f464962274fe" },
          legacy,
        ],
      }),
    );
    assert.isTrue(result.ok);
    assert.deepStrictEqual(result.notices, [
      { ...english, imageEnUrl: images + english.imageEn },
      { ...legacy, imageUrl: images + legacy.image },
    ]);
  }),
);

it.effect("validates images, buttons and body text against the supplied languages", () =>
  Effect.gen(function* () {
    const { zh, ...base } = notice;
    const en = { title: "Maintenance" };
    const image = "c".repeat(64);
    const imageEn = "d".repeat(64);
    const both = { ...notice, size: "l", en, image, imageEn } as const;
    const action = { type: "update" };
    const result = yield* fetchNotices(development, local, async () =>
      Response.json({
        serverTimeAt,
        notices: [
          { ...base, size: "l", en },
          { ...base, size: "l", en, image, imageEn },
          { ...base, size: "l", zh, en, imageEn },
          { ...notice, size: "l", image, imageEn },
          { ...both, imageEn: "../invalid" },
          { ...base, size: "m", en, imageEn },
          { ...base, en, imageEn },
          { ...base, size: "m", en, action },
          { ...base, size: "m", en: { ...en, button: "View" } },
          { ...both, zh: { ...zh, button: "查看" }, action },
          { ...both, zh: { ...zh, body: "维护期间暂停服务" } },
          both,
        ],
      }),
    );
    assert.isTrue(result.ok);
    const images = local + "/api/vb/notices/images/";
    assert.deepStrictEqual(result.notices, [
      { ...both, imageUrl: images + image, imageEnUrl: images + imageEn },
    ]);
  }),
);

it.effect(
  "packaged builds ignore overrides, omit credentials and distinguish a valid empty list",
  () =>
    Effect.gen(function* () {
      const host = { ...development, isPackaged: true, platform: "win32" } as const;
      let requested: { url: string; credentials: RequestCredentials | undefined } | undefined;
      const result = yield* fetchNotices(host, local, async (url, init) => {
        requested = { url, credentials: init.credentials };
        return Response.json({ serverTimeAt, notices: [] });
      });
      assert.deepStrictEqual(requested, {
        url: "https://vibeboss.io/api/vb/notices",
        credentials: "omit",
      });
      assert.deepStrictEqual(result, {
        ok: true,
        platform: "win",
        version: host.appVersion,
        serverTimeAt,
        notices: [],
      });
    }),
);

it.effect("network, HTTP and malformed feed failures never look like an empty list", () =>
  Effect.gen(function* () {
    for (const request of [
      () => Promise.reject(new TypeError("offline")),
      async () => Response.json({ serverTimeAt, notices: [] }, { status: 503 }),
      async () => new Response("invalid JSON"),
      async () => Response.json({ notices: [] }),
    ]) {
      assert.deepStrictEqual(yield* fetchNotices(development, local, request), { ok: false });
    }
  }),
);

it.effect("aborts an outstanding request at ten seconds and returns failure", () =>
  Effect.gen(function* () {
    let aborted = false;
    const read = fetchNotices(
      development,
      local,
      (_url, { signal }) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted = true;
            reject(signal.reason);
          });
        }),
    );
    const task = yield* read.pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("9 seconds");
    assert.isFalse(aborted);
    yield* TestClock.adjust("1 second");
    assert.deepStrictEqual(yield* Fiber.join(task), { ok: false });
    assert.isTrue(aborted);
  }),
);
