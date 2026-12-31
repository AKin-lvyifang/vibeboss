import type { ReactNode } from "react";
import { useState } from "react";

import { RightPanelTabs } from "../../src/components/RightPanelTabs";
import type { RightPanelSurface } from "../../src/rightPanelStore";

const noop = () => {};

/** The app's own tab strip around a sample panel. Only tabs without data behind them. */
export function SamplePanelTabs(props: {
  readonly sheet: boolean;
  readonly width: number;
  readonly children: ReactNode;
}) {
  const [surfaces, setSurfaces] = useState<ReadonlyArray<RightPanelSurface>>([
    { id: "super-workstation", kind: "super-workstation" },
  ]);
  const [active, setActive] = useState<string | null>("super-workstation");
  const add = (surface: RightPanelSurface) => () => {
    setSurfaces((all) => (all.some(({ id }) => id === surface.id) ? all : [...all, surface]));
    setActive(surface.id);
  };
  return (
    <RightPanelTabs
      mode={props.sheet ? "sheet" : "inline"}
      inlineSize={{
        width: props.width,
        handlers: {
          ref: () => undefined,
          onPointerDown: noop,
          onPointerMove: noop,
          onPointerUp: noop,
          onPointerCancel: noop,
          onLostPointerCapture: noop,
        },
        observeRow: () => noop,
      }}
      keybindings={[]}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      })}
      surfaces={[...surfaces]}
      environmentId={null}
      activeSurfaceId={active}
      pendingSurfaceIds={new Set()}
      previewSessions={{}}
      desktopByTabId={{}}
      terminalLabelsById={new Map()}
      onActivate={(surface) => setActive(typeof surface === "string" ? surface : surface.id)}
      onCloseSurface={({ id }) => {
        const left = surfaces.filter((surface) => surface.id !== id);
        setSurfaces(left);
        if (active === id) setActive(left.at(-1)?.id ?? null);
      }}
      onCloseSelectedSurfaces={noop}
      onCloseOtherSurfaces={noop}
      onCloseSurfacesToRight={noop}
      onCloseAllSurfaces={noop}
      onCopyFilePath={noop}
      onAddBrowser={noop}
      onAddBrowserInProfile={noop}
      onAddTerminal={noop}
      onAddDiff={add({ id: "diff", kind: "diff" })}
      onAddFiles={add({ id: "files", kind: "files" })}
      onAddPullRequest={noop}
      onAddPullRequests={noop}
      onAddDevice={noop}
      onAddDemo={add({ id: "demo", kind: "demo" })}
      onAddSuperWorkstation={add({ id: "super-workstation", kind: "super-workstation" })}
      onAddSubagents={noop}
      onAddSideChat={noop}
      browserAvailable
      terminalAvailable
      diffAvailable
      filesAvailable
      pullRequestAvailable
      pullRequestsAvailable
      deviceAvailable
      demoAvailable
      subagentsAvailable
      sideChatAvailable
    >
      {active === "super-workstation" ? props.children : null}
    </RightPanelTabs>
  );
}
