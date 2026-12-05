import { createFileRoute } from "@tanstack/react-router";

import {
  MEMORY_TABS,
  MemorySettingsPanel,
  type MemoryTab,
} from "../components/settings/MemorySettingsPanel";

// VibeBoss: `tab` opens a tab; `entry` also opens that taste memory entry's details, and `fresh`
// marks it as just saved from a memory card.
export const Route = createFileRoute("/_chat/settings/memory")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): { tab?: MemoryTab | undefined; entry?: string | undefined; fresh?: boolean | undefined } => ({
    tab: MEMORY_TABS.find((tab) => tab === raw.tab),
    entry: typeof raw.entry === "string" && raw.entry !== "" ? raw.entry : undefined,
    fresh: raw.fresh === true || raw.fresh === "true" ? true : undefined,
  }),
  component: MemorySettingsRoute,
});

function MemorySettingsRoute() {
  const { tab, entry, fresh } = Route.useSearch();
  return (
    <MemorySettingsPanel
      key={`${tab ?? ""}:${entry ?? ""}`}
      tab={tab}
      entry={entry}
      fresh={fresh === true}
    />
  );
}
