import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { BookmarkIcon, PanelRightIcon, WaypointsIcon } from "lucide-react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { useRightPanelStore } from "~/rightPanelStore";

import { useSuperAgentComputers, useSuperAgentWaitingCount } from "../superAgentState";
import css from "./superAgentChat.module.css";

export interface SuperAgentHeaderViewProps {
  readonly host: {
    readonly label: string;
    readonly kind: EnvironmentMachineKind;
    readonly offline: boolean;
  } | null;
  readonly waiting: number;
  /** The open panel shows the count and the way to close it. */
  readonly panelOpen: boolean;
  readonly onOpenHost: () => void;
  readonly onOpenMemory: () => void;
  readonly onOpenPanel: () => void;
}

export function SuperAgentHeaderView(props: SuperAgentHeaderViewProps) {
  const { host, waiting } = props;
  const gt = useGT();
  const waits = gt`${plural({ count: waiting }, { one: "1 task needs you", other: part`${{ count: waiting }} tasks need you` })}`;
  return (
    <div className={css.header}>
      <WaypointsIcon aria-hidden />
      <h1>{gt`Super Agent`}</h1>
      {host !== null && (
        <button
          type="button"
          className={`${css.headerButton} ${css.host}`}
          aria-label={
            host.offline
              ? gt`Runs on ${{ computer: host.label }}, offline`
              : gt`Runs on ${{ computer: host.label }}`
          }
          onClick={props.onOpenHost}
        >
          <EnvironmentMachineIcon kind={host.kind} />
          <span className={css.wideOnly}>{host.label}</span>
          {host.offline && (
            <>
              <i aria-hidden />
              <T context="computer is not connected">Offline</T>
            </>
          )}
        </button>
      )}
      <button
        type="button"
        className={`${css.headerButton} ${css.memory}`}
        aria-label={gt`Global memory`}
        onClick={props.onOpenMemory}
      >
        <BookmarkIcon aria-hidden />
        <span className={css.wideOnly}>
          <T>Global memory</T>
        </span>
      </button>
      {!props.panelOpen && (
        <button
          type="button"
          className={`${css.headerButton} ${css.panel}`}
          aria-label={waiting === 0 ? gt`Open tasks` : waits}
          onClick={props.onOpenPanel}
        >
          {waiting > 0 && (
            <span>
              <span className={css.wideOnly}>{waits}</span>
              <span className={css.phoneOnly}>{waiting}</span>
            </span>
          )}
          <PanelRightIcon aria-hidden />
        </button>
      )}
    </div>
  );
}

/** The top of the Super Agent's conversation: which computer runs it, its memory and the tasks. */
export function SuperAgentHeader(props: {
  readonly threadRef: ScopedThreadRef;
  readonly panelOpen: boolean;
}) {
  const navigate = useNavigate();
  const { host, hostComputer } = useSuperAgentComputers();
  return (
    <SuperAgentHeaderView
      host={
        host === null
          ? null
          : {
              label: host.label,
              kind: hostComputer?.kind ?? "server",
              offline: hostComputer?.status !== "online",
            }
      }
      waiting={useSuperAgentWaitingCount()}
      panelOpen={props.panelOpen}
      onOpenHost={() => void navigate({ to: "/settings/super-agent" })}
      onOpenMemory={() => void navigate({ to: "/super-agent", search: { page: "profile" } })}
      onOpenPanel={() => useRightPanelStore.getState().open(props.threadRef, "super-workstation")}
    />
  );
}
