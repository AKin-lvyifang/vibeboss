import { createFileRoute } from "@tanstack/react-router";

import { SuperAgentSettings } from "../components/vibeboss/superAgent/settings/SuperAgentSettings";

export const Route = createFileRoute("/_chat/settings/super-agent")({
  component: SuperAgentSettings,
});
