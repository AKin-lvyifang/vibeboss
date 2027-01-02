import { AnimateIcon, useAnimateIconContext } from "@animate-ui/react/icons";
import { Popover as PopoverPrimitive } from "@animate-ui/react/primitives/base-ui/popover";
import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { EyeIcon, EyeOffIcon, PanelLeftIcon } from "lucide-react";
import { motion } from "motion/react";
import { useState, type ReactNode } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";
import { useViewportSize } from "../../hooks/useViewportSize";
import { cn } from "../../lib/utils";
import { desktopUpdateStateAtom } from "../../state/desktopUpdate";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { BotIcon } from "../animate-ui/icons/bot";
import { CalendarClockIcon } from "../animate-ui/icons/calendar-clock";
import { LibraryIcon } from "../animate-ui/icons/library";
import { MessageSquareCodeIcon } from "../animate-ui/icons/message-square-code";
import { SunIcon } from "../animate-ui/icons/sun";
import { WaypointsIcon } from "../animate-ui/icons/waypoints";
import { ChartNoAxesColumnIcon } from "../animate-ui/icons/chart-no-axes-column";
import { CircleAlertIcon } from "../animate-ui/icons/circle-alert";
import { EllipsisIcon } from "../animate-ui/icons/ellipsis";
import { RouteIcon } from "../animate-ui/icons/route";
import { SettingsIcon } from "../animate-ui/icons/settings";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";

import { SidebarUpdatePill } from "../sidebar/SidebarUpdatePill";
import { OpenPopupRegistration } from "../ui/open-popups";
import { Popover, PopoverTrigger } from "../ui/popover";
import { usePortalContainer } from "../ui/portal-container";
import { SidebarMenuButton, SidebarMenuItem, useSidebar, useSidebarMobile } from "../ui/sidebar";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { usePluginNavigation } from "./plugins/PluginNavigation";
import styles from "./VibeBossRail.module.css";
import { SuperAgentEntryBadge } from "./superAgent/SuperAgentWaitingCount";
import { VibeBossAvatar } from "./VibeBossAvatar";
import { hasLocalAccount, useOpenVibeBossAccount, useVibeBossAccount } from "./useVibeBossAccount";
import { VibeBossRailTip } from "./VibeBossRailTip";

/** A product name, the same in every language. */
const SUPER_AGENT_NAME = "Super Agent";

type VibeBossNavTarget =
  | "/super-agent"
  | "/settings/scheduled-tasks"
  | "/usage"
  | "/agents"
  | "/knowledge"
  | "/community"
  | "/today";

const isEnvironmentId = Schema.is(EnvironmentId);

export function useVibeBossNavItems() {
  const gt = useGT();
  const navigate = useNavigate();
  const target = useLocation({
    select: ({ pathname, search }) =>
      pathname === "/settings/capabilities" || pathname === "/community"
        ? search.environmentId
        : undefined,
  });
  const items: ReadonlyArray<{
    to: VibeBossNavTarget;
    label: string;
    icon: ReactNode;
    badge?: ReactNode;
  }> = [
    {
      to: "/super-agent",
      label: SUPER_AGENT_NAME,
      icon: <WaypointsIcon />,
      badge: <SuperAgentEntryBadge />,
    },
    { to: "/today", label: gt`Today`, icon: <SunIcon /> },
    { to: "/settings/scheduled-tasks", label: gt`Scheduled tasks`, icon: <CalendarClockIcon /> },
    { to: "/agents", label: gt`Roles & rules`, icon: <BotIcon /> },
    { to: "/knowledge", label: gt`Knowledge`, icon: <LibraryIcon /> },
    { to: "/community", label: gt`Developer community`, icon: <MessageSquareCodeIcon /> },
  ];
  return items.map((item) => ({
    ...item,
    open: () =>
      item.to === "/community" && isEnvironmentId(target)
        ? void navigate({ to: item.to, search: { environmentId: target } })
        : void navigate({ to: item.to }),
  }));
}

const HiddenRailPages = Schema.Array(Schema.String);
const NO_HIDDEN_PAGES: typeof HiddenRailPages.Type = [];

interface RailEntry {
  to: string;
  active?: boolean;
  label: string;
  icon: ReactNode;
  badge?: ReactNode;
  open: () => void;
  visible: boolean;
  toggle: () => void;
}

interface RailPlugin {
  id: string;
  name: string;
  icon: ReactNode;
  active: boolean;
  open: () => void;
}

function PluginIcon({ children }: { children: ReactNode }) {
  const { controls } = useAnimateIconContext();
  return (
    <motion.span
      className="grid size-4.5 place-items-center in-data-rail-menu:size-4 [&>*]:size-full [&>img]:object-contain"
      initial="initial"
      animate={controls ?? "initial"}
      variants={{
        initial: { y: 0 },
        animate: { y: [0, -2, 0], transition: { duration: 0.42, ease: "easeInOut" } },
      }}
    >
      {children}
    </motion.span>
  );
}

