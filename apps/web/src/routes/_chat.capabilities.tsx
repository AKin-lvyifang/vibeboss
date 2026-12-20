import { createFileRoute, redirect } from "@tanstack/react-router";

// VibeBoss: skills, MCP & plugins moved into Settings.
export const Route = createFileRoute("/_chat/capabilities")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/capabilities", replace: true });
  },
});
