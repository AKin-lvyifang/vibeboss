import { createFileRoute } from "@tanstack/react-router";

import {
  MEMORY_TABS,
  MemorySettingsPanel,
  type MemoryTab,
} from "../components/settings/MemorySettingsPanel";

// VibeBoss: `tab` opens a tab; `entry` also opens that taste memory entry's details.
export const Route = createFileRoute("/_chat/settings/memory")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): { tab?: MemoryTab | undefined; entry?: string | undefined } => ({
    tab: MEMORY_TABS.find((tab) => tab === raw.tab),
    entry: typeof raw.entry === "string" && raw.entry !== "" ? raw.entry : undefined,
  }),
  component: MemorySettingsRoute,
});

function MemorySettingsRoute() {
  const { tab, entry } = Route.useSearch();
  return <MemorySettingsPanel key={`${tab ?? ""}:${entry ?? ""}`} tab={tab} entry={entry} />;
}
