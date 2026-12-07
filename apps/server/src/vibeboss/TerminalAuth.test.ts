import { ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { makeCodexCliAuth } from "../provider/CodexCliAuth.ts";
import { makeTerminalAuth, makeTerminalSignIn } from "./TerminalAuth.ts";

const instanceId = ProviderInstanceId.make("codex");
// The API key method never spawns a terminal.
const pty = {
  spawn: () => Effect.die("unexpected terminal"),
} as unknown as PtyAdapter.PtyAdapter["Service"];

const signInWithKey = Effect.fn(function* (
  login: (apiKey: string) => Effect.Effect<void, ProviderSetupError>,
  apiKey: string,
) {
  const auth = yield* makeTerminalAuth({
    instanceId,
    agent: "Codex",
    loginArgs: ["login"],
    logoutArgs: ["logout"],
    binaryPath: "agent",
    env: {},
    cwd: "/",
    onCredentialsChanged: Effect.void,
    apiKey: { terminalMethodName: "ChatGPT", fieldLabel: "OpenAI API key", login },
  }).pipe(Effect.provideService(PtyAdapter.PtyAdapter, pty));
  assert.isDefined(auth);
  const started = yield* auth!.start("owner", undefined, "api-key");
  assert.deepStrictEqual(
    started.methods?.map((method) => method.id),
    ["terminal", "api-key"],
  );
  assert.strictEqual(started.interaction?.type, "credentials");
  return yield* auth!.respond!("owner", {
    instanceId,
    flowId: started.flowId!,
    interactionId: started.interaction!.id,
    response: { type: "credentials", values: { apiKey } },
  });
});

it.effect("saves a pasted API key", () =>
  Effect.gen(function* () {
    const saved: string[] = [];
    const state = yield* signInWithKey(
      (apiKey) => Effect.sync(() => void saved.push(apiKey)),
      "  sk-test  ",
    );
    assert.deepStrictEqual(saved, ["sk-test"]);
    assert.strictEqual(state.phase, "succeeded");
  }),
);

it.effect("reports an API key the CLI could not save", () =>
  Effect.gen(function* () {
    const state = yield* signInWithKey(
      () => Effect.fail(new ProviderSetupError({ instanceId, operation: "respond", detail: "no" })),
      "sk-bad",
    );
    assert.strictEqual(state.phase, "failed");
  }),
);

it.live(
  "routes an older client's API key method through the instance CLI and finishes the shared sign-in",
  () =>
    Effect.gen(function* () {
      const saved: string[] = [];
      let changed = 0;
      const controller = yield* makeCodexCliAuth({
        instanceId,
        credentialKey: "codex:terminal-test",
        launch: { binaryPath: "unused", homePath: "/", environment: {} },
        saveApiKey: (key) => Effect.sync(() => void saved.push(key)),
        onChanged: Effect.sync(() => {
          changed += 1;
        }),
      });
      const phase = (value: "waiting" | "succeeded") =>
        controller.subscribe("owner").pipe(
          Stream.filter((state) => state.phase === value),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
      const started = yield* controller.start("owner", undefined, "api-key");
      const waiting = yield* phase("waiting");
      assert.strictEqual(waiting.interaction?.type, "credentials");
      yield* controller.respond!("owner", {
        instanceId,
        flowId: started.flowId!,
        interactionId: waiting.interaction!.id,
        response: { type: "credentials", values: { apiKey: "  mock-instance-key  " } },
      });
      yield* phase("succeeded");
      assert.deepEqual(saved, ["mock-instance-key"]);
      assert.strictEqual(changed, 1);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live("keeps settings terminal input, output and cancellation in the active sign-in", () =>
  Effect.gen(function* () {
    const written: string[] = [];
    let output: ((data: string) => void) | undefined;
    let killed = 0;
    const terminalSignIn = yield* makeTerminalSignIn({
      instanceId,
      agent: "Codex",
      binaryPath: "mock-cli",
      env: { CODEX_HOME: "/test/account" },
      cwd: "/",
      loginArgs: ["login"],
    }).pipe(
      Effect.provideService(PtyAdapter.PtyAdapter, {
        spawn: (input) =>
          Effect.sync(() => {
            assert.strictEqual(input.env.CODEX_HOME, "/test/account");
            return {
              pid: 1,
              write(data) {
                written.push(data.toString());
              },
              resize() {},
              kill() {
                killed++;
              },
              onData(callback) {
                output = callback;
                return () => {};
              },
              onExit() {
                return () => {};
              },
            };
          }),
      }),
    );
    const auth = yield* makeCodexCliAuth({
      instanceId,
      credentialKey: "codex:pty-test",
      terminalSignIn,
      launch: { binaryPath: "unused", environment: {} },
      onChanged: Effect.void,
    });
    const started = yield* auth.start("owner", undefined, "terminal");
    const prompt = (content: string) =>
      auth.subscribe("owner").pipe(
        Stream.filter(
          (s) => s.interaction?.type === "terminal" && s.interaction.output === content,
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
    yield* prompt("");
    output!("test prompt");
    const waiting = yield* prompt("test prompt");
    yield* auth.respond!("owner", {
      instanceId,
      flowId: started.flowId!,
      interactionId: waiting.interaction!.id,
      response: { type: "terminal", data: "answer" },
    });
    assert.deepEqual(written, ["answer"]);
    yield* auth.cancel("owner", started.flowId!);
    assert.equal(killed, 1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
