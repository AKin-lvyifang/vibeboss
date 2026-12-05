import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Proposals from "../../../vibeboss/VibeBossProposalTools.ts";
import * as Schema from "effect/Schema";
import { VibeBossError } from "@t3tools/contracts";
import { ruleLead } from "../ruleLead.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PersonalMemoryToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const isError = Schema.is(VibeBossError);
export const layer = McpToolAccess.toLayer(PersonalMemoryToolkit, {
  personal_memory_update: McpToolAccess.actsAsCaller((input) =>
    Proposals.personal(input).pipe(
      Effect.mapError((e) => refuse(isError(e) ? e.detail : "个人记忆操作失败。")),
    ),
  ),
  personal_memory_confirm: McpToolAccess.actsAsCaller(() =>
    ruleLead.pipe(Effect.andThen(refuse("等待用户在草稿卡片上确认。"))),
  ),
});
