import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { createContext, use, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { isElectron } from "../../env";
import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const DRIVER_LABEL: Partial<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  antigravity: "Agy",
};

export function providerName(provider: ServerProvider): string {
  return provider.displayName ?? DRIVER_LABEL[provider.driver] ?? provider.instanceId;
}

/** Branded from settings like the provider settings and the sidebar, so all three match. */
export function ProviderIcon(props: {
  provider: ServerProvider;
  /** Whose settings brand it; this machine's when left out. */
  environmentId?: EnvironmentId | null;
}) {
  const { provider } = props;
  const primary = usePrimaryEnvironmentId();
  const environmentId = props.environmentId === undefined ? primary : props.environmentId;
  const configs = useAtomValue(environmentPresentations.serverConfigsAtom);
  const settings = environmentId === null ? undefined : configs.get(environmentId)?.settings;
  const derived = deriveProviderInstanceEntries([provider]);
  const [entry] = settings ? brandProviderInstanceEntries(derived, settings) : derived;
  return (
    <ProviderInstanceIcon
      driverKind={provider.driver}
      displayName={providerName(provider)}
      acpRegistryAgentId={entry?.acpRegistryAgentId}
      acpRegistryIconUrl={entry?.acpRegistryIconUrl}
    />
  );
}

/** Enabled agents of the primary environment, the ones VibeBoss can assign work to. */
export function useEnabledProviders(): ReadonlyArray<ServerProvider> {
  const environmentId = usePrimaryEnvironmentId();
  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId === null ? [] : (providersByEnvironment.get(environmentId) ?? []);
  return providers.filter((provider) => provider.enabled);
}

export function ProviderSelect({
  value,
  providers,
  onChange,
}: {
  value: string;
  providers: ReadonlyArray<ServerProvider>;
  onChange: (instanceId: string) => void;
}) {
  const gt = useGT();
  const selected = providers.find((provider) => provider.instanceId === value);
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={gt`Agent`} className="w-full">
        <SelectValue>
          {() =>
            selected ? (
              <span className="flex min-w-0 items-center gap-2">
                <ProviderIcon provider={selected} />
                <span className="truncate">{providerName(selected)}</span>
              </span>
            ) : (
              <span className="truncate text-warning">
                {value === ""
                  ? gt({ context: "a team member without an agent" })`Not set up`
                  : gt`${{ agent: value }} is off`}
              </span>
            )
          }
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {providers.map((provider) => (
          <SelectItem key={provider.instanceId} value={provider.instanceId}>
            <span className="flex items-center gap-2">
              <ProviderIcon provider={provider} />
              {providerName(provider)}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Set inside Settings: the settings header already names the page and holds the window chrome. */
export const VibeBossPageInSettings = createContext(false);

export function VibeBossPage({
  title,
  actions,
  wrapActions,
  overlay,
  overlayOpen,
  aside,
  asideOverWide,
  children,
}: {
  title: string;
  actions?: ReactNode;
  wrapActions?: boolean;
  /** A second-level page that slides over this one. */
  overlay?: ReactNode;
  overlayOpen?: boolean;
  /** Details of what is selected on the page, beside it; over it on narrow windows. */
  aside?: ReactNode;
  /** The page's rows need their width: below extra-wide windows the aside covers the right side. */
  asideOverWide?: boolean;
  children: ReactNode;
}) {
  const inSettings = use(VibeBossPageInSettings);
  const page = (
    <div
      className={cn(
        "group/vbpage relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background",
        wrapActions && "@container/vbpage",
      )}
    >
      {inSettings ? (
        actions ? (
          <div
            inert={overlayOpen}
            className={cn(
              "flex shrink-0 items-center justify-end gap-2 border-b px-5",
              wrapActions ? "min-h-11" : "h-11",
            )}
          >
            {actions}
          </div>
        ) : null
      ) : (
        /* Desktop drag hit-testing ignores z-index: while a sub page covers this header, its
            drag region would swallow clicks on the sub page's Back button and actions. */
        <WorkspacePageHeader
          electron={isElectron}
          inert={overlayOpen}
          className={cn(
            "border-b group-has-[>[data-vibeboss-subpage]]/vbpage:[-webkit-app-region:initial]!",
            wrapActions &&
              "@max-lg/vbpage:h-auto! @max-lg/vbpage:max-h-none! @max-lg/vbpage:flex-wrap @max-lg/vbpage:justify-end @max-lg/vbpage:pt-4 @max-lg/vbpage:pb-3",
          )}
        >
          <h1 className="flex-1 truncate font-medium text-sm">{title}</h1>
          {actions}
        </WorkspacePageHeader>
      )}
      <div inert={overlayOpen} className="relative flex min-h-0 flex-1">
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-6">{children}</div>
        </div>
        {aside ? (
          <aside
            className={cn(
              "absolute inset-0 z-10 flex min-h-0 flex-col bg-background",
              // Settings' own sidebar leaves the rows too narrow to share with a docked aside.
              inSettings
                ? "sm:left-auto sm:w-96 sm:border-l sm:shadow-lg"
                : asideOverWide
                  ? "sm:left-auto sm:w-96 sm:border-l sm:shadow-lg xl:static xl:shrink-0 xl:shadow-none"
                  : "md:static md:w-96 md:shrink-0 md:border-l",
            )}
          >
            {aside}
          </aside>
        ) : null}
      </div>
      {overlay}
    </div>
  );
  if (inSettings) return page;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">{page}</SidebarInset>
  );
}

/** What goes in a page's `aside`: a title with a close button, a scrolling body, an optional footer. */
export function VibeBossAside(props: {
  readonly title: ReactNode;
  readonly onClose: () => void;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <>
      <div className="flex items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1 font-medium text-sm leading-6">{props.title}</div>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
        {props.children}
      </div>
      {props.footer ? (
        <div className="flex items-center gap-2 border-t px-4 py-3">{props.footer}</div>
      ) : null}
    </>
  );
}

/** A labelled block inside a `VibeBossAside`. */
export function AsideField(props: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-muted-foreground text-xs">{props.label}</div>
      {props.children}
    </div>
  );
}

/** A second-level page that slides in over a VibeBoss page; pass it as the page's `overlay`. */
export function VibeBossSubPage(props: {
  readonly open: boolean;
  readonly title: string;
  readonly actions?: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {props.open ? (
          <motion.div
            data-vibeboss-subpage=""
            className="absolute inset-0 z-10 flex flex-col bg-background"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ duration: 0.26, ease: [0.32, 0.72, 0, 1] }}
          >
            <WorkspacePageHeader electron={isElectron} className="border-b">
              <Button size="icon-sm" variant="ghost" aria-label={gt`Back`} onClick={props.onClose}>
                <ArrowLeftIcon />
              </Button>
              <h1 className="flex-1 truncate font-medium text-sm">{props.title}</h1>
              {props.actions}
            </WorkspacePageHeader>
            {props.children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </MotionConfig>
  );
}

export function useVibeBossState() {
  return useVibeBossStateFor(usePrimaryEnvironmentId());
}

/** The roles and rules config of one environment; each environment's server keeps its own. */
export function useVibeBossStateFor(environmentId: EnvironmentId | null) {
  const query = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.state({ environmentId, input: {} }),
  );
  return { environmentId, ...query };
}

const MENTION_TAIL = "(?![\\p{L}\\p{N}_-])";

/** Keeps `@name` references in the lead rules pointing at a member after it is renamed. */
export function renameMention(text: string, from: string, to: string): string {
  if (from === "" || from === to) return text;
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`@${escaped}${MENTION_TAIL}`, "gu"), `@${to}`);
}
