import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT } from "gt-react";
import { BookmarkIcon, PanelRightIcon, WaypointsIcon } from "lucide-react";
import { useLayoutEffect } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { SUPER_AGENT_PANEL_SHEET_MEDIA_QUERY } from "~/rightPanelLayout";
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

function SuperAgentHeaderView(props: SuperAgentHeaderViewProps) {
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
        aria-label={gt`Agent profile`}
        onClick={props.onOpenMemory}
      >
        <BookmarkIcon aria-hidden />
        <span className={css.wideOnly}>
          <T>Agent profile</T>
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

const OfferedFor = Schema.NullOr(Schema.String);
const PANEL_OFFERED_KEY = "t3code:super-agent-panel-offered:v1";

/** Beside a wide chat the tasks are open the first time. After that they stay as they were left. */
function useTasksOpenAtFirst(threadRef: ScopedThreadRef) {
  const view = useOwnerWindow();
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the first visit is known only from this browser's storage, and only once the page is on screen
  useLayoutEffect(() => {
    if (view.matchMedia(SUPER_AGENT_PANEL_SHEET_MEDIA_QUERY).matches) return;
    const ref = scopeThreadRef(environmentId, threadId);
    const key = scopedThreadKey(ref);
    const offeredFor = readLocalStorageValue(PANEL_OFFERED_KEY, null, OfferedFor);
    if (offeredFor === key) return;
    writeLocalStorageValue(PANEL_OFFERED_KEY, key, null, OfferedFor);
    const store = useRightPanelStore.getState();
    if (store.byThreadKey[key] === undefined) store.open(ref, "super-workstation", true);
  }, [environmentId, threadId, view]);
}

/** The top of the Super Agent's conversation: which computer runs it, its memory and the tasks. */
export function SuperAgentHeader(props: {
  readonly threadRef: ScopedThreadRef;
  readonly panelOpen: boolean;
}) {
  useTasksOpenAtFirst(props.threadRef);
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
      onOpenHost={() => void navigate({ to: "/settings/connections", hash: "super-agent-host" })}
      onOpenMemory={() => void navigate({ to: "/super-agent", search: { page: "profile" } })}
      onOpenPanel={() => useRightPanelStore.getState().open(props.threadRef, "super-workstation")}
    />
  );
}
