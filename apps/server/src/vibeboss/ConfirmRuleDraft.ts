import { VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export const confirmRuleDraft = () =>
  Effect.fail(new VibeBossError({ detail: "这张旧草稿已失效，请让智能体重新提议。" }));
