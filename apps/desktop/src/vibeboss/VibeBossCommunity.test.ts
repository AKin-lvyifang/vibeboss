import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DesktopCommunityCommand, CommunityReview } from "@t3tools/contracts/vibebossCommunity";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { makeClient } from "./VibeBossAccountClient.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DailyActivity from "./DailyActivity.ts";
import { makeAccount } from "./VibeBossAccount.ts";
import { makeLease } from "./FreeTunnelLease.ts";

const decode = Schema.decodeUnknownEffect(DesktopCommunityCommand);
const decodeReview = Schema.decodeUnknownEffect(CommunityReview);
it.effect(
  "only sends desktop community commands to the account host, stripping session fields from replies",
  () =>
    Effect.gen(function* () {
      const session = yield* (yield* SecureRandom.SecureRandom).uuidV4();
      let authenticated = false,
        url = "";
      const client = yield* makeClient("darwin").pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((req) => {
            authenticated = req.headers.authorization === "Bearer " + session;
            url = req.url;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                req,
                Response.json({
                  type: "mine",
                  review: null,
                  revision: 0,
                  reportedItem: false,
                  reportedReviews: [],
                  hidden: false,
                  session,
                }),
              ),
            );
          }),
        ),
      );
      const input = yield* decode({
        type: "mine",
        item: "skill:test",
        reviewIds: [1],
        url: "https://other.invalid",
      });
      const result = yield* client.community(session, input);
      assert.isTrue(authenticated);
      assert.strictEqual(new URL(url).origin, "https://api.echoink.cn");
      assert.strictEqual(new URL(url).pathname, "/api/vb/community/mine");
      assert.strictEqual(result.type, "mine");
      assert.isFalse("session" in result);
      assert.isTrue(
        yield* Effect.isFailure(decode({ type: "fetch", url: "https://other.invalid" })),
      );
    }).pipe(Effect.provide(NodeCrypto.layer)),
);

const profile = { nickname: "林间", avatarUrl: null, color: 2 } as const;
const status = {
  email: "private@example.test",
  serverTimeAt: 1,
  state: "none",
  kind: null,
  endsAt: null,
  nextStartsAt: null,
  binding: { deviceId: null, name: null, version: 0, isCurrentDevice: false },
  trial: { accountRemaining: 3, canStart: true },
};

it.effect(
  "keeps legacy reviews readable and sends only the selected identity and profile data",
  () =>
    Effect.gen(function* () {
      const review = {
        id: 1,
        alias: "用户-1234567890",
        stars: 4,
        text: "体验",
        updated: 1000,
        rev: 1,
      };
      assert.deepEqual(yield* decodeReview(review), review);
      const session = yield* (yield* SecureRandom.SecureRandom).uuidV4();
      const calls: string[] = [];
      const client = yield* makeClient("darwin").pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((req) =>
            Effect.sync(() => {
              const url = new URL(req.url);
              calls.push(url.pathname);
              assert.equal(req.headers.authorization, "Bearer " + session);
              const respond = (body: unknown, status = 200) =>
                HttpClientResponse.fromWeb(req, Response.json(body, { status }));
              if (url.pathname === "/api/vb/status") return respond(status);
              assert.equal(url.origin, "https://api.echoink.cn");
              if (req.body._tag === "FormData") {
                const file = req.body.formData.get("avatar");
                if (file instanceof File) {
                  assert.equal(file.size, 3);
                  assert.equal(file.type, "image/png");
                  return respond({ error: "AVATAR_INVALID" }, 400);
                }
                assert.equal(req.body.formData.get("reset"), "1");
                return respond({ type: "profile", profile: { ...profile, email: status.email } });
              }
              if (req.body._tag !== "Uint8Array") throw Error("expected JSON");
              const json = new TextDecoder().decode(req.body.body);
              if (url.pathname.endsWith("/review")) {
                assert.include(json, '"anonymous":false');
                return respond({ error: "NICKNAME_REQUIRED" }, 400);
              }
              assert.equal(json, '{"nickname":"bad"}');
              return respond({ error: "NICKNAME_INVALID" }, 400);
            }),
          ),
        ),
      );
      assert.isUndefined((yield* client.status(session)).profile);
      const send = (command: unknown) =>
        decode(command).pipe(Effect.flatMap((input) => client.community(session, input)));
      assert.deepEqual(
        yield* send({ type: "profile", action: "nickname", nickname: "bad", email: "ignored" }),
        { type: "error", reason: "invalid", code: "NICKNAME_INVALID" },
      );
      assert.deepEqual(
        yield* send({ type: "profile", action: "avatar", png: new Uint8Array([1, 2, 3]) }),
        { type: "error", reason: "invalid", code: "AVATAR_INVALID" },
      );
      assert.deepEqual(yield* send({ type: "profile", action: "reset" }), {
        type: "profile",
        profile,
      });
      assert.deepEqual(
        yield* send({
          type: "review",
          item: "skill:test",
          stars: 5,
          text: "体验",
          expectedRevision: 0,
          anonymous: false,
        }),
        { type: "error", reason: "invalid", code: "NICKNAME_REQUIRED" },
      );
      assert.deepEqual(calls, [
        "/api/vb/status",
        "/api/vb/community/profile",
        "/api/vb/community/profile/avatar",
        "/api/vb/community/profile/avatar",
        "/api/vb/community/review",
      ]);
    }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect(
  "updates the account snapshot before notifying, ignores stale reads and clears the profile on logout",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(stateDir + "/vibeboss-account.enc", "dGVzdC1zZXNzaW9u");
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const old = { ...profile, nickname: null };
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          const path = new URL(request.url).pathname;
          if (path.endsWith("/status")) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return HttpClientResponse.fromWeb(request, Response.json({ ...status, profile: old }));
          }
          return HttpClientResponse.fromWeb(request, Response.json({ type: "profile", profile }));
        }),
      );
      yield* Effect.gen(function* () {
        const lease = yield* makeLease({
          stateDir,
          packaged: true,
          set: () => Effect.void,
          run: () => Effect.never,
        });
        const changes = yield* Queue.sliding<void>(1);
        const notifications = yield* Queue.unbounded<void>();
        const account = yield* makeAccount(
          stateDir,
          "darwin",
          lease,
          changes,
          Effect.succeed(true),
          Effect.void,
          Queue.offer(notifications, undefined).pipe(Effect.asVoid),
        );
        yield* account.load("http://127.0.0.1:3773");
        yield* Deferred.await(started);
        const save = yield* account.community({
          type: "profile",
          action: "nickname",
          nickname: profile.nickname,
        });
        assert.equal(save.type, "profile");
        assert.deepEqual(account.view().profile, profile);
        assert.equal(yield* Queue.size(notifications), 1);
        yield* Deferred.succeed(release, undefined);
        yield* TestClock.adjust(0);
        assert.equal(account.view().state, "none");
        assert.deepEqual(account.view().profile, profile);
        yield* account.logout;
        assert.equal(account.view().state, "signed-out");
        assert.isUndefined(account.view().profile);
        assert.deepEqual(yield* account.community({ type: "profile", action: "reset" }), {
          type: "error",
          reason: "login",
        });
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeCrypto.layer,
          NodeServices.layer,
          DailyActivity.layerDisabled,
          DesktopConfig.layerTest({}),
          Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
            isEncryptionAvailable: Effect.succeed(true),
            selectedStorageBackend: Effect.succeedNone,
            encryptString: (text) => Effect.succeed(new TextEncoder().encode(text)),
            decryptString: (bytes) => Effect.succeed(new TextDecoder().decode(bytes)),
          }),
        ),
      ),
    ),
);
