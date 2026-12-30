import { AnimateIcon } from "@animate-ui/react/icons";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { cn } from "../../lib/utils";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { ChartNoAxesColumnIcon } from "../animate-ui/icons/chart-no-axes-column";
import { CircleAlertIcon } from "../animate-ui/icons/circle-alert";
import { RouteIcon } from "../animate-ui/icons/route";
import { SettingsIcon } from "../animate-ui/icons/settings";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { useVibeBossNavItems } from "../sidebar/SidebarChrome";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";

function RailItem({
  icon,
  label,
  active,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <AnimateIcon animateOnHover asChild>
      <li>
        <SharedTooltipTrigger
          label={label}
          side="right"
          render={
            <button
              type="button"
              aria-label={label}
              aria-current={active ? "page" : undefined}
              onClick={onClick}
              className="grid size-8 cursor-pointer place-items-center rounded-lg text-(--sidebar-icon-color) hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden aria-[current=page]:bg-foreground/8 aria-[current=page]:text-foreground [&>svg]:size-4.5 [&>svg]:overflow-visible"
            />
          }
        >
          {icon}
        </SharedTooltipTrigger>
      </li>
    </AnimateIcon>
  );
}

export function VibeBossRail() {
  const { isMobile } = useSidebarMobile();
  return isMobile ? null : <DesktopRail />;
}

function DesktopRail() {
  const gt = useGT();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const items = useVibeBossNavItems();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();

  return (
    <nav
      data-vibeboss-rail=""
      aria-label={gt`Navigation`}
      className={cn(
        "relative z-20 flex h-dvh w-[48px] shrink-0 flex-col bg-sidebar surface-grain pt-(--workspace-topbar-height) dark:[html:not([data-theme-id])_&]:bg-background",
        "after:absolute after:top-[var(--workspace-topbar-height)] after:right-0 after:bottom-0 after:w-px after:bg-sidebar-border",
        // The sidebar and its restore handle are fixed to the window, outside the flex flow.
        "[&~[data-slot=sidebar]_[data-app-sidebar]]:ml-[48px] [&~[data-slot=sidebar-restore-edge]]:ml-[48px]",
        // The toggle stays in window coordinates, including the macOS traffic-light inset.
        "[&~*]:[--workspace-titlebar-content-left:max(18px,calc(var(--workspace-controls-left)+var(--workspace-titlebar-control-size)+var(--workspace-titlebar-control-gap)-48px))]",
      )}
    >
      <div className="sidebar-stage-backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-20 bg-brand-band" />
      <div className="scrollbar-none flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto py-2">
        <ul className="flex flex-col items-center gap-1">
          {items.map(({ to, label, icon }) => (
            <RailItem
              key={to}
              label={label}
              icon={icon}
              active={pathname === to || (to === "/agents" && pathname === "/rules")}
              onClick={() => void navigate({ to })}
            />
          ))}
        </ul>
        <ul className="mt-auto flex flex-col items-center gap-1">
          {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (
            <RailItem
              icon={<RouteIcon />}
              label={gt`Pull requests`}
              active={pathname === "/pull-requests"}
              onClick={() =>
                void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() })
              }
            />
          ) : null}
          {issuesSupported && !hiddenEntries.includes("issues") ? (
            <RailItem
              icon={<CircleAlertIcon />}
              label={gt({ context: "sidebar link to the list of issues" })`Issues`}
              active={pathname === "/issues"}
              onClick={() => void navigate({ to: "/issues", search: readIssueListPreferences() })}
            />
          ) : null}
          {!hiddenEntries.includes("usage") ? (
            <RailItem
              icon={<ChartNoAxesColumnIcon />}
              label={gt`Usage`}
              active={pathname === "/usage"}
              onClick={() => void navigate({ to: "/usage" })}
            />
          ) : null}
          <RailItem
            icon={<SettingsIcon />}
            label={gt`Settings`}
            active={pathname.startsWith("/settings") && pathname !== "/settings/scheduled-tasks"}
            onClick={() => void navigate({ to: "/settings" })}
          />
        </ul>
      </div>
    </nav>
  );
}
