import { createFileRoute } from "@tanstack/react-router";

import { TodayPage } from "../components/vibeboss/TodayPage";

export interface TodaySearch {
  /** Opens the to-do tab, e.g. from a reminder; `todo` selects one and `at` reopens it each time. */
  readonly tab?: "todos";
  readonly todo?: string;
  readonly at?: number;
}

export const Route = createFileRoute("/_chat/today")({
  validateSearch: (raw: Record<string, unknown>): TodaySearch => ({
    ...(raw.tab === "todos" ? { tab: "todos" as const } : {}),
    ...(typeof raw.todo === "string" && raw.todo !== "" ? { todo: raw.todo } : {}),
    ...(typeof raw.at === "number" ? { at: raw.at } : {}),
  }),
  component: TodayRoute,
});

function TodayRoute() {
  const search = Route.useSearch();
  // A reminder clicked while Today is open starts the page over on that to-do.
  return (
    <TodayPage
      key={search.at ?? 0}
      initialTab={search.tab === "todos" ? "todos" : "meetings"}
      focusTodoId={search.todo ?? null}
    />
  );
}
