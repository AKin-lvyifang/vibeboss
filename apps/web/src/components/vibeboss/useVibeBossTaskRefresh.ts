import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useEffect, useEffectEvent, useRef } from "react";

/** Refresh a background task until its state settles. Completion is a state change, not cleanup. */
export function useVibeBossTaskRefresh({
  scope,
  active,
  intervalMs,
  refresh,
  onFinished,
}: {
  readonly scope: string | null;
  /** Null means the current view has not read the task state yet. */
  readonly active: boolean | null;
  readonly intervalMs: number;
  readonly refresh: (signal: AbortSignal) => void | Promise<void>;
  readonly onFinished?: () => void;
}) {
  const refreshTask = useEffectEvent(refresh);
  const finishTask = useEffectEvent(() => onFinished?.());
  const activeScope = useRef<string | null>(null);
  const refreshing = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls server work and aborts the outstanding read when its view goes away
  useEffect(() => {
    if (active === null) {
      if (activeScope.current !== scope) activeScope.current = null;
      return;
    }
    const previous = activeScope.current;
    activeScope.current = active ? scope : null;
    if (scope === null) return;
    if (!active) {
      if (previous === scope) finishTask();
      return;
    }

    const controller = new AbortController();
    let timer = setTimeout(() => void tick(), intervalMs);
    async function tick() {
      if (controller.signal.aborted) return;
      if (!refreshing.current) {
        refreshing.current = true;
        await settlePromise(async () => refreshTask(controller.signal));
        refreshing.current = false;
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void tick(), intervalMs);
    }
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [scope, active, intervalMs]);
}
