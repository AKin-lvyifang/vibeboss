import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  type ScopedThreadRef,
  type VibeBossDemoSnapshot,
  type VibeBossDemoVersion,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { create } from "zustand";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { demoLayoutOf, hasUnseenDemoVersion } from "~/vibebossDemos";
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
  const libraryRevision = supported ? snapshot?.libraryRevision : undefined;
  const result = useAtomValue(
    visible && canRead && libraryRevision !== undefined
      ? vibeBossEnvironment.demoVersions({ environmentId, input: { threadId, libraryRevision } })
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
    hasUnseenDemoVersion(versions, libraryRevision, seen ?? 0, demoLayoutOf(snapshot.slots));

  const toggle = () => {
    if (libraryRevision === undefined) return;
    setSeen(libraryRevision);
    useDemoLibraryStore.getState().setOpen(key, open ? null : (seen ?? 0));
  };

  return {
    snapshot,
    /** Null on servers that keep no versions; the panel then shows its slots only. */
    versionCount: libraryRevision === undefined ? null : (snapshot?.versionCount ?? null),
    versions,
    open,
    /** Versions past this count arrived since the user last looked at the library. */
    seenWhenOpened: openedAtRevision ?? null,
    unseen,
    toggle,
  };
}
