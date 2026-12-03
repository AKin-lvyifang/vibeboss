import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as PersonalMemory from "../../../vibeboss/PersonalMemory.ts";
import { ruleLead } from "../ruleLead.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PersonalMemoryToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const layer = McpToolAccess.toLayer(PersonalMemoryToolkit, {
  personal_memory_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const shell = yield* ruleLead;
      const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
      return yield* PersonalMemory.update(
        input,
        { author: "agent", source: shell.title, threadId: shell.id },
        providers,
      ).pipe(Effect.mapError((error) => refuse(error.detail)));
    }),
  ),
  personal_memory_confirm: McpToolAccess.actsAsCaller(() =>
    ruleLead.pipe(Effect.andThen(refuse("等待用户在草稿卡片上确认。"))),
  ),
});
