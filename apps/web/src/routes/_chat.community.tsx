import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { CommunityPage } from "../components/vibeboss/community/CommunityPage";

const isEnvironmentId = Schema.is(EnvironmentId);

export const Route = createFileRoute("/_chat/community")({
  validateSearch: (raw: Record<string, unknown>) => ({
    ...(isEnvironmentId(raw.environmentId) ? { environmentId: raw.environmentId } : {}),
    ...(raw.tab === "plugins" ? { tab: "plugins" as const } : {}),
    ...(typeof raw.plugin === "string" ? { plugin: raw.plugin } : {}),
  }),
  component: CommunityPage,
});
