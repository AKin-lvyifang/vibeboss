import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RulesWriteResult, VibeBossConfig, VibeBossState } from "@t3tools/contracts/vibeboss";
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
  readonly awaitingReload: ReturnType<typeof useRulesPageStore.getState>["awaitingReload"];
  readonly nextRev: number;
  readonly inFlight: Readonly<Record<string, number>>;
  readonly landed: { readonly basis: string; readonly state: VibeBossState } | null;
  readonly memoryPageKeys: ReadonlyArray<string>;
}
type DraftStore = UseBoundStore<StoreApi<DraftState>>;

const otherStores = new Map<EnvironmentId, DraftStore>();
const chains = new Map<string, Promise<unknown>>();

export type RulesWriteOutcome<A extends RulesWriteResult> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: unknown };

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
  const syncRules = useAtomCommand(vibeBossEnvironment.syncRules, { reportFailure: false });
  const store = draftStoreFor(environmentId, primary);
  const drafts = store((current) => current.drafts);
  const landed = store((current) => current.landed);
  const memoryPageKeys = store((current) => current.memoryPageKeys);
  const dataVersion = data?.configVersion ?? null;
  const dataConfig = data?.config ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each read of the server decides which drafts still matter and lets saves waiting on it go out against it
  useEffect(() => {
    const current = store.getState();
    const pending = current.awaitingReload;
    const reloaded = pending !== null && dataUpdatedAt > pending.after;
    // A conflict on another page must not authorize overwriting this page's drafts.
    const kept =
      reloaded && dataConfig !== null
        ? (rebaseStale(current.drafts, draftsToSend(current.drafts, pending.fields), dataConfig) ??
          current.drafts)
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

  /** The version the next write goes out against, and the read it stands on. */
  const versions = () => {
    const { landed: over, dataVersion: basis, dataConfig } = store.getState();
    const answered = over !== null && over.basis === basis ? over.state : null;
    return {
      basis,
      expected: answered?.configVersion ?? basis,
      serverConfig: answered?.config ?? dataConfig,
    };
  };

  /** Shows a write's answer until a read brings it back. False when some files were not written. */
  const land = (
    written: RulesWriteResult,
    { basis, expected }: ReturnType<typeof versions>,
    settled: Partial<DraftState> = {},
  ): boolean => {
    // The answer replaces the version this write went out against. A read of that very version
    // may have landed while it was out; the answer still stands over it, so the next write in the
    // queue goes out against the answer and not that read.
    const current = store.getState();
    const landedOver = current.dataVersion === expected ? expected : basis;
    // With the config unchanged, an answer kept over its own version would hide later reads.
    const keep = landedOver !== null && landedOver !== written.state.configVersion;
    store.setState({
      ...settled,
      landed: keep ? { basis: landedOver, state: written.state } : null,
    });
    refresh();
    if (written.pendingFiles.length === 0) return true;
    const names = written.pendingFiles.map(
      (path) => written.state.files.find((file) => file.path === path)?.label ?? path,
    );
    toastManager.add({
      type: "warning",
      title: gt`Saved, but these rule files were not written: ${{ files: [...new Set(names)].join("、") }}`,
      actionProps: { children: gt`Retry`, onClick: () => void retryFiles() },
    });
    return false;
  };

  const enqueue = <A>(job: () => Promise<A>): Promise<A> => {
    const chainKey = environmentId ?? "";
    const run = (chains.get(chainKey) ?? Promise.resolve()).then(job);
    chains.set(
      chainKey,
      run.catch(() => undefined),
    );
    return run;
  };

  /** Any other command that writes the rules, in the same queue as the saves. */
  const write = <A extends RulesWriteResult>(
    command: (
      environmentId: EnvironmentId,
      expectedVersion: string,
    ) => Promise<AtomCommandResult<A, unknown>>,
  ) =>
    enqueue(async (): Promise<RulesWriteOutcome<A>> => {
      await afterReload();
      const at = versions();
      const target = state.environmentId;
      if (target === null || at.expected === null) return { ok: false, error: null };
      const result = await command(target, at.expected);
      if (result._tag === "Success") {
        land(result.value, at);
        return { ok: true, value: result.value };
      }
      const error = squashAtomCommandFailure(result);
      if (isConfigConflict(error))
        store.setState({ awaitingReload: { after: store.getState().lastReadAt, fields: [] } });
      refresh();
      return { ok: false, error };
    });

  const retryFiles = async () => {
    const result = await write((target) => syncRules({ environmentId: target, input: {} }));
    if (!result.ok) {
      toastManager.add({
        type: "error",
        title: gt`Some rule files not synced`,
        description: result.error instanceof Error ? result.error.message : undefined,
      });
    }
  };

  /** The saved version once no reload is owed, for a command that only reads the rules. */
  const savedVersion = async () => {
    await afterReload();
    return versions().expected;
  };

  /**
   * Sends the latest drafts of these fields, or of this page's edits. On success only the drafts
   * not edited since it went out are cleared; on failure every draft stays to save again.
   */
  const sendDrafts = async (keys: ReadonlyArray<string> | "page") => {
    await afterReload();
    const current = store.getState();
    const sent = draftsToSend(current.drafts, keys === "page" ? ownKeys(current) : keys);
    if (Object.keys(sent).length === 0) return true;
    const at = versions();
    const { expected, serverConfig } = at;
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
      const settled = settleSaved(store.getState().drafts, sent, result.value.state.config);
      return land(result.value, at, {
        drafts: settled,
        memoryPageKeys: store.getState().memoryPageKeys.filter((key) => key in settled),
      });
    }
    if (isAtomCommandInterrupted(result)) return false;
    const failure = squashAtomCommandFailure(result);
    // Waits for the read started below to land, whatever version it brings back.
    if (isConfigConflict(failure)) {
      store.setState({
        awaitingReload: { after: store.getState().lastReadAt, fields: Object.keys(sent) },
      });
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
  const saveDrafts = (keys: ReadonlyArray<string> | "page") => enqueue(() => sendDrafts(keys));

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
    write,
    retryFiles,
    savedVersion,
    reloadAfterRestore,
  };
}