function visibility<T extends string>(
  key: T,
  hidden: readonly T[],
  setHidden: (update: (current: readonly T[]) => readonly T[]) => void,
) {
  return {
    visible: !hidden.includes(key),
    toggle: () =>
      setHidden((current) =>
        current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
      ),
  };
}

const railButton =
  "relative grid size-8 cursor-pointer place-items-center rounded-lg text-(--sidebar-icon-color) hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden aria-[current=page]:bg-foreground/8 aria-[current=page]:text-foreground [&>svg]:size-4.5 [&>svg]:overflow-visible";

export function VibeBossRailToggle() {
  const gt = useGT();
  const { open, toggleSidebar } = useSidebar();
  const label = gt`Toggle thread sidebar`;
  return (
    <Tooltip>
      <TooltipTrigger
        delay={0}
        render={
          <button
            type="button"
            data-sidebar="trigger"
            data-slot="sidebar-trigger"
            aria-label={label}
            aria-pressed={open}
            onClick={toggleSidebar}
            className={cn(railButton, "pointer-events-auto -left-0.5 [-webkit-app-region:no-drag]")}
          />
        }
      >
        <PanelLeftIcon />
      </TooltipTrigger>
      <VibeBossRailTip>{label}</VibeBossRailTip>
    </Tooltip>
  );
}

function RailItem({
  icon,
  badge,
  label,
  active,
  onClick,
}: {
  icon: ReactNode;
  badge?: ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <AnimateIcon animateOnHover asChild>
      <li>
        <Tooltip>
          <TooltipTrigger
            delay={0}
            render={
              <button
                type="button"
                aria-label={label}
                aria-current={active ? "page" : undefined}
                onClick={onClick}
                className={railButton}
              />
            }
          >
            {icon}
            {badge ? (
              <span className="absolute -top-px -right-[3px] flex has-data-[slot=unread-dot]:top-1 has-data-[slot=unread-dot]:right-1">
                {badge}
              </span>
            ) : null}
          </TooltipTrigger>
          <VibeBossRailTip>{label}</VibeBossRailTip>
        </Tooltip>
      </li>
    </AnimateIcon>
  );
}

function LoginArrow() {
  const { controls } = useAnimateIconContext();
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <motion.path
        d="m10 17 5-5-5-5M15 12H3"
        initial="initial"
        animate={controls ?? "initial"}
        variants={{
          initial: { x: 0 },
          animate: { x: [0, 2.5, 0], transition: { duration: 0.42, ease: "easeInOut" } },
        }}
      />
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
    </svg>
  );
}

export function VibeBossAccountItem() {
  const gt = useGT();
  const account = useVibeBossAccount();
  const open = useOpenVibeBossAccount();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  if (!hasLocalAccount()) return null;
  const checking =
    !account ||
    account.state === "pending" ||
    (account.state === "unknown" && !account.profile) ||
    (account.state === "signed-out" && (account.refreshing || account.problem === "storage"));
  const signedOut = !checking && account.state === "signed-out";
  const profile = checking || signedOut ? undefined : account.profile;
  const label = checking
    ? gt`VibeBoss account`
    : signedOut
      ? gt`Sign in to VibeBoss`
      : profile?.nickname
        ? gt`VibeBoss account · ${{ nickname: profile.nickname }}`
        : gt`VibeBoss account · Signed in`;
  return (
    <RailItem
      icon={signedOut ? <LoginArrow /> : <VibeBossAvatar rail {...profile} />}
      label={label}
      active={false}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        open();
      }}
    />
  );
}

function RailMenuGroup({ entries, close }: { entries: RailEntry[]; close: () => void }) {
  const gt = useGT();
  return entries.map(({ to, label, icon, visible, open, toggle }) => (
    <AnimateIcon key={to} animateOnHover asChild>
      <div className="flex shrink-0 items-center hover:bg-accent has-focus-visible:bg-accent">
        <button
          type="button"
          className="flex h-8.5 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2.5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:overflow-visible"
          onClick={() => {
            close();
            open();
          }}
        >
          {icon}
          <span className="truncate">{label}</span>
        </button>
        <button
          type="button"
          className="grid size-8.5 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden aria-[checked=false]:opacity-55"
          role="switch"
          aria-label={gt`Show ${{ label }} in the navigation rail`}
          aria-checked={visible}
          onClick={toggle}
        >
          {visible ? <EyeIcon className="size-4" /> : <EyeOffIcon className="size-4" />}
        </button>
      </div>
    </AnimateIcon>
  ));
}

