import {
  isSuperAgent,
  superAgentProjectId,
  superAgentThreadId,
} from "@t3tools/contracts/vibebossSuperAgent";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Config from "../../config.ts";
export { isSuperAgent, superAgentProjectId as projectId, superAgentThreadId as threadId };
export const root = Effect.gen(function* () {
  return (yield* Path.Path).join((yield* Config.ServerConfig).stateDir, "vibeboss", "super-agent");
});
export const IsSuperAgent = Context.Reference<
  (id: { threadId?: string; projectId?: string }) => Effect.Effect<boolean>
>("vibeboss/superAgent/IsSuperAgent", {
  defaultValue: () => (id) => Effect.succeed(isSuperAgent(id)),
});
