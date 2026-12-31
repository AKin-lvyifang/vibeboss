import { createFileRoute } from "@tanstack/react-router";

// Placeholder: the conversation and the profile page go here. `page` opens the profile.
export const Route = createFileRoute("/_chat/super-agent")({
  validateSearch: (raw: Record<string, unknown>): { page?: "profile" | undefined } => ({
    page: raw.page === "profile" ? "profile" : undefined,
  }),
  component: () => null,
});
