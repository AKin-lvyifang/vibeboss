import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { MarketBuiltinId } from "@t3tools/contracts/vibebossMarket";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import { readGuide } from "../../../vibeboss/SkillMarketGuides.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

const guide = <Name extends string>(name: Name, description: string) =>
  Toolkit.make(
    Tool.make(name, {
      parameters: Tool.EmptyParams,
      success: Schema.Struct({ text: Schema.String }),
      failure: OrchestratorMcpFailure,
      failureMode: "return",
      dependencies: [McpInvocationContext.McpInvocationContext],
      description,
    })
      .annotate(Tool.Readonly, true)
      .annotate(Tool.Destructive, false)
      .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  );
const read = (id: MarketBuiltinId) =>
  McpToolAccess.readsAsCaller(() => {
    const text = readGuide(id);
    return text
      ? Effect.succeed({ text })
      : Effect.fail(
          new OrchestratorMcpFailure({ code: "invalid_request", message: "Guide unavailable." }),
        );
  });
export const skill = guide(
  "vibeboss_create_skill",
  "Read the built-in guide for creating or editing a skill.",
);
export const skillLayer = McpToolAccess.toLayer(skill, {
  vibeboss_create_skill: read("vibeboss-create-skill"),
});
export const plugin = guide(
  "vibeboss_create_plugin",
  "Read the built-in guide for creating a VibeBoss plugin.",
);
export const pluginLayer = McpToolAccess.toLayer(plugin, {
  vibeboss_create_plugin: read("vibeboss-create-plugin"),
});
