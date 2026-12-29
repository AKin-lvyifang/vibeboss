// VibeBoss: the Rules page's check and unsaved edits live outside the page, so leaving the page,
// reloading, or restarting keeps the findings and the accepted edits. A check still running is not
// kept across a reload; its answer would have nowhere to go.
import type {
  VibeBossConfig,
  VibeBossRuleReview,
  VibeBossState,
} from "@t3tools/contracts/vibeboss";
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
  /** The last read when a save conflicted; queued saves wait until a newer read lands. */
  readonly awaitingReload: number | null;
  /** The next edit's revision; never reused, across fields and visits to the page. */
  readonly nextRev: number;
  /** Fields a save is carrying now, with the revision it sent. */
  readonly inFlight: Readonly<Record<string, number>>;
  /** A save that went through, shown until a reload of `basis` brings the server's copy. */
  readonly landed: { readonly basis: string; readonly state: VibeBossState } | null;
  readonly review: VibeBossRuleReview | null;
  /** Ids of findings already applied or kept as is. */
  readonly handled: ReadonlyArray<string>;
  readonly applied: number;
  readonly checking: boolean;
  /** When the small model was asked; null once it answers. */
  readonly modelStartedAt: number | null;
  /** How long the small model took last time, to size the progress bar. */
  readonly lastModelMs: number | null;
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
      review: null,
      handled: [],
      applied: 0,
      checking: false,
      modelStartedAt: null,
      lastModelMs: null,
      tab: null,
      memoryPageKeys: [],
    }),
    {
      name: "vibeboss:rules-page:v4",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ drafts, nextRev, review, handled, applied, lastModelMs, memoryPageKeys }) => ({
        drafts,
        memoryPageKeys,
        nextRev,
        review,
        handled,
        applied,
        lastModelMs,
      }),
      // v1 adds memoryPageKeys. Personal memory is edited only on the Memory page now, so a draft
      // of it saved before then belongs there: the Rules page must not send it.
      version: 1,
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Partial<RulesPageState>;
        if (version >= 1) return state as RulesPageState;
        return {
          ...state,
          memoryPageKeys: migratedMemoryPageKeys(state.drafts ?? {}),
        } as RulesPageState;
      },
    },
  ),
);

/** The drafts a store from before memoryPageKeys holds that belong to the Memory page. */
function migratedMemoryPageKeys(drafts: ConfigDrafts): ReadonlyArray<string> {
  return "sharedRules" in drafts ? ["sharedRules"] : [];
}

export const setRulesPage = (next: Partial<RulesPageState>) => useRulesPageStore.setState(next);
