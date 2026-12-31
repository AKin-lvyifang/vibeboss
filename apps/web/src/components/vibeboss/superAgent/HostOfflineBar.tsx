import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { LoaderCircleIcon, UnplugIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  useClaimSuperAgentHost,
  useFindSuperAgentHost,
  useSuperAgentComputers,
} from "./superAgentState";
import css from "./hostOfflineBar.module.css";

export interface HostOfflineBarProps {
  /** The host that does not answer. */
  readonly host: string;
  /** The computer that carries on. Null when no other is connected. */
  readonly next: string | null;
  readonly finding: boolean;
  readonly onSwitch: () => void;
}

/** Sits above the composer while the host is offline. Its height stays the same while it looks. */
export function HostOfflineBar({ host, next, finding, onSwitch }: HostOfflineBarProps) {
  const gt = useGT();
  const Icon = finding ? LoaderCircleIcon : UnplugIcon;
  return (
    <div role="status" className={css.bar}>
      <Icon aria-hidden className={finding ? css.finding : undefined} />
      <span className="min-w-0 flex-1 wrap-anywhere">
        {finding
          ? gt`Looking for ${{ host }}`
          : next === null
            ? gt`${{ host }} is offline, and no other computer is connected`
            : gt`${{ host }} is offline. Just send a message and ${{ next }} carries on`}
      </span>
      {next === null ? null : (
        <Button size="sm" variant="outline" onClick={onSwitch}>
          {gt`Switch now`}
        </Button>
      )}
    </div>
  );
}

/**
 * For the conversation. Draw `bar` above the composer, and await `reachHost()` before a message is
 * sent: it resolves to the computer to send to, or to null when none could take over.
 */
export function useSuperAgentTakeover(notify: (text: string, forMs: number) => void) {
  const gt = useGT();
  const { computers, host, takeover } = useSuperAgentComputers();
  const find = useFindSuperAgentHost();
  const { claim, claiming } = useClaimSuperAgentHost();
  const [finding, setFinding] = useState(false);
  const search = useRef<AbortController | null>(null);

  const moveOn = async (): Promise<EnvironmentId | null> => {
    if (host === null || takeover?.to == null) return null;
    const { to } = takeover;
    const moved = await claim(to, { expectedEpoch: host.epoch, takeover: true });
    return moved ? to.environmentId : null;
  };

  const reachHost = async (): Promise<EnvironmentId | null> => {
    if (host === null) return null;
    if (takeover === null) return host.environmentId;
    const stop = new AbortController();
    search.current = stop;
    setFinding(true);
    const outcome = await find(takeover.from.environmentId, stop.signal);
    const reached = outcome === "found" ? host.environmentId : await moveOn();
    search.current = null;
    setFinding(false);
    return reached;
  };

  const lost = useRef<{ environmentId: EnvironmentId; label: string } | null>(null);
  const followHost = () => {
    if (takeover !== null) {
      lost.current = takeover.from;
      return;
    }
    const before = lost.current;
    if (before === null) return;
    const now = computers.find((computer) => computer.environmentId === before.environmentId);
    if (now?.status !== "online") return;
    lost.current = null;
    notify(
      host === null || host.environmentId === before.environmentId
        ? gt`${{ computer: before.label }} is connected again`
        : gt`${{ computer: before.label }} is connected again. The Super Agent still runs on ${{ host: host.label }}`,
      6000,
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the user about a connection that came back, which no handler sees
  useEffect(followHost);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a search must not take over for a conversation that was closed
  useEffect(() => () => search.current?.abort(), []);

  return {
    reachHost,
    finding,
    bar:
      takeover === null
        ? null
        : ({
            host: takeover.from.label,
            next: takeover.to?.label ?? null,
            finding,
            onSwitch: () => {
              // A message that waits for the search goes out through the same switch.
              if (search.current) search.current.abort();
              else if (claiming === null) void moveOn();
            },
          } satisfies HostOfflineBarProps),
  };
}
