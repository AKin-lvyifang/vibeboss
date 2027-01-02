import { useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  demoStatusPath,
  parseDemoStatus,
  sameDemoSlots,
  sameDemoSnapshot,
  VIBEBOSS_DEMO_SLOTS,
  type VibeBossDemoSnapshot,
} from "@t3tools/contracts/vibebossDemo";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { demoPollInterval } from "~/vibebossDemos";

const INACTIVE_DEMOS = Atom.make(AsyncResult.initial<VibeBossDemoSnapshot>());

interface CachedSnapshot {
  readonly key: string;
  readonly snapshot: VibeBossDemoSnapshot;
}

type LegacySlotStatus = VibeBossDemoSnapshot["slots"][number];

interface CachedDemos {
  readonly key: string;
  readonly slots: VibeBossDemoSnapshot["slots"];
}

function useLegacyDemoStatuses(
  { environmentId, threadId }: ScopedThreadRef,
  cwd: string | undefined,
  key: string,
  visible: boolean,
) {
  const [cache, setCache] = useState<CachedDemos>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- legacy servers only offer one file per query; visibility owns the timer and outstanding requests
  useEffect(() => {
    if (!visible || cwd === undefined) return;
    const read = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const results = await Promise.all(
        VIBEBOSS_DEMO_SLOTS.map(async (slot): Promise<LegacySlotStatus | null | undefined> => {
          const result = await executeAtomQuery(
            appAtomRegistry,
            projectEnvironment.readFile({
              environmentId,
              input: { cwd, relativePath: demoStatusPath(threadId, slot), allowMissing: true },
            }),
            {
              label: "Read demo status",
              reportFailure: false,
              refresh: true,
              signal: read.signal,
            },
          );
          if (result._tag === "Failure") return undefined;
          if (result.value.exists === false) return null;
          const status = parseDemoStatus(result.value.contents);
          return status === null ? null : { slot, status };
        }),
      );
      if (read.signal.aborted) return;
      if (results.some((entry) => entry !== undefined)) {
        setCache((previous) => {
          const prior = previous?.key === key ? previous.slots : [];
          const next = results.flatMap((entry, index) => {
            const value =
              entry === undefined
                ? prior.find(({ slot }) => slot === VIBEBOSS_DEMO_SLOTS[index])
                : entry;
            return value ? [value] : [];
          });
          return previous?.key === key && sameDemoSlots(prior, next)
            ? previous
            : { key, slots: next };
        });
      }
      timer = setTimeout(
        load,
        results.some((result) => result === undefined)
          ? demoPollInterval([])
          : demoPollInterval(results.flatMap((entry) => (entry ? [entry.status] : []))),
      );
    };
    void load();
    return () => {
      read.abort();
      clearTimeout(timer);
    };
  }, [environmentId, threadId, cwd, key, visible]);
  return cache?.key === key ? cache.slots : null;
}

/** The panel's three slots, plus the library revisions when the server keeps versions. */
export function useDemoSnapshot(
  threadRef: ScopedThreadRef,
  cwd: string | undefined,
  visible: boolean,
): VibeBossDemoSnapshot | null {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const hasStream = useAtomValue(serverEnvironment.configValueAtom(environmentId), (config) =>
    config === null ? null : config.environment.capabilities.vibebossDemoStatus === true,
  );
  const active = visible && canRead && cwd !== undefined;
  const key = JSON.stringify([environmentId, threadId, cwd]);
  const stream = useAtomValue(
    active && hasStream
      ? vibeBossEnvironment.demoStatuses({ environmentId, input: { cwd, threadId } })
      : INACTIVE_DEMOS,
  );
  const live = AsyncResult.getOrElse(stream, () => null);
  const legacy = useLegacyDemoStatuses(threadRef, cwd, key, active && hasStream === false);
  const next: VibeBossDemoSnapshot | null =
    hasStream === false ? (legacy === null ? null : { slots: legacy }) : live;
  const [cache, setCache] = useState<CachedSnapshot>();
  if (next !== null && (cache?.key !== key || !sameDemoSnapshot(cache.snapshot, next))) {
    setCache({ key, snapshot: next });
  }
  if (!canRead) return null;
  return next ?? (cache?.key === key ? cache.snapshot : null);
}
