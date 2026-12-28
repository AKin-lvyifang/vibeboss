import { useAtomValue } from "@effect/atom-react";
import { createHasWrappedYearAtom } from "@t3tools/client-runtime/state/wrapped-notice";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { VIBEBOSS_WRAPPED } from "~/vibeboss";

import { environmentCatalog } from "../connection/catalog";
import { useLocalStorage, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { environmentThreadShells, olderSettledThreads } from "./threads";

const OPENED_KEY = "t3code:wrapped-2026-opened";

const hasWrappedYearAtom = VIBEBOSS_WRAPPED
  ? createHasWrappedYearAtom({
      threadShellsAtom: environmentThreadShells.threadShellsAtom,
      catalogValueAtom: environmentCatalog.catalogValueAtom,
      olderSettledAtom: olderSettledThreads.olderSettledAtom,
    })
  : Atom.make(false);

export function markWrappedOpened() {
  writeLocalStorageValue(OPENED_KEY, true, false, Schema.Boolean);
}

export function useWrappedUnopened() {
  const [opened] = useLocalStorage(OPENED_KEY, false, Schema.Boolean);
  const hasYear = useAtomValue(hasWrappedYearAtom);
  return hasYear && !opened;
}
