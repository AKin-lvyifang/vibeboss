import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { VibeBossDemoSnapshot, VibeBossDemoVersion } from "@t3tools/contracts/vibebossDemo";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadShells } from "~/state/threads";
import { vibeBossEnvironment } from "~/state/vibeboss";

export interface ExternalDemos {
  readonly snapshot: VibeBossDemoSnapshot;
  readonly versions: ReadonlyArray<VibeBossDemoVersion>;
}

type RefKey = readonly [environmentId: string, threadId: string];

const refsKey = (refs: ReadonlyArray<ScopedThreadRef>) =>
  JSON.stringify(
    [...new Map(refs.map((ref) => [scopedThreadKey(ref), ref])).values()].map((ref): RefKey => [
      ref.environmentId,
      ref.threadId,
    ]),
  );
const refsOf = (key: string) =>
  (JSON.parse(key) as ReadonlyArray<RefKey>).map(([environmentId, threadId]) =>
    scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)),
  );

const externalDemosAtom = Atom.family((key: string) =>
  Atom.make((get): ReadonlyMap<string, ExternalDemos> => {
    const found = new Map<string, ExternalDemos>();
    for (const ref of refsOf(key)) {
      const { environmentId, threadId } = ref;
      const snapshot = AsyncResult.getOrElse(
        // The server finds the workspace by thread; the field only has to be there.
        get(vibeBossEnvironment.demoStatuses({ environmentId, input: { cwd: ".", threadId } })),
        () => null,
      );
      if (snapshot?.libraryRevision === undefined) continue;
      const { libraryRevision, metadataRevision } = snapshot;
      const versions = AsyncResult.getOrElse(
        get(
          vibeBossEnvironment.demoVersions({
            environmentId,
            input: {
              threadId,
              libraryRevision,
              ...(metadataRevision !== undefined && { metadataRevision }),
            },
          }),
        ),
        () => null,
      );
      if (versions !== null) {
        found.set(scopedThreadKey(ref), { snapshot, versions: versions.versions });
      }
    }
    return found;
  }).pipe(Atom.withLabel(`web-external-demos:${key}`)),
);

/** Demos of the threads a panel shows drafts from. A thread that cannot be read is left out. */
export const useExternalDemos = (refs: ReadonlyArray<ScopedThreadRef>) =>
  useAtomValue(externalDemosAtom(refsKey(refs)));

export interface DemoThreadInfo {
  readonly title: string;
  readonly projectId: ProjectId | null;
}

const threadInfoAtom = Atom.family((key: string) =>
  Atom.make((get): Readonly<Record<string, DemoThreadInfo>> => {
    const found: Record<string, DemoThreadInfo> = {};
    for (const ref of refsOf(key)) {
      const shell = get(environmentThreadShells.quietThreadShellAtom(ref));
      if (shell) found[scopedThreadKey(ref)] = { title: shell.title, projectId: shell.projectId };
    }
    return found;
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel(`web-demo-threads:${key}`)),
);

/** Titles and projects of the threads drafts come from, for those this client knows. */
export const useDemoThreads = (refs: ReadonlyArray<ScopedThreadRef>) =>
  useAtomValue(threadInfoAtom(refsKey(refs)));
