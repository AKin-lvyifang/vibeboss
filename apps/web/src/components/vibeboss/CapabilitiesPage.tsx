import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { VibeBossBuiltin, VibeBossCapabilitySection } from "@t3tools/contracts/vibeboss";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  BotIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  KeyRoundIcon,
  LayersIcon,
  MessageSquareCodeIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useContext, useState } from "react";

import { cn } from "~/lib/utils";
import { mcpFailuresByEnvironmentAtom } from "../../state/presentation";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { SingleEnvironmentMenu } from "../settings/SettingsScopeSentence";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  agentForInstance,
  agentUsage,
  builtinState,
  copiesToRestore,
  heldOff,
  HIGH_USAGE_SHARE,
  installOf,
  mcpFailurePlacement,
  missingBuiltins,
  missingValues,
  ownItemFor,
  pageAgents,
  pageItems,
  promoteSources,
  receivesUnified,
  secretsChanged,
  SECTIONS,
  setCapabilityInput,
  unifiedMark,
  unifiedNameOf,
  unifiedTokens,
  type PageAgent,
  type PageInstall,
  type PageItem,
  type UnifiedServers,
} from "./CapabilitiesPage.logic";
import { useMarketAgents } from "./community/useMarketAgents";
import { usePluginSnapshot } from "./plugins/usePlugins";
import { InstalledPlugins, DelistedSkillAction } from "./InstalledCommunityItems";
import { LarkMcpDialog } from "./LarkMcpDialog";
import { McpFailureBadge, McpFailureNotice } from "./McpFailureMarks";
import { UnifiedMcpPanel, type UnifiedPanelMode, type UnifiedSubmit } from "./UnifiedMcpPanel";
import { ProviderIcon, providerName, useVibeBossStateFor, VibeBossPage } from "./VibeBossShared";

type Filter = "all" | "shared" | "own" | "differs";

const SECTION_LABEL: Record<Exclude<VibeBossCapabilitySection, "mcpServers">, string | Msg> = {
  skills: msg`Skills`,
  plugins: msg`Plugins`,
};

const FILTER_LABEL: Record<Filter, string | Msg> = {
  all: msg({ context: "filter showing every item" })`All`,
  shared: msg({ context: "filter: installed for more than one agent" })`Multiple agents`,
  own: msg`Only one agent`,
  differs: msg`Versions differ`,
};

const SEGMENT_CLASS: Record<VibeBossCapabilitySection, string> = {
  skills: "bg-primary",
  mcpServers: "bg-primary/55",
  plugins: "bg-primary/25",
};

function matches(item: PageItem, filter: Filter) {
  switch (filter) {
    case "all":
      return true;
    case "shared":
      return item.installs.length > 1;
    case "own":
      return item.installs.length === 1;
    case "differs":
      return item.differs;
  }
}

const capabilityRowClass =
  "group/row flex items-center gap-3 border-b px-4 py-2.5 last:border-b-0 @max-2xl/mcp:flex-wrap @max-2xl/mcp:gap-y-1.5";
const mcpDetailsClass =
  "contents @max-2xl/mcp:order-last @max-2xl/mcp:flex @max-2xl/mcp:w-full @max-2xl/mcp:flex-wrap @max-2xl/mcp:items-center @max-2xl/mcp:gap-2";

const formatNumber = (value: number) => value.toLocaleString();
const formatShare = (value: number, window: number) => `${((value / window) * 100).toFixed(1)}%`;

