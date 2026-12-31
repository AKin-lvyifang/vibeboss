import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServiceInstalled, ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { useEffect, useState } from "react";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";

export type ServiceOperations = Record<"read" | "write" | "always", readonly string[]>;

function operationsOf(entry: ServiceInstalled): ServiceOperations {
  const names = (level: keyof ServiceOperations) =>
    entry.operations.filter((operation) => operation.level === level).map(({ name }) => name);
  return { read: names("read"), write: names("write"), always: names("always") };
}

/**
 * Lists and subscriptions carry only counts, so open details ask for the names of their one
 * service, and again whenever its installation changes.
 */
export function useServiceOperations(
  environmentId: EnvironmentId,
  plugin: ServiceListing,
  entry: ServiceInstalled | undefined,
) {
  const list = useAtomCommand(vibeBossEnvironment.plugins.list, { reportFailure: false });
  const [operations, setOperations] = useState<ServiceOperations>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const load = useStableCallback(async (signal: AbortSignal) => {
    const { id } = plugin;
    setFailed(false);
    const result = await list({ environmentId, input: { serviceId: id } }, { signal });
    if (signal.aborted) return;
    if (result._tag === "Failure") {
      setFailed(true);
      return;
    }
    const installed = result.value.installedServices?.find((item) => item.plugin.id === id);
    const listed = result.value.services?.find((item) => item.id === id);
    if (installed) setOperations(operationsOf(installed));
    else if (listed) setOperations(listed.actions);
    else setFailed(true);
  });
  const revision = [plugin.digest, entry?.plugin.digest, entry?.status, entry?.enabled].join();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the names live on the environment and change with the installation shown
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a changed installation or a retry asks for the names again
  }, [load, revision, attempt]);
  return {
    operations,
    counts: (entry?.plugin ?? plugin).actionCounts,
    failed: failed && !operations,
    retry: () => retry((count) => count + 1),
  };
}