function RailMenu({
  mobile = false,
  pages,
  plugins,
  tools,
}: {
  mobile?: boolean;
  pages: RailEntry[];
  plugins: RailEntry[];
  tools: RailEntry[];
}) {
  const gt = useGT();
  // Hiding a page moves More. Keep the eye switches under the pointer until dismissal.
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const open = anchor !== null;
  const label = gt`More`;
  const close = () => setAnchor(null);
  return (
    <li>
      <Popover
        open={open}
        onOpenChange={(next, details) =>
          setAnchor(next ? (details.trigger?.getBoundingClientRect() ?? null) : null)
        }
      >
        <AnimateIcon animateOnHover asChild>
          {mobile ? (
            <PopoverTrigger render={<SidebarMenuButton />}>
              <EllipsisIcon />
              <span>{label}</span>
            </PopoverTrigger>
          ) : (
            <div>
              <Tooltip disabled={open}>
                <TooltipTrigger
                  delay={0}
                  render={
                    <PopoverTrigger
                      render={<button type="button" className={railButton} aria-label={label} />}
                    />
                  }
                >
                  <EllipsisIcon />
                </TooltipTrigger>
                <VibeBossRailTip>{label}</VibeBossRailTip>
              </Tooltip>
            </div>
          )}
        </AnimateIcon>
        <PopoverPrimitive.Portal container={usePortalContainer()}>
          <OpenPopupRegistration />
          <PopoverPrimitive.Positioner
            {...(anchor ? { anchor: { getBoundingClientRect: () => anchor } } : {})}
            side={mobile ? "bottom" : "right"}
            align="start"
            sideOffset={8}
            collisionPadding={12}
            className="z-[130]"
          >
            <PopoverPrimitive.Popup
              data-rail-menu=""
              aria-label={label}
              initialFocus={false}
              className={cn(
                styles.menu,
                "flex max-h-[min(520px,var(--available-height))] w-[212px] flex-col gap-0.5 overflow-y-auto rounded-xl border bg-popover p-1.5 text-sm text-foreground outline-hidden [-webkit-app-region:no-drag]",
              )}
            >
              <RailMenuGroup entries={pages} close={close} />
              {plugins.length > 0 ? (
                <>
                  {pages.length > 0 && <hr className="mx-1 my-1.25 shrink-0" />}
                  <RailMenuGroup entries={plugins} close={close} />
                </>
              ) : null}
              {tools.length > 0 ? <hr className="mx-1 my-1.25 shrink-0" /> : null}
              <RailMenuGroup entries={tools} close={close} />
            </PopoverPrimitive.Popup>
          </PopoverPrimitive.Positioner>
        </PopoverPrimitive.Portal>
      </Popover>
    </li>
  );
}

function usePluginEntries(plugins: readonly RailPlugin[]) {
  const [hiddenPages, setHiddenPages] = useLocalStorage(
    "vibeboss:hidden-rail-pages",
    NO_HIDDEN_PAGES,
    HiddenRailPages,
  );
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const entries = plugins.map(({ id, name, icon, active, open }) => ({
    to: `plugin:${id}`,
    label: name,
    icon: <PluginIcon>{icon}</PluginIcon>,
    active,
    open: () => {
      if (isMobile) setOpenMobile(false);
      open();
    },
    ...visibility(`plugin:${id}`, hiddenPages, setHiddenPages),
  }));
  return { entries, hiddenPages, setHiddenPages };
}