/** Selected agent in front; the rest tuck behind it and fan out on hover. */
function AgentStack(props: {
  environmentId: EnvironmentId | null;
  agents: ReadonlyArray<PageAgent>;
  selected: string;
  roles: (agent: PageAgent) => string;
  onSelect: (key: string) => void;
}) {
  const ordered = [
    ...props.agents.filter((agent) => agent.key === props.selected),
    ...props.agents.filter((agent) => agent.key !== props.selected),
  ];
  return (
    <div className="group flex items-center rounded-lg p-1 transition-colors hover:bg-accent">
      {ordered.map((agent, index) => {
        const roles = props.roles(agent);
        const label = roles
          ? `${providerName(agent.provider)} · ${roles}`
          : providerName(agent.provider);
        return (
          <SharedTooltipTrigger
            key={agent.key}
            label={label}
            side="bottom"
            render={
              <button
                type="button"
                aria-label={label}
                aria-pressed={agent.key === props.selected}
                onClick={() => props.onSelect(agent.key)}
                style={{ zIndex: ordered.length - index }}
                className={cn(
                  "relative flex size-7 items-center justify-center rounded-md bg-background ring-2 ring-background transition-[margin,opacity,transform] duration-200 first:ml-0 group-hover:ml-1.5 group-hover:scale-100 group-hover:opacity-100",
                  index === 0 ? "outline-2 outline-primary" : "-ml-3.5 scale-90 opacity-80",
                )}
              />
            }
          >
            <ProviderIcon environmentId={props.environmentId} provider={agent.provider} />
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}

/** Each instance reports on its own and some take seconds; rows merge in as answers arrive. */
function useInstanceCapabilities(
  environmentId: EnvironmentId | null,
  instanceIds: ReadonlyArray<ProviderInstanceId>,
) {
  const registry = useContext(RegistryContext);
  const m = useMessages();
  const idsKey = instanceIds.join("\n");
  // Plain values: the React Compiler keeps them, and so the combined atom, while the ids hold.
  const queries =
    environmentId === null || idsKey === ""
      ? []
      : idsKey.split("\n").map((instanceId) => ({
          instanceId,
          atom: vibeBossEnvironment.capabilities({
            environmentId,
            input: { instanceId: instanceId as ProviderInstanceId, targetVersion: 2 },
          }),
        }));
  const combined = Atom.make((get) => queries.map((query) => get(query.atom)));
  const results = useAtomValue(combined);
  return {
    data: results.map((result) => AsyncResult.getOrElse(result, () => null)),
    errorOf: (instanceId: string) => {
      const result = results[queries.findIndex((query) => query.instanceId === instanceId)];
      return result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null;
    },
    refresh: (instanceId: string) => {
      const query = queries.find((candidate) => candidate.instanceId === instanceId);
      if (query) registry.refresh(query.atom);
    },
  };
}

function InstallIcons(props: {
  environmentId: EnvironmentId | null;
  item: PageItem;
  agents: ReadonlyArray<PageAgent>;
}) {
  const gt = useGT();
  const installs = props.agents.flatMap((agent) => {
    const install = installOf(props.item, agent.key);
    return install ? [{ agent, install }] : [];
  });
  const crowded = installs.length > 3;
  return (
    <span className="flex items-center">
      {installs.map(({ agent, install }, index) => (
        <SharedTooltipTrigger
          key={agent.key}
          label={
            install.active
              ? providerName(agent.provider)
              : install.enabled
                ? gt`${{ agent: providerName(agent.provider) }} · its plugin is off`
                : gt`${{ agent: providerName(agent.provider) }} · off`
          }
          render={
            <span
              style={{ zIndex: installs.length - index }}
              className={cn(
                "relative rounded-sm bg-background transition-[margin] duration-200 first:ml-0",
                crowded ? "-ml-2 group-hover/row:ml-1.5" : "ml-1.5",
                !install.active && "opacity-30 grayscale",
              )}
            />
          }
        >
          <ProviderIcon environmentId={props.environmentId} provider={agent.provider} />
        </SharedTooltipTrigger>
      ))}
    </span>
  );
}

export function CapabilitiesPage({
  environmentId,
  initialSection = "skills",
}: {
  environmentId: EnvironmentId | null;
  initialSection?: VibeBossCapabilitySection | undefined;
}) {
  const navigate = useNavigate();
  const gt = useGT();
  const m = useMessages();
  const { data: vibeboss } = useVibeBossStateFor(environmentId);
  const { data, error, refresh } = useEnvironmentQuery(
    environmentId === null
      ? null
      : vibeBossEnvironment.capabilities({ environmentId, input: { targetVersion: 2 } }),
  );
  const setCapability = useAtomCommand(vibeBossEnvironment.setCapability);
  const setCapabilityQuietly = useAtomCommand(vibeBossEnvironment.setCapability, {
    reportFailure: false,
  });
  const builtinsQuery = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.builtins({ environmentId, input: {} }),
  );
  const builtins = builtinsQuery.data;
  const installBuiltin = useAtomCommand(vibeBossEnvironment.installBuiltin);
  const [installing, setInstalling] = useState(false);
  const [larkMcpOpen, setLarkMcpOpen] = useState(false);
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const market = useMarketAgents(environmentId);
  const serverConfig = market.config;
  const mayListPlugins = useAtomValue(
    vibeBossEnvironment.plugins.list.permissionAtom(environmentId),
  );
  const installed = usePluginSnapshot(
    serverConfig?.environment.capabilities.vibebossPlugins === 1 && mayListPlugins
      ? environmentId
      : null,
  );
  const plugins = installed.data?.installed ?? [];
  const mcpFailureEntries = useAtomValue(mcpFailuresByEnvironmentAtom);
  const registry = useContext(RegistryContext);
  const agents = serverConfig
    ? pageAgents(serverConfig.providers, serverConfig.settings.providerInstances)
    : [];
  const instances = useInstanceCapabilities(
    environmentId,
    agents.flatMap((agent) => (agent.kind === null ? [agent.provider.instanceId] : [])),
  );
  const items = pageItems([data, ...instances.data], agents);
  const config = vibeboss?.config;
  const leadKey = config
    ? agentForInstance(agents, config.lead.providerInstanceId)?.key
    : undefined;
  const [picked, setPicked] = useState<string | null>(null);
  const selected =
    agents.find((agent) => agent.key === picked) ??
    agents.find((agent) => agent.key === leadKey) ??
    agents[0];
  const [section, setSection] = useState<VibeBossCapabilitySection>(initialSection);
  const [filter, setFilter] = useState<Filter>("all");
  const [byUsage, setByUsage] = useState(false);
  const [showTop, setShowTop] = useState(false);
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const agentServersQuery = useEnvironmentQuery(
    environmentId === null || section !== "mcpServers"
      ? null
      : serverEnvironment.agentMcpServers({ environmentId, input: {} }),
  );
  const [panel, setPanel] = useState<{ mode: UnifiedPanelMode; id: number } | null>(null);
  const [panelCount, setPanelCount] = useState(0);

  const roles = (agent: PageAgent) =>
    [
      ...(agent.key === leadKey ? [gt({ context: "the agent the user talks to" })`Lead`] : []),
      ...(config?.members ?? [])
        .filter((member) => agent.instanceIds.includes(member.providerInstanceId))
        .map((member) => `@${member.name}`),
    ].join(" ");

  const toggle = async (
    section: VibeBossCapabilitySection,
    item: PageItem,
    install: PageInstall,
    enabled: boolean,
  ) => {
    if (environmentId === null) return;
    const input = setCapabilityInput(section, install.target, enabled);
    const { target } = install;
    const reload = "instanceId" in target ? () => instances.refresh(target.instanceId) : refresh;
    const result = await setCapability({ environmentId, input });
    reload();
    if (result._tag !== "Success") return;
    toastManager.add({
      type: "success",
      title: enabled
        ? gt`Turned on ${{ name: item.name }}. New sessions pick it up.`
        : gt`Turned off ${{ name: item.name }}. New sessions pick it up.`,
      actionProps: {
        children: gt`Undo`,
        onClick: () =>
          void setCapability({
            environmentId,
            input: setCapabilityInput(section, install.target, !enabled),
          }).then(reload),
      },
    });
  };

  const kind = selected?.kind ?? null;

  const install = async (ids: ReadonlyArray<string>, mcpUrl?: string) => {
    if (environmentId === null || kind === null || ids.length === 0) return false;
    setInstalling(true);
    const input = { ids: [...ids], kind, ...(mcpUrl === undefined ? {} : { mcpUrl }) };
    const result = await installBuiltin({ environmentId, input });
    setInstalling(false);
    refresh();
    builtinsQuery.refresh();
    if (result._tag !== "Success") return false;
    toastManager.add({
      type: "success",
      title:
        ids.length === 1
          ? gt`Installed ${{ name: ids[0] ?? "" }}. New sessions pick it up.`
          : gt`Installed ${{ count: ids.length }} items. New sessions pick them up.`,
    });
    return true;
  };

  const builtinById = (id: string) => builtins?.items.find((builtin) => builtin.id === id);

  const installButton = (builtin: VibeBossBuiltin, update = false) => {
    const blocked = builtin.needs === "lark-cli" && builtins?.larkCli !== true;
    const button = (
      <Button
        size="xs"
        variant="outline"
        disabled={blocked || installing}
        onClick={() =>
          builtin.needs === "mcp-url" ? setLarkMcpOpen(true) : void install([builtin.id])
        }
      >
        {update ? <T>Update</T> : <T>Install</T>}
      </Button>
    );
    return blocked ? (
      <SharedTooltipTrigger
        label={gt`Install the Lark CLI first: npm install -g @larksuite/cli`}
        render={<span />}
      >
        {button}
      </SharedTooltipTrigger>
    ) : (
      button
    );
  };

  const builtinBadge = (name: string) => {
    const state = builtinState(builtinById(name), kind);
    if (state === "installed") {
      return (
        <Badge variant="outline">
          <T>Built-in</T>
        </Badge>
      );
    }
    const builtin = builtinById(name);
    return state === "outdated" && builtin ? installButton(builtin, true) : null;
  };

  // ── Unified servers: the environment's own list, handed to every agent's sessions. ──
  const unified: UnifiedServers = serverConfig?.settings.mcpServers ?? {};
  const unifiedNames = Object.keys(unified).toSorted((left, right) => left.localeCompare(right));
  const agentOf = (key: string) => agents.find((agent) => agent.key === key);
  const listNames = (installs: ReadonlyArray<PageInstall>) =>
    installs
      .flatMap((entry) => {
        const agent = agentOf(entry.agent);
        return agent ? [providerName(agent.provider)] : [];
      })
      .join(gt({ context: "list separator" })`, `);
  const unreachedLabel = (agent: PageAgent) =>
    gt`VibeBoss can only hand ${{ agent: providerName(agent.provider) }} MCP servers it starts by command`;

  const openPanel = (mode: UnifiedPanelMode) => {
    setPanelCount((count) => count + 1);
    setPanel({ mode, id: panelCount + 1 });
  };

  const saveUnified = (name: string, config: McpServerConfig | null) =>
    environmentId === null
      ? Promise.resolve(null)
      : saveSettings({ environmentId, input: { patch: { mcpServers: { [name]: config } } } });

  /**
   * Every write of a unified server goes through here. One that would switch it on while a value
   * is missing (checked against the server as saved right now, not the caller's copy) is saved
   * off instead, and the edit panel opens to fill the gap; callers then get "held".
   */
  const writeUnified = async (name: string, config: McpServerConfig | null) => {
    if (config?.enabled === true) {
      const latest = registry.get(configAtom)?.settings.mcpServers ?? {};
      const current = Object.hasOwn(latest, name) ? latest[name] : undefined;
      const missing = missingValues(config, current);
      if (missing.length > 0) {
        const off = heldOff(config, current);
        const result = await saveUnified(name, off);
        if (result === null) return null;
        if (result._tag !== "Success") return result;
        toastManager.add({
          type: "info",
          title: gt`${{ name }} still needs ${{ names: missing.join(", ") }}, so it stays off. Fill them in and it turns on once saved.`,
        });
        openPanel({ kind: "edit", name, config: off, enableOnSave: true });
        return "held" as const;
      }
    }
    return saveUnified(name, config);
  };

  /** Switches each own copy and says which took; the page reloads either way. */
  const setOwnCopies = async (installs: ReadonlyArray<PageInstall>, enabled: boolean) => {
    if (environmentId === null || installs.length === 0) {
      return { done: [] as Array<PageInstall>, failed: [] as Array<PageInstall> };
    }
    const results = await Promise.all(
      installs.map((entry) =>
        setCapabilityQuietly({
          environmentId,
          input: setCapabilityInput("mcpServers", entry.target, enabled),
        }),
      ),
    );
    refresh();
    for (const entry of installs) {
      if ("instanceId" in entry.target) instances.refresh(entry.target.instanceId);
    }
    return {
      done: installs.filter((_, index) => results[index]?._tag === "Success"),
      failed: installs.filter((_, index) => results[index]?._tag !== "Success"),
    };
  };

  const failed = (name: string, cause: Parameters<typeof formatEnvironmentQueryError>[0]) =>
    toastManager.add({
      type: "error",
      title: gt`Couldn't save ${{ name }}`,
      description: formatEnvironmentQueryError(cause, m),
    });

  type ToastAction = { children: string; onClick: () => void };
  /** Two buttons go under the text, so it keeps its width. */
  const withActions = (first: ToastAction | undefined, second: ToastAction | undefined) => ({
    ...(first ? { actionProps: first } : {}),
    ...(second
      ? { data: { secondaryActionProps: second, actionLayout: "stacked-end" as const } }
      : {}),
  });

  /** A toast that stays until acted on; each button closes it before running. */
  const addLasting = (
    toast: Omit<Parameters<typeof toastManager.add>[0], "actionProps" | "data">,
    first: ToastAction,
    second?: ToastAction,
  ) => {
    const id = toastManager.add({
      ...toast,
      timeout: 0,
      ...withActions(
        { ...first, onClick: () => (toastManager.close(id), first.onClick()) },
        second && { ...second, onClick: () => (toastManager.close(id), second.onClick()) },
      ),
    });
  };

  /**
   * Turns own copies back on, naming the ones that didn't take and offering those again. `opened`
   * holds the copies earlier tries turned on, so Undo always takes back the whole restore.
   */
  const restoreCopies = async (
    name: string,
    installs: ReadonlyArray<PageInstall>,
    opened: ReadonlyArray<PageInstall> = [],
    undoable = true,
  ) => {
    const { done, failed: missed } = await setOwnCopies(installs, true);
    const all = [...opened, ...done];
    const undo = undoable
      ? { children: gt`Undo`, onClick: () => void turnOffCopies(name, all) }
      : undefined;
    if (missed.length === 0) {
      toastManager.add({
        type: "success",
        title: gt`Turned on ${{ agents: listNames(done) }}'s own ${{ name }}. New sessions pick it up.`,
        ...withActions(undo, undefined),
      });
      return;
    }
    addLasting(
      {
        type: "warning",
        title:
          done.length > 0
            ? gt`Turned on ${{ agents: listNames(done) }}'s own ${{ name }}; couldn't turn on ${{ failed: listNames(missed) }}'s`
            : gt`Couldn't turn on ${{ agents: listNames(missed) }}'s own ${{ name }}`,
      },
      { children: gt`Retry`, onClick: () => void restoreCopies(name, missed, all, undoable) },
      all.length > 0 ? undo : undefined,
    );
  };

  /** Takes a promotion back: removes the unified server and turns the own copies on again. */
  const undoPromotion = async (name: string, closed: ReadonlyArray<PageInstall>) => {
    const result = await writeUnified(name, null);
    if (result === null || result === "held") return;
    if (result._tag !== "Success") {
      failed(name, result.cause);
      return;
    }
    if (closed.length > 0) {
      await restoreCopies(name, closed, [], false);
      return;
    }
    toastManager.add({ type: "success", title: gt`Removed ${{ name }} from unified servers` });
  };

  /** Takes a restore back: turns those own copies off again, naming any that stayed on. */
  const turnOffCopies = async (name: string, installs: ReadonlyArray<PageInstall>) => {
    const { done, failed: missed } = await setOwnCopies(installs, false);
    if (missed.length === 0) {
      toastManager.add({
        type: "success",
        title: gt`Turned off ${{ agents: listNames(done) }}'s own ${{ name }}. New sessions pick it up.`,
      });
      return;
    }
    addLasting(
      {
        type: "warning",
        title:
          done.length > 0
            ? gt`Turned off ${{ agents: listNames(done) }}'s own ${{ name }}; couldn't turn off ${{ failed: listNames(missed) }}'s`
            : gt`Couldn't turn off ${{ agents: listNames(missed) }}'s own ${{ name }}`,
      },
      { children: gt`Retry`, onClick: () => void turnOffCopies(name, missed) },
    );
  };

  /**
   * Turns own copies off after a promotion; one left on means that agent carries two copies.
   * `closed` holds the copies earlier tries turned off: Undo takes back the whole promotion.
   */
  const closeCopies = async (
    name: string,
    installs: ReadonlyArray<PageInstall>,
    closed: ReadonlyArray<PageInstall> = [],
    first = false,
  ) => {
    const { done, failed: missed } = await setOwnCopies(installs, false);
    const all = [...closed, ...done];
    const undo = {
      children: gt`Undo`,
      onClick: () => void undoPromotion(name, all),
    };
    if (missed.length === 0) {
      toastManager.add({
        type: "success",
        title: first
          ? done.length > 0
            ? gt`${{ name }} is now unified, and ${{ agents: listNames(done) }}'s own copy is off. New sessions pick it up.`
            : gt`${{ name }} is now unified. New sessions pick it up.`
          : gt`Turned off ${{ agents: listNames(done) }}'s own ${{ name }}. New sessions pick it up.`,
        ...withActions(undo, undefined),
      });
      return;
    }
    addLasting(
      {
        type: "warning",
        title: !first
          ? gt`Still couldn't turn off ${{ agents: listNames(missed) }}'s own ${{ name }}; it carries two copies`
          : done.length > 0
            ? gt`${{ name }} is now unified and ${{ agents: listNames(done) }}'s own copy is off; couldn't turn off ${{ failed: listNames(missed) }}'s, which carries two copies`
            : gt`${{ name }} is now unified; couldn't turn off ${{ failed: listNames(missed) }}'s own copy, which carries two copies`,
      },
      { children: gt`Retry`, onClick: () => void closeCopies(name, missed, all) },
      undo,
    );
  };

  /** The own copies the unified server stood in for, offered back once it goes away. */
  const restoreAction = (name: string, config: McpServerConfig) => {
    const installs = copiesToRestore(ownItemFor(items.mcpServers, name), agents, config.transport);
    if (installs.length === 0) return null;
    const who = listNames(installs);
    return {
      who,
      props: {
        children: gt`Restore ${{ agents: who }}'s own copy`,
        onClick: () => void restoreCopies(name, installs),
      },
    };
  };

  const toggleUnified = async (name: string, config: McpServerConfig, enabled: boolean) => {
    const result = await writeUnified(name, { ...config, enabled });
    if (result === null || result === "held") return;
    if (result._tag !== "Success") return failed(name, result.cause);
    const undo = {
      children: gt`Undo`,
      onClick: () => void bringBack(name, config),
    };
    const restore = enabled ? null : restoreAction(name, config);
    toastManager.add({
      type: "success",
      title: enabled
        ? gt`Turned on ${{ name }} for all agents. New sessions pick it up.`
        : restore
          ? gt`Turned off ${{ name }} for all agents; ${{ agents: restore.who }}'s own copy is still off`
          : gt`Turned off ${{ name }} for all agents. New sessions pick it up.`,
      ...(restore ? withActions(restore.props, undo) : withActions(undo, undefined)),
    });
  };

  /** Removing it dropped its secrets from the store; the gate keeps it off until they're back. */
  const bringBack = async (name: string, config: McpServerConfig) => {
    const result = await writeUnified(name, config);
    if (result !== null && result !== "held" && result._tag !== "Success")
      failed(name, result.cause);
  };

  const removeUnified = async (name: string, config: McpServerConfig) => {
    if (environmentId === null) return;
    // A removed server's sign-in would outlive it, out of reach; a server without one ignores this.
    if (config.transport.type === "http") await signOut({ environmentId, input: { server: name } });
    const result = await writeUnified(name, null);
    if (result === null || result === "held") return;
    if (result._tag !== "Success") return failed(name, result.cause);
    const undo = { children: gt`Undo`, onClick: () => void bringBack(name, config) };
    const restore = restoreAction(name, config);
    toastManager.add({
      type: "success",
      title: restore
        ? gt`Removed ${{ name }} from unified servers; ${{ agents: restore.who }}'s own copy is still off`
        : gt`Removed ${{ name }} from unified servers`,
      ...(restore ? withActions(restore.props, undo) : withActions(undo, undefined)),
    });
  };

  const submitPanel =
    (mode: UnifiedPanelMode) =>
    async (submit: UnifiedSubmit): Promise<string | null> => {
      const enable = mode.kind === "edit" && mode.enableOnSave === true;
      const config = enable ? { ...submit.config, enabled: true } : submit.config;
      const result = await writeUnified(submit.name, config);
      if (result === null || result === "held") return null;
      if (result._tag !== "Success") return formatEnvironmentQueryError(result.cause, m);
      setPanel(null);
      const { name, close } = submit;
      if (mode.kind === "edit") {
        const previous = mode.config;
        // Clients never see a saved secret, so an undo can only keep the one saved now.
        const keepsSecret = secretsChanged(previous, config);
        toastManager.add({
          type: "success",
          title: enable
            ? gt`Saved and turned on ${{ name }}. New sessions pick it up.`
            : keepsSecret
              ? gt`Saved ${{ name }}. New sessions pick it up. Undo won't bring back the old secret.`
              : gt`Saved ${{ name }}. New sessions pick it up.`,
          ...withActions(
            { children: gt`Undo`, onClick: () => void bringBack(name, previous) },
            undefined,
          ),
        });
        return null;
      }
      await closeCopies(name, close, [], true);
      return null;
    };

  const agentServers = agentServersQuery.data?.servers ?? [];
  const promoteMenu = (item: PageItem) => {
    const inUnified = unifiedNames.includes(unifiedNameOf(item.name));
    const sources = promoteSources(item, agents, agentServers);
    const usable = sources.filter((source) => source.server.transport !== undefined);
    const reason = inUnified
      ? null
      : agentServersQuery.data === null
        ? gt`Reading the agents' configs…`
        : usable.length === 0
          ? sources.length > 0
            ? gt`It uses SSE, which unified servers don't support`
            : gt`VibeBoss can't read it from these agents' configs`
          : null;
    const from = usable.find((source) => source.agent.key === selected?.key)?.key ?? usable[0]?.key;
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`More for ${{ name: item.name }}`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            disabled={inUnified || from === undefined}
            onClick={() => {
              if (from !== undefined) openPanel({ kind: "promote", item, sources: usable, from });
            }}
          >
            <LayersIcon />
            {inUnified ? <T>Already unified</T> : <T>Make unified</T>}
          </MenuItem>
          {reason ? (
            <p className="max-w-56 px-2 py-1 text-muted-foreground text-xs">{reason}</p>
          ) : null}
        </MenuPopup>
      </Menu>
    );
  };

  const markFor = (item: PageItem) => {
    const mark = unifiedMark(item, selected, unified);
    if (mark === null || !selected) return null;
    return mark === "duplicate" ? (
      <SharedTooltipTrigger
        label={gt`${{ agent: providerName(selected.provider) }} carries two copies; turn this one off`}
        render={<span />}
      >
        <Badge variant="warning">
          <CopyIcon />
          <T>Duplicates unified</T>
        </Badge>
      </SharedTooltipTrigger>
    ) : (
      <Badge variant="info">
        <LayersIcon />
        <T context="badge: this agent gets the unified copy">Unified</T>
      </Badge>
    );
  };

  const unifiedUsage = selected
    ? unifiedNames.flatMap((name) => {
        const config = unified[name]!;
        return config.enabled && receivesUnified(selected, config.transport)
          ? [{ name, tokens: unifiedTokens(items.mcpServers, name) }]
          : [];
      })
    : [];
  const mcpFailures = mcpFailurePlacement(
    (mcpFailureEntries.find((entry) => entry.environmentId === environmentId)?.failures ?? []).map(
      (failure) => {
        const agent = agentForInstance(agents, failure.instanceId);
        return { ...failure, agent: agent ? providerName(agent.provider) : failure.provider };
      },
    ),
    unifiedNames,
    items.mcpServers.map((item) => item.name),
    selected,
  );
  const mcpCount = new Set([
    ...unifiedNames,
    ...items.mcpServers.map((item) => unifiedNameOf(item.name)),
  ]).size;

  const unifiedSwitch = (name: string, config: McpServerConfig) => (
    <SharedTooltipTrigger
      label={
        !config.enabled && missingValues(config, config).length > 0
          ? gt`Enter its secrets first; turning it on opens them`
          : gt`On or off for all agents`
      }
      render={<span className="flex w-8 justify-center" />}
    >
      <Switch
        size="sm"
        checked={config.enabled}
        aria-label={gt`${{ name }}, on or off for all agents`}
        onCheckedChange={(checked) => void toggleUnified(name, config, checked)}
      />
    </SharedTooltipTrigger>
  );

  const unifiedRow = (name: string) => {
    const config = unified[name]!;
    const tokens = unifiedTokens(items.mcpServers, name);
    const reached = selected ? receivesUnified(selected, config.transport) : false;
    const variables =
      config.transport.type === "stdio" ? config.transport.env : config.transport.headers;
    return (
      <div key={name} className={capabilityRowClass}>
        <span
          className={cn(
            "min-w-20 flex-1 truncate text-sm @max-2xl/mcp:min-w-0",
            !config.enabled && "text-muted-foreground",
          )}
        >
          {name}
        </span>
        <div className={mcpDetailsClass}>
          <Badge variant="outline">
            {config.transport.type === "stdio" ? (
              <T context="MCP connection kind">Command</T>
            ) : (
              <T context="MCP connection kind">URL</T>
            )}
          </Badge>
          {variables.some((variable) => variable.valueRedacted === true) ? (
            <Badge variant="outline">
              <KeyRoundIcon />
              <T>Secret saved</T>
            </Badge>
          ) : null}
          {environmentId && config.enabled ? (
            <McpFailureBadge
              environmentId={environmentId}
              failures={mcpFailures.unified.get(name)}
            />
          ) : null}
          <span className="flex items-center">
            {agents.map((agent) => {
              const receives = receivesUnified(agent, config.transport);
              return (
                <SharedTooltipTrigger
                  key={agent.key}
                  label={
                    !receives
                      ? unreachedLabel(agent)
                      : config.enabled
                        ? providerName(agent.provider)
                        : gt`${{ agent: providerName(agent.provider) }} · off`
                  }
                  render={
                    <span
                      className={cn(
                        "relative isolate ml-1.5 rounded-sm bg-background",
                        (!receives || !config.enabled) && "opacity-30 grayscale",
                      )}
                    />
                  }
                >
                  <ProviderIcon environmentId={environmentId} provider={agent.provider} />
                </SharedTooltipTrigger>
              );
            })}
          </span>
          {!selected ? (
            <span className="w-16" />
          ) : !reached ? (
            <SharedTooltipTrigger
              label={unreachedLabel(selected)}
              render={<span className="flex w-16 justify-end text-muted-foreground" />}
            >
              <MinusIcon className="size-3.5" />
            </SharedTooltipTrigger>
          ) : tokens === null ? (
            <SharedTooltipTrigger
              label={gt`Shown after a session has used it`}
              render={<span className="w-16 text-right text-muted-foreground text-xs" />}
            >
              <T>Unknown</T>
            </SharedTooltipTrigger>
          ) : (
            <span
              className={cn(
                "w-16 text-right text-xs tabular-nums",
                config.enabled ? "text-muted-foreground" : "text-muted-foreground/50",
              )}
            >
              {formatNumber(tokens)}
            </span>
          )}
        </div>
        {unifiedSwitch(name, config)}
        <Menu>
          <MenuTrigger
            render={<Button size="icon-xs" variant="ghost" aria-label={gt`More for ${{ name }}`} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => openPanel({ kind: "edit", name, config })}>
              <PencilIcon />
              <T>Edit</T>
            </MenuItem>
            <MenuItem variant="destructive" onClick={() => void removeUnified(name, config)}>
              <Trash2Icon />
              <T>Remove</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    );
  };

  const usage = selected ? agentUsage(items, selected.key, unifiedUsage) : null;
  const guides = data?.skills.filter((skill) => skill.builtin) ?? [];
  const showGuides = section === "skills" && filter === "all";
  const extraBuiltins =
    filter === "all" ? missingBuiltins(builtins ?? null, items[section], section, kind) : [];
  const showPlugins = section === "plugins" && filter === "all" && plugins.length > 0;
  const removedSkills = data?.marketDelistedSkills ?? data?.delistedSkills ?? [];
  const hiddenSkills = removedSkills.filter(
    (skill) =>
      !agents.some((a) => a.kind === skill.kind) ||
      !skill.folders.some((folder) => items.skills.some((item) => item.name === folder)),
  );
  const showHidden = showGuides && hiddenSkills.length > 0;
  const list = items[section]
    .filter((item) => matches(item, filter))
    .toSorted((left, right) =>
      byUsage && selected
        ? (installOf(right, selected.key)?.tokens ?? -1) -
          (installOf(left, selected.key)?.tokens ?? -1)
        : 0,
    );

  const sectionLabel = (key: VibeBossCapabilitySection) =>
    key === "mcpServers" ? "MCP" : m(SECTION_LABEL[key]);

  const switchFor = (target: VibeBossCapabilitySection, item: PageItem) => {
    const install = selected ? installOf(item, selected.key) : undefined;
    if (!selected || !install) {
      const builtin = builtinById(item.name);
      return builtin && builtinState(builtin, kind) === "missing" ? (
        installButton(builtin)
      ) : (
        <span className="w-8" />
      );
    }
    const control = (
      <Switch
        size="sm"
        checked={install.enabled}
        disabled={!install.editable}
        aria-label={item.name}
        onCheckedChange={(checked) => void toggle(target, item, install, checked)}
      />
    );
    return install.editable ? (
      target === "mcpServers" ? (
        <SharedTooltipTrigger
          label={gt`Only for ${{ agent: providerName(selected.provider) }}`}
          render={<span className="flex w-8 justify-center" />}
        >
          {control}
        </SharedTooltipTrigger>
      ) : (
        <span className="flex w-8 justify-center">{control}</span>
      )
    ) : (
      <SharedTooltipTrigger
        label={gt`Manage in ${{ agent: providerName(selected.provider) }}`}
        render={<span className="flex w-8 justify-center" />}
      >
        {control}
      </SharedTooltipTrigger>
    );
  };

  const tokensFor = (item: PageItem) => {
    const install = selected ? installOf(item, selected.key) : undefined;
    if (!install) return <span className="w-16" />;
    return install.tokens === null ? (
      <SharedTooltipTrigger
        label={gt`Shown after a session has used it`}
        render={<span className="w-16 text-right text-muted-foreground text-xs" />}
      >
        <T>Unknown</T>
      </SharedTooltipTrigger>
    ) : (
      <span
        className={cn(
          "w-16 text-right text-xs tabular-nums",
          install.active ? "text-muted-foreground" : "text-muted-foreground/50",
        )}
      >
        {formatNumber(install.tokens)}
      </span>
    );
  };

  const pageError =
    selected?.kind === null ? instances.errorOf(selected.provider.instanceId) : error;
  const high = usage && selected ? usage.total / selected.window > HIGH_USAGE_SHARE : false;

  return (
    <VibeBossPage
      title={gt`Skills, MCP & plugins`}
      wrapActions
      asideOverWide
      aside={
        panel ? (
          <UnifiedMcpPanel
            key={panel.id}
            mode={panel.mode}
            agents={agents}
            names={new Set(unifiedNames)}
            tokensOf={(name) => unifiedTokens(items.mcpServers, name)}
            onClose={() => setPanel(null)}
            onSubmit={submitPanel(panel.mode)}
          />
        ) : null
      }
      actions={
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 py-1.5">
          {environmentId ? (
            <SingleEnvironmentMenu
              environmentId={environmentId}
              onChange={(next) =>
                void navigate({
                  to: "/settings/capabilities",
                  search: { environmentId: next, tab: section },
                })
              }
            />
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!environmentId}
            onClick={() =>
              environmentId &&
              void navigate({
                to: "/community",
                search: {
                  environmentId,
                  ...(section === "plugins" ? { tab: "plugins" as const } : {}),
                },
              })
            }
          >
            <MessageSquareCodeIcon />
            {gt`Developer community`}
          </Button>
          {selected ? (
            <div className="scrollbar-none ml-auto min-w-0 overflow-x-auto">
              <AgentStack
                environmentId={environmentId}
                agents={agents}
                selected={selected.key}
                roles={roles}
                onSelect={setPicked}
              />
            </div>
          ) : null}
        </div>
      }
    >
      {pageError ? <p className="text-destructive text-sm">{pageError}</p> : null}
      {selected && usage ? (
        <section className="rounded-xl border px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-medium text-sm">
              {gt`${{ agent: providerName(selected.provider) }} context usage`}
            </h2>
            <span
              className={cn(
                "ml-auto flex items-center gap-1 text-sm tabular-nums",
                high ? "text-warning-foreground" : "text-muted-foreground",
              )}
            >
              {high ? <TriangleAlertIcon className="size-3.5" /> : null}
              {high ? gt({ context: "context usage is high" })`High` + " · " : null}
              {gt`About ${{ used: formatNumber(usage.total) }} / ${{ window: formatNumber(selected.window) }} tokens (${{ share: formatShare(usage.total, selected.window) }})`}
              {usage.unknown > 0 ? " · " + gt`${{ count: usage.unknown }} more unknown` : null}
            </span>
          </div>
          <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-muted">
            {SECTIONS.map((key) => (
              <span
                key={key}
                className={cn("h-full transition-[width] duration-300", SEGMENT_CLASS[key])}
                style={{
                  width: `${Math.min(100, (usage.bySection[key] / selected.window) * 100)}%`,
                }}
              />
            ))}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-muted-foreground text-xs">
            {SECTIONS.map((key) => (
              <button
                key={key}
                type="button"
                className="flex items-center gap-1.5 rounded px-1 -mx-1 hover:bg-accent"
                onClick={() => setSection(key)}
              >
                <span className={cn("size-2 rounded-full", SEGMENT_CLASS[key])} />
                {sectionLabel(key)}
                <span className="text-foreground tabular-nums">
                  {formatNumber(usage.bySection[key])}
                </span>
                · {formatShare(usage.bySection[key], selected.window)}
                {key === "mcpServers" && usage.unified > 0 ? (
                  <span>{gt`, of which unified ${{ tokens: formatNumber(usage.unified) }}`}</span>
                ) : null}
              </button>
            ))}
            <button
              type="button"
              className="ml-auto flex items-center gap-1 text-primary"
              aria-expanded={showTop}
              onClick={() => setShowTop((value) => !value)}
            >
              {showTop ? gt`Collapse` : gt`Top usage`}
              <ChevronDownIcon className={cn("size-3.5", showTop && "rotate-180")} />
            </button>
          </div>
          {showTop ? (
            <div className="mt-3 border-t pt-2">
              {usage.top.map(({ section: target, item, tokens, unified: isUnified }) => (
                <div key={`${target}:${item.key}`} className="flex items-center gap-3 py-1 text-xs">
                  <span className="w-10 text-muted-foreground">{sectionLabel(target)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {isUnified ? gt`${{ name: item.name }} (unified)` : item.name}
                  </span>
                  <span className="h-1 w-28 overflow-hidden rounded-full bg-muted max-sm:hidden">
                    <span
                      className="block h-full bg-primary"
                      style={{ width: `${(tokens / (usage.top[0]?.tokens ?? tokens)) * 100}%` }}
                    />
                  </span>
                  <span className="w-14 text-right tabular-nums">{formatNumber(tokens)}</span>
                  {isUnified && unified[item.name]
                    ? unifiedSwitch(item.name, unified[item.name]!)
                    : switchFor(target, item)}
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <ToggleGroup
          value={[section]}
          onValueChange={(value) => {
            const next = value[0] as VibeBossCapabilitySection | undefined;
            if (next) setSection(next);
          }}
        >
          {SECTIONS.map((key) => (
            <ToggleGroupItem key={key} value={key}>
              {sectionLabel(key)}
              <span className="text-muted-foreground">
                {key === "mcpServers"
                  ? mcpCount
                  : items[key].length +
                    (key === "skills" ? guides.length + hiddenSkills.length : plugins.length)}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <span className="flex-1" />
        <ToggleGroup
          value={[filter]}
          onValueChange={(value) => {
            const next = value[0] as Filter | undefined;
            if (next) setFilter(next);
          }}
        >
          {(Object.keys(FILTER_LABEL) as Array<Filter>).map((key) => (
            <ToggleGroupItem key={key} value={key}>
              {m(FILTER_LABEL[key])}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <button
          type="button"
          aria-pressed={byUsage}
          onClick={() => setByUsage((value) => !value)}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-md px-2.5 text-muted-foreground text-sm hover:bg-accent",
            byUsage && "bg-accent text-foreground",
          )}
        >
          <ArrowDownWideNarrowIcon className="size-4" />
          <T>Sort by usage</T>
        </button>
      </div>
      {section === "mcpServers" && environmentId ? (
        <McpFailureNotice environmentId={environmentId} failures={mcpFailures.unmatched} />
      ) : null}
      {section === "mcpServers" ? (
        <section className="@container/mcp overflow-hidden rounded-xl border">
          <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2">
            <LayersIcon className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">
              <T context="group of MCP servers every agent gets">Unified</T>
            </h2>
            <span className="text-muted-foreground text-xs tabular-nums">
              {unifiedNames.length}
            </span>
            <span className="flex-1" />
            <Button size="xs" variant="outline" onClick={() => openPanel({ kind: "add" })}>
              <PlusIcon />
              <T context="verb, adds a unified MCP server">Add</T>
            </Button>
          </div>
          {unifiedNames.length === 0 ? (
            <p className="px-4 py-6 text-center text-muted-foreground text-sm">
              <T>Click Add, or choose Make unified from ⋯ on any row below</T>
            </p>
          ) : (
            unifiedNames.map(unifiedRow)
          )}
        </section>
      ) : null}
      {showPlugins && environmentId ? (
        <InstalledPlugins environmentId={environmentId} items={plugins} />
      ) : null}
      <section
        className={cn(
          "overflow-hidden rounded-xl border",
          section === "mcpServers" && "@container/mcp",
          section === "skills" && "@container/skills",
        )}
      >
        {section === "mcpServers" || showPlugins ? (
          <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2">
            <BotIcon className="size-4 text-muted-foreground" />
            <h2 className="font-medium text-sm">
              <T>Installed by each agent</T>
            </h2>
            <span className="text-muted-foreground text-xs tabular-nums">
              {items[section].length}
            </span>
          </div>
        ) : null}
        {showGuides
          ? guides.map(({ name }) => (
              <div key={name} className={capabilityRowClass}>
                <span className="min-w-0 truncate text-sm">
                  {name === "vibeboss-create-skill"
                    ? gt`Create skill`
                    : name === "vibeboss-create-plugin"
                      ? gt`Create plugin`
                      : name}
                </span>
                <Badge variant="outline">
                  <T>Built-in</T>
                </Badge>
              </div>
            ))
          : null}
        {extraBuiltins.map((builtin) => (
          <div key={builtin.id} className="flex items-center gap-3 border-b px-4 py-2.5">
            <span className="min-w-0 truncate text-sm">{builtin.id}</span>
            <Badge variant="outline">
              <T>Built-in</T>
            </Badge>
            <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
              {builtin.description}
            </span>
            {installButton(builtin)}
          </div>
        ))}
        {showHidden && environmentId
          ? hiddenSkills.map((skill) => (
              <div
                key={skill.kind + ":" + skill.id}
                className="flex items-center gap-2 border-b px-4 py-2.5 last:border-b-0"
              >
                <span className="min-w-0 flex-1 text-sm wrap-anywhere">
                  {skill.id} · {market.names([skill.kind])}
                </span>
                <span className="shrink-0 text-muted-foreground text-xs">{gt`Delisted`}</span>
                <DelistedSkillAction
                  skill={skill}
                  environmentId={environmentId}
                  agents={market.names([skill.kind])}
                  refresh={() => market.refreshAgents([skill.kind], serverConfig?.cwd)}
                />
              </div>
            ))
          : null}
        {list.length === 0 &&
        extraBuiltins.length === 0 &&
        !showHidden &&
        !(showGuides && guides.length) ? (
          <p className="px-4 py-6 text-center text-muted-foreground text-sm">
            <T>Nothing here</T>
          </p>
        ) : (
          list.map((item) => {
            const install = selected ? installOf(item, selected.key) : undefined;
            const itemId = install && "id" in install.target ? install.target.id : null;
            const removed =
              section === "skills" &&
              removedSkills.find(
                (skill) => skill.kind === kind && skill.folders.includes(item.name),
              );
            const nameClass = cn(
              "min-w-0 flex-1 truncate text-sm",
              section === "skills" &&
                "@max-xl/skills:whitespace-normal @max-xl/skills:wrap-anywhere",
              install?.enabled === false && "text-muted-foreground",
            );
            return (
              <div
                key={item.key}
                className={cn(
                  capabilityRowClass,
                  section === "skills" &&
                    "@max-xl/skills:flex-wrap @max-xl/skills:gap-x-2 @max-xl/skills:gap-y-1 @max-xl/skills:px-3",
                )}
              >
                {/* Two servers of one name come from different plugins; the id tells them apart. */}
                {itemId && itemId !== item.name ? (
                  <SharedTooltipTrigger label={itemId} render={<span className={nameClass} />}>
                    {item.name}
                  </SharedTooltipTrigger>
                ) : (
                  <span className={nameClass}>{item.name}</span>
                )}
                <div
                  className={cn(
                    mcpDetailsClass,
                    section === "skills" &&
                      "@max-xl/skills:order-last @max-xl/skills:flex @max-xl/skills:w-full @max-xl/skills:flex-wrap @max-xl/skills:items-center @max-xl/skills:gap-2 @max-xl/skills:[&>:last-child]:ml-auto @max-xl/skills:[&>:last-child]:w-auto",
                  )}
                >
                  {removed ? (
                    <span className="shrink-0 text-muted-foreground text-xs">{gt`Delisted`}</span>
                  ) : null}
                  {item.differs ? (
                    <Badge variant="warning">
                      <T>Versions differ</T>
                    </Badge>
                  ) : null}
                  {builtinBadge(item.name)}
                  {section === "mcpServers" ? markFor(item) : null}
                  {section === "mcpServers" && environmentId && install?.enabled !== false ? (
                    <McpFailureBadge
                      environmentId={environmentId}
                      failures={mcpFailures.agent.get(item.name)}
                    />
                  ) : null}
                  <InstallIcons environmentId={environmentId} item={item} agents={agents} />
                  {tokensFor(item)}
                </div>
                {switchFor(section, item)}
                {removed && environmentId ? (
                  <DelistedSkillAction
                    skill={removed}
                    environmentId={environmentId}
                    agents={market.names([removed.kind])}
                    refresh={() => market.refreshAgents([removed.kind], serverConfig?.cwd)}
                  />
                ) : null}
                {section === "mcpServers" ? promoteMenu(item) : null}
              </div>
            );
          })
        )}
      </section>
      {larkMcpOpen && selected ? (
        <LarkMcpDialog
          agent={providerName(selected.provider)}
          onClose={() => setLarkMcpOpen(false)}
          onInstall={(url) => install(["lark-mcp"], url)}
        />
      ) : null}
    </VibeBossPage>
  );
}
