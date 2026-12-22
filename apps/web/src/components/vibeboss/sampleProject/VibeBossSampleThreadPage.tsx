import { useAtomValue } from "@effect/atom-react";
import type {
  DemoLayout,
  OrchestrationV2ThreadProjection,
  PreviewSessionSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { BotIcon, FilesIcon, FolderIcon, LayoutGridIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { isElectron } from "~/env";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { textDirection } from "~/textDirection";
import ChatMarkdown from "../../ChatMarkdown";
import type { RightPanelSurface } from "../../../rightPanelStore";
import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { usePanelAnimationSettings } from "~/panelAnimations";
import { Button } from "../../ui/button";
import { RightPanelSheet } from "../../RightPanelSheet";
import { RightPanelTabs } from "../../RightPanelTabs";
import { ScrollArea } from "../../ui/scroll-area";
import { SidebarInset } from "../../ui/sidebar";
import { Spinner } from "../../ui/spinner";
import { Toggle } from "../../ui/toggle";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { DemoVersionsToggle } from "../DemoVersionsButton";
import {
  SAMPLE_DEMO_LAYOUT,
  SAMPLE_THREAD_PANELS,
  SAMPLE_THREAD_TITLES,
  SAMPLE_TURN_ITEM_SOURCE,
  sampleDemoVersions,
  sampleFileTextAtom,
  sampleThreadAtom,
  type SampleThreadFile,
  type SampleThreadSlug,
} from "./sampleProjectData";
import { SampleDemoPanel, SampleDemoPreview } from "./VibeBossSampleDemoPanel";
import { SampleSubagentsPanel, sampleSubagents } from "./VibeBossSampleSubagents";
import { SampleReadOnlyComposer, SampleReadOnlyTimeline } from "./VibeBossSampleTimeline";

const EMPTY_PENDING_SURFACES: ReadonlySet<string> = new Set();
const EMPTY_PREVIEW_DESKTOP_STATE = {};
const EMPTY_TERMINAL_LABELS: ReadonlyMap<string, string> = new Map();
const ignore = () => {};

function getShortcutContext() {
  return {
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    modelPickerOpen: false,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
}

const DEMO_SURFACE: RightPanelSurface = { id: "demo", kind: "demo" };
const SUBAGENTS_SURFACE: RightPanelSurface = { id: "subagents", kind: "subagents" };
const fileSurface = (relativePath: string): RightPanelSurface => ({
  id: `file:${relativePath}`,
  kind: "file",
  relativePath,
  revealLine: null,
  revealRequestId: 0,
});
const previewSurface = (versionId: string): RightPanelSurface => ({
  id: `browser:${versionId}`,
  kind: "preview",
  resourceId: versionId,
});

interface PanelState {
  readonly open: boolean;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeId: RightPanelSurface["id"] | null;
}

/** What each sample opens with, as the walkthrough shows it. */
function initialPanel(slug: SampleThreadSlug, subagentCount: number): PanelState {
  const panels = SAMPLE_THREAD_PANELS[slug];
  if (panels.demo) return { open: true, surfaces: [DEMO_SURFACE], activeId: DEMO_SURFACE.id };
  if (panels.file !== null) {
    const surface = fileSurface(panels.file);
    return { open: false, surfaces: [surface], activeId: surface.id };
  }
  if (subagentCount > 0) {
    return { open: false, surfaces: [SUBAGENTS_SURFACE], activeId: SUBAGENTS_SURFACE.id };
  }
  return { open: false, surfaces: [], activeId: null };
}

function SampleFilePreview(props: { readonly relativePath: string }) {
  const text = useAtomValue(sampleFileTextAtom(props.relativePath));
  return AsyncResult.isSuccess(text) ? (
    <ScrollArea className="h-full">
      <ChatMarkdown text={text.value} cwd={undefined} className="mx-auto max-w-4xl px-6 py-5" />
    </ScrollArea>
  ) : (
    <div className="flex h-full items-center justify-center">
      <Spinner size="sm" />
    </div>
  );
}

function HeaderToggle(props: {
  readonly pressed: boolean;
  readonly onToggle: () => void;
  readonly icon: ReactNode;
  readonly label: string;
  readonly count?: number;
}) {
  return (
    <Toggle
      className="shrink-0 [-webkit-app-region:no-drag]"
      variant="ghost"
      size="sm"
      pressed={props.pressed}
      onPressedChange={props.onToggle}
    >
      {props.icon}
      <span className="font-normal text-xs">{props.label}</span>
      {props.count === undefined ? null : (
        <span className="font-normal text-xs tabular-nums">{props.count}</span>
      )}
    </Toggle>
  );
}

function SampleThread(props: { readonly slug: SampleThreadSlug; readonly file: SampleThreadFile }) {
  const { slug, file } = props;
  const gt = useGT();
  const projection: OrchestrationV2ThreadProjection = file.projection;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const subagentCount = sampleSubagents(projection).length;
  const panels = SAMPLE_THREAD_PANELS[slug];
  const [panel, setPanel] = useState(() => initialPanel(slug, subagentCount));
  const [openChildId, setOpenChildId] = useState<ThreadId | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [versions] = useState(sampleDemoVersions);
  const [layout, setLayout] = useState<DemoLayout>(SAMPLE_DEMO_LAYOUT);

  const show = (surface: RightPanelSurface) =>
    setPanel((current) => ({
      open: true,
      surfaces: current.surfaces.some((candidate) => candidate.id === surface.id)
        ? current.surfaces
        : [...current.surfaces, surface],
      activeId: surface.id,
    }));
  const toggle = (surface: RightPanelSurface, showing: boolean) =>
    showing ? setPanel((current) => ({ ...current, open: false })) : show(surface);
  const close = (closing: ReadonlyArray<RightPanelSurface>) =>
    setPanel((current) => {
      const ids = new Set(closing.map((surface) => surface.id));
      const surfaces = current.surfaces.filter((surface) => !ids.has(surface.id));
      const activeId =
        current.activeId !== null && !ids.has(current.activeId)
          ? current.activeId
          : (surfaces.at(-1)?.id ?? null);
      return { open: current.open && surfaces.length > 0, surfaces, activeId };
    });
  const openChild = (threadId: ThreadId | null) => {
    setOpenChildId(threadId);
    show(SUBAGENTS_SURFACE);
  };

  const active = panel.surfaces.find((surface) => surface.id === panel.activeId) ?? null;
  const previewSessions: Record<string, PreviewSessionSnapshot> = {};
  for (const version of versions) {
    previewSessions[version.id] = {
      threadId: projection.thread.id,
      tabId: version.id,
      navStatus: {
        _tag: "Success",
        url: `autumn-launch/${version.agent.toLowerCase()}-v${version.seq}.html`,
        title: `${version.title ?? ""} v${version.seq}`,
      },
      canGoBack: false,
      canGoForward: false,
      updatedAt: version.submittedAt,
    };
  }
  const demoShowing =
    panel.open && (active?.kind === "demo" || (active?.kind === "preview" && panels.demo));
  const subagentsShowing = panel.open && active?.kind === "subagents";
  const fileShowing = panel.open && active?.kind === "file";
  const title = projection.thread.title;

  const panelContent = (() => {
    if (active === null) return null;
    switch (active.kind) {
      case "demo":
        return (
          <SampleDemoPanel
            versions={versions}
            layout={layout}
            onLayoutChange={setLayout}
            libraryOpen={libraryOpen}
            visible={panel.open}
            onOpen={(versionId) => show(previewSurface(versionId))}
          />
        );
      case "preview": {
        const version = versions.find((candidate) => candidate.id === active.resourceId);
        return version === undefined ? null : (
          <SampleDemoPreview version={version} onBackToSlots={() => show(DEMO_SURFACE)} />
        );
      }
      case "subagents":
        return (
          <SampleSubagentsPanel
            projection={projection}
            childThreads={file.children}
            openThreadId={openChildId}
            onOpen={setOpenChildId}
          />
        );
      case "file":
        return <SampleFilePreview relativePath={active.relativePath} />;
      default:
        return null;
    }
  })();

  const sheet = useRightPanelSheetLayout();
  const animation = usePanelAnimationSettings();
  const hidePanel = () => setPanel((current) => ({ ...current, open: false }));
  const tabs =
    panel.open && active !== null ? (
      <RightPanelTabs
        mode={sheet ? "sheet" : "inline"}
        layoutControls={
          sheet ? (
            <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={hidePanel}>
              <XIcon />
            </Button>
          ) : null
        }
        open={panel.open}
        keybindings={keybindings}
        getShortcutContext={getShortcutContext}
        widthStorageKey="vibeboss:sample-panel-width"
        defaultWidth={typeof window === "undefined" ? 560 : Math.floor(window.innerWidth * 0.42)}
        tabRowEnd={
          active.kind === "demo" ? (
            <DemoVersionsToggle
              count={versions.length}
              open={libraryOpen}
              unseen={false}
              onToggle={() => setLibraryOpen((value) => !value)}
            />
          ) : null
        }
        surfaces={panel.surfaces}
        environmentId={null}
        activeSurfaceId={panel.activeId}
        pendingSurfaceIds={EMPTY_PENDING_SURFACES}
        previewSessions={previewSessions}
        desktopByTabId={EMPTY_PREVIEW_DESKTOP_STATE}
        terminalLabelsById={EMPTY_TERMINAL_LABELS}
        onActivate={show}
        onCloseSurface={(surface) => close([surface])}
        onCloseSelectedSurfaces={close}
        onCloseOtherSurfaces={(surface) =>
          close(panel.surfaces.filter((candidate) => candidate.id !== surface.id))
        }
        onCloseSurfacesToRight={(surface) =>
          close(
            panel.surfaces.slice(
              panel.surfaces.findIndex((candidate) => candidate.id === surface.id) + 1,
            ),
          )
        }
        onCloseAllSurfaces={() => close(panel.surfaces)}
        onCopyFilePath={ignore}
        onAddBrowser={ignore}
        onAddBrowserInProfile={ignore}
        onAddTerminal={ignore}
        onAddDiff={ignore}
        onAddFiles={ignore}
        onAddPullRequest={ignore}
        onAddPullRequests={ignore}
        onAddDevice={ignore}
        browserAvailable={false}
        terminalAvailable={false}
        diffAvailable={false}
        filesAvailable={false}
        pullRequestAvailable={false}
        pullRequestsAvailable={false}
        deviceAvailable={false}
      >
        {panelContent}
      </RightPanelTabs>
    ) : null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="relative flex min-h-0 flex-1">
        <div
          data-chat-canvas
          // Real file links open through a live thread's panel store; samples have no thread, so the
          // reply's link to the bundled file opens the sample's own file tab instead.
          onClickCapture={(event) => {
            const href =
              event.target instanceof Element
                ? event.target.closest("a")?.getAttribute("href")
                : null;
            if (panels.file === null || !href || decodeURIComponent(href) !== panels.file) return;
            event.preventDefault();
            event.stopPropagation();
            show(fileSurface(panels.file));
          }}
          className="flex min-h-0 min-w-0 flex-1 flex-col [--chat-lane-inset-end:0px] [--chat-lane-inset-start:0px] [--chat-timeline-gutter:0px]"
        >
          <WorkspacePageHeader electron={isElectron} className="relative bg-background">
            <WorkspaceBreadcrumb ariaLabel={gt`Thread breadcrumb`} className="flex-1">
              <WorkspaceBreadcrumbItem className="shrink">
                <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-muted-foreground">
                  <FolderIcon className="size-3.5 shrink-0" />
                  <WorkspaceBreadcrumbText>{gt`Sample project`}</WorkspaceBreadcrumbText>
                </span>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
                <h1 className="min-w-0 truncate" dir={textDirection(title)}>
                  <WorkspaceBreadcrumbText>{title}</WorkspaceBreadcrumbText>
                </h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            <div className="flex shrink-0 items-center gap-0.5">
              {subagentCount > 0 ? (
                <HeaderToggle
                  pressed={subagentsShowing}
                  onToggle={() => toggle(SUBAGENTS_SURFACE, subagentsShowing)}
                  icon={<BotIcon />}
                  label={gt`Subagents`}
                  count={subagentCount}
                />
              ) : null}
              {panels.demo ? (
                <HeaderToggle
                  pressed={demoShowing}
                  onToggle={() => toggle(DEMO_SURFACE, demoShowing)}
                  icon={<LayoutGridIcon />}
                  label={gt`Demo`}
                  count={3}
                />
              ) : null}
              {panels.file !== null ? (
                <HeaderToggle
                  pressed={fileShowing}
                  onToggle={() => toggle(fileSurface(panels.file ?? ""), fileShowing)}
                  icon={<FilesIcon />}
                  label={gt`Files`}
                />
              ) : null}
            </div>
          </WorkspacePageHeader>
          <SampleReadOnlyTimeline
            threadKey={`sample-${slug}`}
            projection={projection}
            turnItemSource={SAMPLE_TURN_ITEM_SOURCE}
            onOpenThread={openChild}
            footer={<SampleReadOnlyComposer />}
          />
        </div>
        {sheet && tabs ? (
          <RightPanelSheet
            open
            animationDurationMs={animation.active ? animation.durationMs : 0}
            onClose={hidePanel}
          >
            {tabs}
          </RightPanelSheet>
        ) : (
          tabs
        )}
      </div>
    </SidebarInset>
  );
}

/** One of the sidebar's sample threads, bundled with the app and read-only. */
export function VibeBossSampleThreadPage(props: { readonly slug: SampleThreadSlug }) {
  const gt = useGT();
  const result = useAtomValue(sampleThreadAtom(props.slug));
  if (AsyncResult.isSuccess(result)) {
    return <SampleThread key={props.slug} slug={props.slug} file={result.value} />;
  }
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="relative bg-background">
        <WorkspaceBreadcrumb ariaLabel={gt`Thread breadcrumb`}>
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">{SAMPLE_THREAD_TITLES[props.slug]}</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        {AsyncResult.isFailure(result) ? (
          gt`This sample could not be loaded.`
        ) : (
          <Spinner size="sm" />
        )}
      </div>
    </SidebarInset>
  );
}
