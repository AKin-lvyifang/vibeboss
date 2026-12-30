// Preserve the original storage key so an upgrade keeps unsaved rules and memory drafts.
import type { VibeBossConfig, VibeBossState } from "@t3tools/contracts/vibeboss";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";
import type { ConfigDrafts } from "./vibebossConfigEdits";

interface RulesPageState {
  /** Unsaved edits, one per field, laid over whatever the server has now. */
  readonly drafts: ConfigDrafts;
  /** The config version the page last read, so a queued save goes out against the latest. */
  readonly dataVersion: string | null;
  readonly dataConfig: VibeBossConfig | null;
  /** When the page's last read landed, as the query reports it. */
  readonly lastReadAt: number;
  /** Only the fields in the rejected save have already had their conflict reported. */
  readonly awaitingReload: { readonly after: number; readonly fields: readonly string[] } | null;
  /** The next edit's revision; never reused, across fields and visits to the page. */
  readonly nextRev: number;
  /** Fields a save is carrying now, with the revision it sent. */
  readonly inFlight: Readonly<Record<string, number>>;
  /** A save that went through, shown until a reload of `basis` brings the server's copy. */
  readonly landed: { readonly basis: string; readonly state: VibeBossState } | null;
  /** The open tab; null shows the lead rules. Set from outside to open a tab. */
  readonly tab: string | null;
  /** Fields last edited on the Memory page; the Rules page saves every draft but these. */
  readonly memoryPageKeys: ReadonlyArray<string>;
}

export const useRulesPageStore = create<RulesPageState>()(
  persist(
    (): RulesPageState => ({
      drafts: {},
      dataVersion: null,
      dataConfig: null,
      lastReadAt: 0,
      awaitingReload: null,
      nextRev: 1,
      inFlight: {},
      landed: null,
      tab: null,
      memoryPageKeys: [],
    }),
    {
      name: "vibeboss:rules-page:v4",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ drafts, nextRev, memoryPageKeys }) => ({ drafts, nextRev, memoryPageKeys }),
      // v0 predates the Memory page. v2 drops past findings, never the edits they produced.
      version: 2,
      migrate: (persisted, version) => {
        const {
          drafts = {},
          nextRev = 1,
          memoryPageKeys = [],
        } = (persisted ?? {}) as Partial<RulesPageState>;
        return {
          drafts,
          nextRev,
          memoryPageKeys: version < 1 ? migratedMemoryPageKeys(drafts) : memoryPageKeys,
        };
      },
    },
  ),
);

/** The drafts a store from before memoryPageKeys holds that belong to the Memory page. */
function migratedMemoryPageKeys(drafts: ConfigDrafts): ReadonlyArray<string> {
  return "sharedRules" in drafts ? ["sharedRules"] : [];
}

export const setRulesPage = (next: Partial<RulesPageState>) => useRulesPageStore.setState(next);
