import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommunityCommand } from "@t3tools/contracts/vibebossCommunity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { makeClient } from "./VibeBossAccountClient.ts";

const decode = Schema.decodeUnknownEffect(CommunityCommand);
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
