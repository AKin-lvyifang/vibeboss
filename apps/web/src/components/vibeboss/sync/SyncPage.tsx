import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FleetGraph } from "@t3tools/client-runtime/environments-map";
import { useGT } from "gt-react";
import { HistoryIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useRef, useState } from "react";

import { EnvironmentsMap } from "../../settings/EnvironmentsMap";
import { SettingsPageContainer, SettingsSection } from "../../settings/settingsLayout";
import { useMobileAccess } from "../../settings/VibeBossMobileAccessProvider";
import { VibeBossTunnelDialog } from "../../settings/VibeBossTunnelDialog";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { SyncBar } from "./SyncBar";
import { SyncContent } from "./SyncContent";
import { HistoryPanel } from "./SyncHistoryPanel";
import { SyncMapControls, SyncMapLines } from "./SyncMapOverlay";
import { NewPairPanel, PairPanel, SkillsPanel, StartPanel, StopPanel } from "./SyncPanels";
import { SyncProjects } from "./SyncProjects";
import { syncGraph } from "./syncMap";
import type { SyncPair, SyncProject } from "./syncState";
import { type LoadedSync, useSync } from "./useSync";

type Panel =
  | { readonly kind: "start" | "stop" | "skills" | "history" }
  | { readonly kind: "pair"; readonly pair: SyncPair }
  | { readonly kind: "new-pair"; readonly source: SyncProject };

function PanelContent({
  panel,
  sync,
  onClose,
}: {
  readonly panel: Panel;
  readonly sync: LoadedSync;
  readonly onClose: () => void;
}) {
  switch (panel.kind) {
    case "start":
      return <StartPanel sync={sync} onClose={onClose} />;
    case "stop":
      return <StopPanel sync={sync} onClose={onClose} />;
    case "skills":
      return <SkillsPanel sync={sync} onClose={onClose} />;
    case "history":
      return <HistoryPanel sync={sync} onClose={onClose} />;
    case "pair":
      return <PairPanel key={panel.pair.pairId} sync={sync} pair={panel.pair} onClose={onClose} />;
    case "new-pair":
      return (
        <NewPairPanel
          key={panel.source.projectId}
          sync={sync}
          source={panel.source}
          onClose={onClose}
        />
      );
  }
}

/** The Sync view of Settings → Environments: the same map, with what the machines keep in step. */
export function SyncPage(props: {
  readonly environmentId: EnvironmentId;
  readonly sectionProps: Pick<ComponentProps<typeof SettingsSection>, "id">;
  readonly viewSwitch: ReactNode;
  readonly mapProps: Omit<ComponentProps<typeof EnvironmentsMap>, "overlay">;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const sync = useSync(props.environmentId);
  const access = useMobileAccess(true);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [tunnelOpen, setTunnelOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const { state } = sync;
  const loaded: LoadedSync | null = state === null ? null : { ...sync, state };
  const open = (next: Panel) => {
    if (panel === null && document.activeElement instanceof HTMLElement) {
      opener.current = document.activeElement;
    }
    setPanel(next);
  };
  const close = () => {
    setPanel(null);
    opener.current?.focus({ preventScroll: true });
    opener.current = null;
  };
  const start = () => {
    if (state === null) return;
    const { excludedSkillIds: _, ...kinds } = state.selection;
    if (!Object.values(kinds).some(Boolean) && !state.pairs.some((pair) => pair.enabled)) {
      toastManager.add({ type: "info", title: gt`Choose what to sync first.` });
      return;
    }
    open({ kind: "start" });
  };
  const overlay =
    loaded === null
      ? undefined
      : {
          graph: (graph: FleetGraph) => syncGraph(graph, loaded.state),
          renderLines: (layout: Parameters<typeof SyncMapLines>[0]["layout"]) => (
            <SyncMapLines layout={layout} state={loaded.state} />
          ),
          renderControls: (layout: Parameters<typeof SyncMapLines>[0]["layout"]) => (
            <SyncMapControls
              layout={layout}
              sync={loaded}
              onStart={start}
              onTunnel={access.available ? () => setTunnelOpen(true) : undefined}
            />
          ),
        };
  return (
    <div className="@container/page relative flex min-h-0 min-w-0 flex-1">
      <SettingsPageContainer>
        <div className="@container/sync flex flex-col gap-8">
          <SettingsSection
            {...props.sectionProps}
            title={gt`Environments`}
            titleAction={props.viewSwitch}
            headerAction={
              <Button
                size="sm"
                variant="ghost"
                disabled={loaded === null}
                onClick={() => open({ kind: "history" })}
              >
                <HistoryIcon />
                {gt`Sync history`}
              </Button>
            }
          >
            {loaded === null ? (
              <div className="flex min-h-24 flex-wrap items-center justify-center gap-3 px-4 py-6 text-muted-foreground text-sm">
                {sync.error === null ? (
                  <Spinner size="sm" />
                ) : (
                  <>
                    <span role="alert">
                      {gt`Sync is not available on this environment right now.`}
                    </span>
                    <Button size="sm" variant="outline" onClick={sync.retry}>
                      {gt`Retry`}
                    </Button>
                  </>
                )}
              </div>
            ) : (
              <>
                <EnvironmentsMap {...props.mapProps} overlay={overlay} />
                <SyncBar
                  sync={loaded}
                  access={access}
                  onStart={start}
                  onStop={() => open({ kind: "stop" })}
                  onTunnel={() => setTunnelOpen(true)}
                  onHistory={() => open({ kind: "history" })}
                  onSkills={() => open({ kind: "skills" })}
                />
              </>
            )}
          </SettingsSection>
          {loaded === null ? null : (
            <>
              <SyncContent sync={loaded} onSkills={() => open({ kind: "skills" })} />
              <SyncProjects
                sync={loaded}
                onEdit={(pair) => open({ kind: "pair", pair })}
                onPair={(source) => open({ kind: "new-pair", source })}
              />
            </>
          )}
        </div>
        {props.children}
      </SettingsPageContainer>
      {panel === null || loaded === null ? null : (
        <aside
          key={panel.kind}
          ref={(element) => {
            if (element !== null && !element.contains(document.activeElement)) element.focus();
          }}
          tabIndex={-1}
          className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background outline-none @lg/page:start-auto @lg/page:w-88 @lg/page:border-s @lg/page:shadow-lg @3xl/page:static @3xl/page:shrink-0 @3xl/page:shadow-none"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.stopPropagation();
            close();
          }}
        >
          <PanelContent panel={panel} sync={loaded} onClose={close} />
        </aside>
      )}
      <VibeBossTunnelDialog access={access} open={tunnelOpen} onOpenChange={setTunnelOpen} />
    </div>
  );
}
