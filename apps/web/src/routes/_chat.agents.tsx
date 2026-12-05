import { createFileRoute } from "@tanstack/react-router";

import { RolesRulesPage } from "../components/vibeboss/RolesRulesPage";

// VibeBoss: `machine` shows that environment's roles and rules, such as a paired machine whose
// lead rules a memory card changed; without it the page shows this machine's.
export const Route = createFileRoute("/_chat/agents")({
  validateSearch: (raw: Record<string, unknown>): { machine?: string | undefined } => ({
    machine: typeof raw.machine === "string" && raw.machine !== "" ? raw.machine : undefined,
  }),
  component: RolesRulesPage,
});
