import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { demoSelection } from "@t3tools/client-runtime/vibeboss-demo-panel";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

interface DemoPanelState {
  readonly selected?: number;
  /** The user picked a blank slot on purpose, so the panel offers versions to put in it. */
  readonly blank?: boolean;
  /** What the user adds when adopting; it stays while they compare drafts. */
  readonly note?: string;
}

const NEW_PANEL: DemoPanelState = {};

/** Kept outside React: the panel unmounts whenever another tab of the right panel shows. */
const useDemoPanelStore = create<{ readonly panels: Readonly<Record<string, DemoPanelState>> }>(
  () => ({ panels: {} }),
);

const update = (key: string, change: DemoPanelState) =>
  useDemoPanelStore.setState(({ panels }) => ({
    panels: { ...panels, [key]: { ...panels[key], ...change } },
  }));

/** The slot one panel looks at. `filled` marks slots with a draft, finished or not. */
export function useDemoPanelState(key: string, filled: ReadonlyArray<boolean>) {
  const state = useDemoPanelStore((store) => store.panels[key] ?? NEW_PANEL);
  const chosen = demoSelection.current(state.selected, filled);
  // A new round empties the slots. Follow the next draft instead of waiting at the old place.
  const lost = filled[chosen] !== true && state.blank !== true;
  return {
    selected: lost ? demoSelection.current(undefined, filled) : chosen,
    select: (selected: number, blank = false) => update(key, { selected, blank }),
    note: state.note ?? "",
    setNote: (note: string) => update(key, { note }),
  };
}

export interface WantedDemos {
  /** The thread the drafts were handed in to. */
  readonly ref: ScopedThreadRef;
  /** Null means those its own panel shows. */
  readonly versionIds: ReadonlyArray<string> | null;
}

/** Drafts a panel was asked to show, by the thread it is beside, until it has placed them. */
const useWantedDemosStore = create<Readonly<Record<string, WantedDemos | null>>>(() => ({}));

export const showDemosBeside = (panel: ScopedThreadRef, wanted: WantedDemos | null) =>
  useWantedDemosStore.setState({ [scopedThreadKey(panel)]: wanted });

export const useWantedDemos = (panel: ScopedThreadRef) =>
  useWantedDemosStore((store) => store[scopedThreadKey(panel)] ?? null);
