import { createFileRoute } from "@tanstack/react-router";

import { SuperAgentRoute } from "../components/vibeboss/superAgent/chat/SuperAgentRoute";

export const Route = createFileRoute("/_chat/super-agent")({
  validateSearch: (raw: Record<string, unknown>): { page?: "profile" | undefined } => ({
    page: raw.page === "profile" ? "profile" : undefined,
  }),
  component: SuperAgentPage,
});

function SuperAgentPage() {
  return <SuperAgentRoute page={Route.useSearch().page ?? "conversation"} />;
}
