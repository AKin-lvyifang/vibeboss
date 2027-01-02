import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { demoPositionsOf } from "@t3tools/client-runtime/vibeboss-demo-panel";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { VibeBossDemoSnapshot, VibeBossDemoVersion } from "@t3tools/contracts/vibebossDemo";
import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { create } from "zustand";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { hasUnseenDemoVersion } from "~/vibebossDemos";
import { useLiveChatTaskCards } from "./superAgent/chat/chatTaskCards";
import { useExternalDemos } from "./useExternalDemos";
import { useDemoSnapshot } from "./VibeBossDemoStatuses";

const INACTIVE_VERSIONS = Atom.make(
  AsyncResult.initial<{
    readonly libraryRevision: number;
    readonly versions: ReadonlyArray<VibeBossDemoVersion>;
  }>(),
);

/** Open libraries, each with the revision the user had seen when opening it. */
const useDemoLibraryStore = create<{
  readonly open: Readonly<Record<string, number>>;
  readonly setOpen: (key: string, seenRevision: number | null) => void;
}>((set) => ({
  open: {},
  setOpen: (key, seenRevision) =>
    set((state) => {
      const { [key]: _closed, ...rest } = state.open;
      return { open: seenRevision === null ? rest : { ...rest, [key]: seenRevision } };
    }),
}));

const SeenRevision = Schema.NullOr(Schema.Number);

interface CachedVersions {
  readonly key: string;
  readonly versions: ReadonlyArray<VibeBossDemoVersion>;
}

/** The Demo panel's slots and version library for one thread's workspace. */
export function useDemoLibrary(
  threadRef: ScopedThreadRef,
  workspaceRoot: string | undefined,
  visible: boolean,
) {
  const { environmentId, threadId } = threadRef;
  const key = JSON.stringify([environmentId, threadId, workspaceRoot]);
  const snapshot: VibeBossDemoSnapshot | null = useDemoSnapshot(threadRef, workspaceRoot, visible);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.vibebossDemoVersions === true,
  );
  const tenSlots = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.vibebossDemoTenSlots === true,
  );
  // Placed drafts outlive the question that originally brought them into the library.
  const live = useLiveChatTaskCards();
  const refs = new Map<string, ScopedThreadRef>();
  if (visible && canRead && tenSlots && isSuperAgent(threadRef)) {
    for (const slot of snapshot?.externalSlots ?? []) {
      const ref = scopeThreadRef(slot.environmentId, slot.threadId);
      if (scopedThreadKey(ref) !== scopedThreadKey(threadRef)) refs.set(scopedThreadKey(ref), ref);
    }
    for (const entry of live?.chat.entries ?? []) {
      for (const version of entry.card.ask?.demoVersions ?? []) {
        const ref = scopeThreadRef(entry.environmentId, version.threadId);
        if (scopedThreadKey(ref) !== scopedThreadKey(threadRef))
          refs.set(scopedThreadKey(ref), ref);
      }
    }
  }
  const external = useExternalDemos([...refs.values()]);
  const others = [...refs].flatMap(([id, ref]) => {
    const demos = external.get(id);
    return demos ? [{ ref, versions: demos.versions }] : [];
  });
  const libraryRevision = supported ? snapshot?.libraryRevision : undefined;
  // Screenshots and task cards reach a version after it was handed in.
  const metadataRevision = tenSlots ? snapshot?.metadataRevision : undefined;
  const result = useAtomValue(
    visible && canRead && libraryRevision !== undefined
      ? vibeBossEnvironment.demoVersions({
          environmentId,
          input: {
            threadId,
            libraryRevision,
            ...(metadataRevision !== undefined && { metadataRevision }),
          },
        })
      : INACTIVE_VERSIONS,
  );
  const fetched = AsyncResult.getOrElse(result, () => null);
  const [cache, setCache] = useState<CachedVersions>();
  if (fetched !== null && (cache?.key !== key || cache.versions !== fetched.versions)) {
    setCache({ key, versions: fetched.versions });
  }
  const versions = cache?.key === key ? cache.versions : null;

  const [seen, setSeen] = useLocalStorage(`vibeboss:demo-library-seen:${key}`, null, SeenRevision);
  const openedAtRevision = useDemoLibraryStore((state) => state.open[key]);
  const open = libraryRevision !== undefined && openedAtRevision !== undefined;
  const unseen =
    !open &&
    libraryRevision !== undefined &&
    versions !== null &&
    snapshot !== null &&
    hasUnseenDemoVersion(
      versions,
      libraryRevision,
      seen ?? 0,
      demoPositionsOf(snapshot, tenSlots).map((position) => position?.versionId ?? null),
    );

  const toggle = () => {
    if (libraryRevision === undefined) return;
    setSeen(libraryRevision);
    useDemoLibraryStore.getState().setOpen(key, open ? null : (seen ?? 0));
  };

  return {
    snapshot,
    tenSlots,
    /** Null on servers that keep no versions; the panel then shows its slots only. */
    versionCount:
      libraryRevision === undefined || snapshot?.versionCount == null
        ? null
        : snapshot.versionCount + others.reduce((sum, group) => sum + group.versions.length, 0),
    others,
    versions,
    open,
    /** Versions past this count arrived since the user last looked at the library. */
    seenWhenOpened: openedAtRevision ?? null,
    unseen,
    toggle,
    close: () => useDemoLibraryStore.getState().setOpen(key, null),
  };
}
