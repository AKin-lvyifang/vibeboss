import { AnimateIcon } from "@animate-ui/react/icons";
import { useAtomValue } from "@effect/atom-react";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon, GiftIcon } from "lucide-react";
import { memo, type ReactNode } from "react";
import { observeResize } from "~/lib/observeResize";
import { VIBEBOSS_RAIL, VIBEBOSS_WRAPPED } from "~/vibeboss";
import fanggeHalfUrl from "../../assets/vibeboss-fangge-half.webp";
import { isHomeDraftOpen } from "../../homeDraft";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useWrappedUnopened } from "../../state/wrappedNotice";
import { VIBEBOSS_SIDEBAR_APP_UPDATES_ONLY } from "../../vibeboss";
import { useMascotLift, useMascotSide, useSplashImage } from "../../vibebossAppearance";
import { BotIcon } from "../animate-ui/icons/bot";
import { CalendarClockIcon } from "../animate-ui/icons/calendar-clock";
import { ChartNoAxesColumnIcon } from "../animate-ui/icons/chart-no-axes-column";
import { CircleAlertIcon } from "../animate-ui/icons/circle-alert";
import { LibraryIcon } from "../animate-ui/icons/library";
import { RouteIcon } from "../animate-ui/icons/route";
import { SettingsIcon } from "../animate-ui/icons/settings";
import { SunIcon } from "../animate-ui/icons/sun";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import {
  resolveEnvironmentIdentificationPillLabel,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "../ui/sidebar";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const [mascotSide] = useMascotSide();
  const [mascotLift] = useMascotLift();
  // The image uploaded in Settings → Appearance replaces the built-in figure here too.
  const [splashImage] = useSplashImage();
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      {/* VibeBoss: the mascot band replaces T3's environment stage backdrop. */}
      <div
        aria-hidden="true"
        className="sidebar-stage-backdrop pointer-events-none absolute inset-x-0 top-0 z-0 h-20 select-none overflow-hidden bg-linear-to-r from-brand-band via-brand-band-soft to-transparent"
      >
        <div
          className={cn(
            "absolute inset-0",
            mascotSide === "right" &&
              "md:[mask-image:linear-gradient(to_right,#0002_calc(var(--workspace-titlebar-content-left)_+_4rem),black_calc(var(--workspace-titlebar-content-left)_+_5rem))]",
          )}
        >
          <img
            src={splashImage ?? fanggeHalfUrl}
            alt=""
            draggable={false}
            className={cn(
              "absolute",
              // An upload can have any shape: fix its width and crop what a short image lacks in height.
              splashImage === null ? "h-20 w-auto" : "h-auto min-h-20 w-24 object-cover object-top",
              mascotSide === "right" ? "right-2 opacity-90" : "left-0 opacity-40",
            )}
            style={{ top: -mascotLift }}
          />
        </div>
      </div>
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant="ghost"
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      {/* No z-index here: the title must share a stacking context with the mascot to blend with it. */}
      <div className="relative flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 overflow-hidden py-0.5">
        <div className="flex shrink-0 items-center gap-1">
          <SidebarBrand onBackdrop={false} />
          {isElectron ? (
            <div className="hidden items-center md:flex">
              <HistoryNavigationButton direction="back" onBackdrop={false} />
              <HistoryNavigationButton direction="forward" onBackdrop={false} />
            </div>
          ) : null}
        </div>
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex gap-1">
        <SidebarBrandMark onBackdrop={false} />
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-sm"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarBrand({ onBackdrop }: { onBackdrop: boolean }) {
  const gt = useGT();
  const router = useRouter();
  return (
    <Link
      aria-label={gt`VibeBoss home`}
      className={cn(
        "relative ml-[var(--workspace-titlebar-content-left)] hidden h-7 w-fit min-w-0 shrink-0 items-center overflow-hidden rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset md:flex",
        onBackdrop ? "text-white" : "text-foreground",
      )}
      onClick={(event) => {
        // Modified clicks open another tab or window.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        // Home would replace itself with this same draft, leaving a duplicate Back stop.
        if (isHomeDraftOpen(router)) event.preventDefault();
      }}
      to="/"
    >
      <SidebarBrandMark onBackdrop={onBackdrop} />
    </Link>
  );
}

function SidebarBrandMark({ onBackdrop: _onBackdrop }: { onBackdrop: boolean }) {
  return (
    // White under "difference" blending inverts whatever is behind it, pixel by pixel:
    // dark over the light band, light over the mascot's sunglasses or a dark theme.
    <span className="truncate font-semibold text-sm tracking-tight text-white mix-blend-difference">
      {"VibeBoss"}
    </span>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <AnimateIcon animateOnHover asChild>
      <SidebarMenuItem className="min-w-0 *:max-w-full">
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
              {icon}
            </SidebarMenuButton>
          }
          label={label}
        />
      </SidebarMenuItem>
    </AnimateIcon>
  );
}

