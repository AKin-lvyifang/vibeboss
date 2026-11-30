import { ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeTerminalAuth } from "./TerminalAuth.ts";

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
