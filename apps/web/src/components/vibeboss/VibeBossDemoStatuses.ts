import { useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  demoStatusPath,
  parseDemoStatus,
  sameDemoSlots,
  VIBEBOSS_DEMO_SLOTS,
  type ScopedThreadRef,
  type SlotStatus,
  type VibeBossDemoSnapshot,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { demoPollInterval } from "~/vibebossDemos";

const INACTIVE_DEMOS = Atom.make(AsyncResult.initial<VibeBossDemoSnapshot>());

interface CachedDemos {
  readonly key: string;
  readonly slots: readonly SlotStatus[];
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
        VIBEBOSS_DEMO_SLOTS.map(async (slot): Promise<SlotStatus | null | undefined> => {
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

export function useDemoStatuses(
  threadRef: ScopedThreadRef,
  cwd: string | undefined,
  visible: boolean,
): readonly SlotStatus[] | null {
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
  const live = AsyncResult.getOrElse(stream, () => null)?.slots ?? null;
  const legacy = useLegacyDemoStatuses(threadRef, cwd, key, active && hasStream === false);
  const next = hasStream === false ? legacy : live;
  const [cache, setCache] = useState<CachedDemos>();
  if (next !== null && (cache?.key !== key || !sameDemoSlots(cache.slots, next))) {
    setCache({ key, slots: next });
  }
  if (!canRead) return null;
  return next ?? (cache?.key === key ? cache.slots : null);
}
