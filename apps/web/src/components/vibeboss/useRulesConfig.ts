import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VibeBossConfig, VibeBossState } from "@t3tools/contracts/vibeboss";
import { useGT } from "gt-react";
import { useEffect } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import {
  draftKeysOf,
  draftsToSend,
  isConfigConflict,
  pruneUnchanged,
  rebaseStale,
  recordEdits,
  settleSaved,
  toPatch,
  withDrafts,
  type ConfigDrafts,
  type ConfigEdits,
} from "../../vibebossConfigEdits";
import { useRulesPageStore } from "../../vibebossRuleReviewStore";
import { toastManager } from "../ui/toast";
import { useVibeBossStateFor } from "./VibeBossShared";

/** Which page an edit was made on: each page saves only its own edits. */
export type RulesConfigPage = "rules" | "memory";

/** What saving the drafts needs; the Rules page's store holds the same for the primary environment. */
interface DraftState {
  readonly drafts: ConfigDrafts;
  readonly dataVersion: string | null;
  readonly dataConfig: VibeBossConfig | null;
  readonly lastReadAt: number;
  readonly awaitingReload: number | null;
  readonly nextRev: number;
  readonly inFlight: Readonly<Record<string, number>>;
  readonly landed: { readonly basis: string; readonly state: VibeBossState } | null;
  readonly memoryPageKeys: ReadonlyArray<string>;
}
type DraftStore = UseBoundStore<StoreApi<DraftState>>;

const otherStores = new Map<EnvironmentId, DraftStore>();
const chains = new Map<string, Promise<boolean>>();

/** The primary environment's drafts are the Rules page's, kept across reloads; others live here. */
function draftStoreFor(environmentId: EnvironmentId | null, primary: EnvironmentId | null) {
  if (environmentId === null || environmentId === primary) {
    return useRulesPageStore as unknown as DraftStore;
  }
  let store = otherStores.get(environmentId);
  if (!store) {
    store = create<DraftState>()(() => ({
      drafts: {},
      dataVersion: null,
      dataConfig: null,
      lastReadAt: 0,
      awaitingReload: null,
      nextRev: 1,
      inFlight: {},
      landed: null,
      memoryPageKeys: [],
    }));
    otherStores.set(environmentId, store);
  }
  return store;
}

/**
 * One environment's roles and rules config with the unsaved edits laid over it. The Rules page and
 * the Memory settings page share the drafts and one save queue per environment, so a save from one
 * page never goes out against a version the other has already replaced.
 */