type VibeBossNavTarget =
  | "/settings/scheduled-tasks"
  | "/usage"
  | "/agents"
  | "/knowledge"
  | "/today";

export function useVibeBossNavItems() {
  const gt = useGT();
  const items: ReadonlyArray<{ to: VibeBossNavTarget; label: string; icon: ReactNode }> = [
    { to: "/today", label: gt`Today`, icon: <SunIcon /> },
    { to: "/settings/scheduled-tasks", label: gt`Scheduled tasks`, icon: <CalendarClockIcon /> },
    { to: "/agents", label: gt`Roles & rules`, icon: <BotIcon /> },
    { to: "/knowledge", label: gt`Knowledge`, icon: <LibraryIcon /> },
  ];
  return items;
}

/** VibeBoss destinations as labelled rows under the search box, like a desktop app's nav. */
export const SidebarVibeBossNav = memo(function SidebarVibeBossNav() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const pathname = useLocation({ select: (location) => location.pathname });
  const items = useVibeBossNavItems();
  if (VIBEBOSS_RAIL && !isMobile) return null;
  return (
    <SidebarMenu className="mt-1 not-pointer-fine:mt-3">
      {items.map(({ to, label, icon }) => (
        <AnimateIcon key={to} animateOnHover asChild>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={pathname === to || (to === "/agents" && pathname === "/rules")}
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                void navigate({ to });
              }}
            >
              {icon}
              <span>{label}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </AnimateIcon>
      ))}
    </SidebarMenu>
  );
});

const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname),
  });
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const isWrappedUnopened = useWrappedUnopened();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const handlePullRequestsClick = () => {
    closeMobileSidebar();
    void navigate({
      to: "/pull-requests",
      search: readPullRequestListPreferences(),
    });
  };
  const handleIssuesClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/issues", search: readIssueListPreferences() });
  };
  const handleSettingsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings" });
  };

  const handleWrappedClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/wrapped" });
  };

  const handleBackClick = () => {
    closeMobileSidebar();
    void navigateToMainApp();
  };

  return (
    // Keep room for undo and updates at the minimum sidebar width.
    <SidebarMenu className="flex-row items-center @max-[14.5rem]:has-[[data-host-pressure]]:[&_[data-size=icon]]:max-w-6">
      {isOnUtilityPage ? (
        <SidebarMenuItem className="min-w-0 flex-1">
          <SidebarMenuButton onClick={handleBackClick}>
            <ArrowLeftIcon />
            <span>
              <T>Back</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : VIBEBOSS_RAIL && !isMobile ? null : (
        <>
          <SidebarUtilityItem
            icon={
              <>
                <SettingsIcon />
                {hasMcpFailures ? (
                  <span
                    aria-hidden
                    className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
                  />
                ) : null}
              </>
            }
            label={gt`Settings`}
            onClick={handleSettingsClick}
          />
          {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (
            <SidebarUtilityItem
              icon={<RouteIcon />}
              label={gt`Pull requests`}
              onClick={handlePullRequestsClick}
            />
          ) : null}
          {issuesSupported && !hiddenEntries.includes("issues") ? (
            <SidebarUtilityItem
              icon={<CircleAlertIcon />}
              label={gt({ context: "sidebar link to the list of issues" })`Issues`}
              onClick={handleIssuesClick}
            />
          ) : null}
          {!hiddenEntries.includes("usage") ? (
            <SidebarUtilityItem
              icon={<ChartNoAxesColumnIcon />}
              label={gt`Usage`}
              onClick={() => {
                closeMobileSidebar();
                void navigate({ to: "/usage" });
              }}
            />
          ) : null}
          {VIBEBOSS_WRAPPED ? (
            <SidebarUtilityItem
              icon={
                <>
                  <GiftIcon />
                  {isWrappedUnopened ? (
                    <span
                      aria-hidden
                      className="absolute right-1 top-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
                    />
                  ) : null}
                </>
              }
              label={gt`Wrapped 2026`}
              onClick={handleWrappedClick}
            />
          ) : null}
        </>
      )}
      <SidebarThreadUndoNotice />
      <SidebarHostPressureWarning />
      {VIBEBOSS_RAIL && !isMobile ? null : <SidebarUpdatePill />}
    </SidebarMenu>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  isElectron,
}: {
  isElectron: boolean;
}) {
  return (
    <SidebarFooter className="@container">
      {/* Half the footer's gap: the icon buttons below already have space above their icons. */}
      <div className="-mb-1 flex flex-col gap-2 empty:hidden">
        {VIBEBOSS_SIDEBAR_APP_UPDATES_ONLY ? null : <SidebarProviderUpdatePill />}
        <SidebarUpdateArchitectureWarning />
      </div>
      <div className={cn(isElectron && "drag-region")}>
        <SidebarUtilityMenu />
      </div>
    </SidebarFooter>
  );
});