export function MobilePluginNav() {
  const { plugins } = usePluginNavigation();
  const { entries } = usePluginEntries(plugins);
  if (!entries.length) return null;
  return (
    <>
      {entries
        .filter((entry) => entry.visible)
        .map(({ to, open, active, icon, label }) => (
          <AnimateIcon key={to} animateOnHover asChild>
            <SidebarMenuItem>
              <SidebarMenuButton isActive={active} onClick={open}>
                {icon}
                <span>{label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </AnimateIcon>
        ))}
      <RailMenu mobile pages={[]} plugins={entries} tools={[]} />
    </>
  );
}

export function VibeBossRail() {
  const { isMobile } = useSidebarMobile();
  const navigation = usePluginNavigation();
  return (
    <>
      {isMobile ? null : <DesktopRail plugins={navigation.plugins} />}
      {navigation.jobs}
    </>
  );
}

function DesktopRail({ plugins }: { plugins: readonly RailPlugin[] }) {
  const gt = useGT();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const items = useVibeBossNavItems();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const hasUpdater = useAtomValue(
    desktopUpdateStateAtom,
    (result) => result._tag === "Success" && result.value !== null,
  );
  const fontSize = useClientSettings((settings) => settings.fontSizeInterface);
  const [hiddenEntries, setHiddenEntries] = useHiddenNavigationEntries();
  const { entries: pluginEntries, hiddenPages, setHiddenPages } = usePluginEntries(plugins);
  const { height } = useViewportSize();
  const pages = items.map((item) => {
    const entry = { ...item, ...visibility(item.to, hiddenPages, setHiddenPages) };
    // The Super Agent always stays on the rail.
    return item.to === "/super-agent" ? { ...entry, visible: true } : entry;
  });
  const tools: RailEntry[] = [];
  if (pullRequestsSupported) {
    tools.push({
      to: "/pull-requests",
      label: gt({ context: "navigation rail" })`Pull requests`,
      icon: <RouteIcon />,
      open: () => void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() }),
      ...visibility("pullRequests", hiddenEntries, setHiddenEntries),
    });
  }
  if (issuesSupported) {
    tools.push({
      to: "/issues",
      label: gt({ context: "navigation rail" })`Issues`,
      icon: <CircleAlertIcon />,
      open: () => void navigate({ to: "/issues", search: readIssueListPreferences() }),
      ...visibility("issues", hiddenEntries, setHiddenEntries),
    });
  }
  tools.push({
    to: "/usage",
    label: gt`Usage`,
    icon: <ChartNoAxesColumnIcon />,
    open: () => void navigate({ to: "/usage" }),
    ...visibility("usage", hiddenEntries, setHiddenEntries),
  });

  // The title bar is fixed in pixels. Buttons and gaps scale with the interface font.
  const available =
    ((height - 52) * 16) / fontSize -
    24 -
    64 -
    (hasUpdater ? 36 : 0) -
    (hasLocalAccount() ? 36 : 0);
  const slots = Math.max(0, Math.floor(available / 36));
  const visibleTools = tools.filter((item) => item.visible).slice(0, slots);
  const visiblePages = pages.filter((item) => item.visible).slice(0, slots - visibleTools.length);
  // The plugin separator has 8px on each side instead of the usual 4px gap.
  const pluginSlots = Math.max(
    0,
    Math.floor((available - 13) / 36) - visibleTools.length - visiblePages.length,
  );
  const visiblePlugins = pluginEntries.filter((item) => item.visible).slice(0, pluginSlots);
  const renderItem = ({ to, label, icon, badge, open, active }: RailEntry) => (
    <RailItem
      key={to}
      label={label}
      icon={icon}
      badge={badge}
      active={active ?? (pathname === to || (to === "/agents" && pathname === "/rules"))}
      onClick={open}
    />
  );

  return (
    <nav
      data-vibeboss-rail=""
      aria-label={gt`Navigation rail`}
      className={cn(
        "relative z-20 flex h-dvh w-[48px] shrink-0 flex-col items-center gap-2 bg-sidebar surface-grain pt-(--workspace-topbar-height) pb-2 dark:[html:not([data-theme-id])_&]:bg-background",
        "after:absolute after:top-[var(--workspace-topbar-height)] after:right-0 after:bottom-0 after:w-px after:bg-sidebar-border",
        // The sidebar and its restore handle are fixed to the window, outside the flex flow.
        "[&~[data-slot=sidebar]_[data-app-sidebar]]:ml-[48px] [&~[data-slot=sidebar-restore-edge]]:ml-[48px]",
        // The toggle stays in window coordinates, including the macOS traffic-light inset.
        "[&~*]:[--workspace-titlebar-content-left:max(18px,calc(var(--workspace-controls-left)+var(--workspace-titlebar-control-size)+var(--workspace-titlebar-control-gap)-48px))]",
      )}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-(--workspace-topbar-height) bg-background group-data-[sidebar-state=expanded]/sidebar-wrapper:sidebar-stage-backdrop group-data-[sidebar-state=expanded]/sidebar-wrapper:h-20 group-data-[sidebar-state=expanded]/sidebar-wrapper:bg-brand-band" />
      <ul className="flex flex-col items-center gap-1 pt-2">
        {visiblePages.map(renderItem)}
        {visiblePlugins.length > 0 ? (
          <>
            <li aria-hidden className="my-1 h-px w-6 bg-border" />
            {visiblePlugins.map(renderItem)}
          </>
        ) : null}
        <RailMenu
          pages={pages.filter((page) => page.to !== "/super-agent")}
          plugins={pluginEntries}
          tools={tools}
        />
      </ul>
      <ul className="mt-auto flex flex-col items-center gap-1">
        <SidebarUpdatePill rail />
        {visibleTools.map(renderItem)}
        <RailItem
          icon={
            <>
              <SettingsIcon />
              {hasMcpFailures ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
                />
              ) : null}
            </>
          }
          label={gt`Settings`}
          active={pathname.startsWith("/settings") && pathname !== "/settings/scheduled-tasks"}
          onClick={() => void navigate({ to: "/settings" })}
        />
        <VibeBossAccountItem />
      </ul>
    </nav>
  );
}
