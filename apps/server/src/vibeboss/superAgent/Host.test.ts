import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SUPER_AGENT_METHODS as M } from "@t3tools/contracts/vibebossSuperAgent";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "../taskCards/TaskCardStore.ts";
import * as Agent from "./SuperAgent.ts";
import * as Identity from "./Identity.ts";
it.effect(
  "only opens once on the host and disallows unsupported drivers without disturbing ordinary sessions",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const store = yield* Store.make;
      const agent = yield* Agent.make(store);
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "mini" };
      let count = 0;
      const host = { label: Effect.succeed("Home"), environmentId: EnvironmentId.make("here") };
      const drivers = [
        Agent.driver(instanceId, "codex", "Codex", true, {}),
        Agent.driver(ProviderInstanceId.make("gro"), "grok", "Grok", true, {}),
        Agent.driver(ProviderInstanceId.make("oc"), "opencode", "OC", true, {
          serverUrl: "https://example.test",
        }),
      ];
      const open = agent.open({
        ...host,
        choices: Effect.succeed({ drivers, modelSelection }),
        follow: () => Effect.void,
        ensure: () =>
          Effect.sync(() => {
            count++;
          }),
      });
      const [a, b] = yield* Effect.all([open, open], { concurrency: 2 });
      expect(a.threadId).toBe(b.threadId);
      expect(a.projectId).toBe(Identity.projectId);
      expect(yield* (yield* Identity.IsSuperAgent)({ threadId: a.threadId! })).toBe(true);
      expect(yield* (yield* Identity.IsSuperAgent)({ projectId: a.projectId! })).toBe(true);
      expect(
        yield* (yield* Identity.IsSuperAgent)({ threadId: "ordinary", projectId: "Super Agent" }),
      ).toBe(false);
      expect(a.drivers.map((d) => d.available)).toEqual([true, false, false]);
      expect(a.drivers[1]?.note).toBeTruthy();
      expect(count).toBe(1);
      expect(
        (yield* agent.handlers[M.vibebossSuperAgentConfigure]({ robot: "antenna" })).robot,
      ).toBe("antenna");
      yield* agent.update((current) => ({
        ...current,
        host: { ...a.host!, environmentId: EnvironmentId.make("other") },
      }));
      expect((yield* Effect.flip(open)).code).toBe("not_host");
      expect(count).toBe(1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
