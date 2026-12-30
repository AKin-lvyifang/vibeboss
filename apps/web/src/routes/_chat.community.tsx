import { createFileRoute } from "@tanstack/react-router";
import { CommunityPage } from "../components/vibeboss/community/CommunityPage";

export const Route = createFileRoute("/_chat/community")({
  validateSearch: (raw: Record<string, unknown>) => ({
    ...(typeof raw.environmentId === "string" ? { environmentId: raw.environmentId } : {}),
    ...(raw.tab === "plugins" ? { tab: "plugins" as const } : {}),
    ...(typeof raw.plugin === "string" ? { plugin: raw.plugin } : {}),
  }),
  component: CommunityPage,
});