export function useRulesConfig(environmentId: EnvironmentId | null, page: RulesConfigPage) {
  const gt = useGT();
  const primary = usePrimaryEnvironmentId();
  const state = useVibeBossStateFor(environmentId);
  const { data, dataUpdatedAt, refresh } = state;
  const saveConfig = useAtomCommand(vibeBossEnvironment.saveConfig, { reportFailure: false });
  const store = draftStoreFor(environmentId, primary);
  const drafts = store((current) => current.drafts);
  const landed = store((current) => current.landed);
  const memoryPageKeys = store((current) => current.memoryPageKeys);
  const dataVersion = data?.configVersion ?? null;
  const dataConfig = data?.config ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each read of the server decides which drafts still matter and lets saves waiting on it go out against it
  useEffect(() => {
    const current = store.getState();
    const reloaded = current.awaitingReload !== null && dataUpdatedAt > current.awaitingReload;
    // The conflict that asked for this read was already reported, so the next save goes through.
    const kept =
      reloaded && dataConfig !== null
        ? (rebaseStale(current.drafts, current.drafts, dataConfig) ?? current.drafts)
        : current.drafts;
    store.setState({
      dataVersion,
      dataConfig,
      lastReadAt: dataUpdatedAt,
      awaitingReload: reloaded ? null : current.awaitingReload,
      drafts: pruneUnchanged(kept, current.inFlight),
    });
  }, [store, dataVersion, dataConfig, dataUpdatedAt]);
  const server =
    landed !== null && data !== null && data.configVersion === landed.basis ? landed.state : data;
  const config = server === null ? null : withDrafts(server.config, drafts);

  const ownKeys = (current: DraftState) => {
    const fromMemory = new Set(current.memoryPageKeys);
    return Object.keys(current.drafts).filter((key) =>
      page === "memory" ? fromMemory.has(key) : !fromMemory.has(key),
    );
  };

  const edit = (edits: ConfigEdits) => {
    if (server === null) return;
    const current = store.getState();
    const keys = draftKeysOf(edits);
    const others = current.memoryPageKeys.filter((key) => !keys.includes(key));
    store.setState({
      ...recordEdits(current.drafts, server.config, edits, current.nextRev),
      memoryPageKeys: page === "memory" ? [...others, ...keys] : others,
    });
  };

  /** After a conflict, saves wait for the page to read the newer version before going out. */
  const afterReload = () =>
    new Promise<void>((resolve) => {
      if (store.getState().awaitingReload === null) return resolve();
      const stop = store.subscribe((current) => {
        if (current.awaitingReload !== null) return;
        stop();
        resolve();
      });
    });

  const warnUpdatedElsewhere = () =>
    toastManager.add({
      type: "warning",
      title: gt`This was updated elsewhere. The latest is loaded; your edits are kept, save again.`,
    });

  /**
   * Sends the latest drafts of these fields, or of this page's edits. On success only the drafts
   * not edited since it went out are cleared; on failure every draft stays to save again.
   */
  const sendDrafts = async (keys: ReadonlyArray<string> | "page") => {
    await afterReload();
    const current = store.getState();
    const sent = draftsToSend(current.drafts, keys === "page" ? ownKeys(current) : keys);
    if (Object.keys(sent).length === 0) return true;
    const basis = current.dataVersion;
    const answered =
      current.landed !== null && current.landed.basis === basis ? current.landed.state : null;
    const expected = answered?.configVersion ?? basis;
    const serverConfig = answered?.config ?? current.dataConfig;
    const target = state.environmentId;
    if (target === null || expected === null) return false;
    const rebased = serverConfig === null ? null : rebaseStale(current.drafts, sent, serverConfig);
    if (rebased !== null) {
      store.setState({ drafts: rebased });
      warnUpdatedElsewhere();
      return false;
    }
    const revs = Object.fromEntries(Object.entries(sent).map(([key, draft]) => [key, draft.rev]));
    store.setState({ inFlight: { ...current.inFlight, ...revs } });
    const result = await saveConfig({
      environmentId: target,
      input: { expectedVersion: expected, patch: toPatch(sent) },
    });
    store.setState({
      inFlight: Object.fromEntries(
        Object.entries(store.getState().inFlight).filter(([key, rev]) => revs[key] !== rev),
      ),
    });
    if (result._tag === "Success") {
      const settled = settleSaved(store.getState().drafts, sent, result.value.config);
      // The answer replaces the version this save went out against. A read of that very version
      // may have landed while it was out; the answer still stands over it, so the next save in the
      // queue goes out against the answer and not that read.
      const latest = store.getState().dataVersion;
      const landedOver = latest === expected ? latest : basis;
      store.setState({
        drafts: settled,
        memoryPageKeys: store.getState().memoryPageKeys.filter((key) => key in settled),
        landed: landedOver === null ? null : { basis: landedOver, state: result.value },
      });
      refresh();
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const failure = squashAtomCommandFailure(result);
    // Waits for the read started below to land, whatever version it brings back.
    if (isConfigConflict(failure)) {
      store.setState({ awaitingReload: store.getState().lastReadAt });
    }
    if (isConfigConflict(failure)) {
      warnUpdatedElsewhere();
    } else {
      toastManager.add({
        type: "error",
        title: gt`Not saved`,
        description: failure instanceof Error ? failure.message : undefined,
      });
    }
    refresh();
    return false;
  };

  /** Saves go out one at a time per environment, whichever page sends them. */
  const saveDrafts = (keys: ReadonlyArray<string> | "page") => {
    const chainKey = environmentId ?? "";
    const run = (chains.get(chainKey) ?? Promise.resolve(true)).then(() => sendDrafts(keys));
    chains.set(
      chainKey,
      run.catch(() => false),
    );
    return run;
  };

  /** Drops this page's drafts of these fields; the saved values show again. */
  const discard = (keys: ReadonlyArray<string>) => {
    const current = store.getState();
    store.setState({
      drafts: Object.fromEntries(
        Object.entries(current.drafts).filter(([key]) => !keys.includes(key)),
      ),
      memoryPageKeys: current.memoryPageKeys.filter((key) => !keys.includes(key)),
    });
  };

  /** Saved at once and on their own, so other unsaved edits stay a draft. */
  const saveSettings = async (next: Partial<VibeBossConfig>) => {
    const edits: ConfigEdits = next;
    edit(edits);
    return saveDrafts(draftKeysOf(edits));
  };

  /**
   * Reads the server again after it restored an earlier version. The version is a hash of the
   * content, so a restore can bring back the very version a save here answered over; the answer
   * kept for that version would then hide the restored text.
   */
  const reloadAfterRestore = () => {
    store.setState({ landed: null });
    refresh();
  };

  const pageDrafts = draftsToSend(drafts, ownKeys({ ...store.getState(), drafts, memoryPageKeys }));

  return {
    ...state,
    server,
    config,
    /** This page's unsaved edits, by field. */
    drafts: pageDrafts,
    dirty: Object.keys(pageDrafts).length > 0,
    edit,
    discard,
    saveDrafts,
    saveSettings,
    reloadAfterRestore,
  };
}
