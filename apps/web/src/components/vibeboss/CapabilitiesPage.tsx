import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ProviderInstanceId,
  VibeBossBuiltin,
  VibeBossCapabilitySection,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { ArrowDownWideNarrowIcon, ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { useContext, useState } from "react";

import { cn } from "~/lib/utils";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { primaryServerConfigAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  agentForInstance,
  agentUsage,
  builtinState,
  HIGH_USAGE_SHARE,
  installOf,
  type PageAgent,
  type PageInstall,
  type PageItem,
  pageAgents,
  missingBuiltins,
  pageItems,
  recommendedMissing,
  SECTIONS,
  setCapabilityInput,
} from "./CapabilitiesPage.logic";
import { LarkMcpDialog } from "./LarkMcpDialog";
import { ProviderIcon, providerName, useVibeBossState, VibeBossPage } from "./VibeBossShared";

type Filter = "all" | "shared" | "own" | "differs";

const SECTION_LABEL: Record<Exclude<VibeBossCapabilitySection, "mcpServers">, string | Msg> = {
  skills: msg`Skills`,
  plugins: msg`Plugins`,
};

const FILTER_LABEL: Record<Filter, string | Msg> = {
  all: msg({ context: "filter showing every item" })`All`,
  shared: msg({ context: "filter: installed for more than one agent" })`Shared`,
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

const formatNumber = (value: number) => value.toLocaleString();
const formatShare = (value: number, window: number) => `${((value / window) * 100).toFixed(1)}%`;

/** Selected agent in front; the rest tuck behind it and fan out on hover. */
function AgentStack(props: {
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
            <ProviderIcon provider={agent.provider} />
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
  const idsKey = instanceIds.join("\n");
  // Plain values: the React Compiler keeps them, and so the combined atom, while the ids hold.
  const queries =
    environmentId === null || idsKey === ""
      ? []
      : idsKey.split("\n").map((instanceId) => ({
          instanceId,
          atom: vibeBossEnvironment.capabilities({
            environmentId,
            input: { instanceId: instanceId as ProviderInstanceId },
          }),
        }));
  const combined = Atom.make((get) => queries.map((query) => get(query.atom)));
  const results = useAtomValue(combined);
  return {
    data: results.map((result) => AsyncResult.getOrElse(result, () => null)),
    errorOf: (instanceId: string) => {
      const result = results[queries.findIndex((query) => query.instanceId === instanceId)];
      return result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause) : null;
    },
    refresh: (instanceId: string) => {
      const query = queries.find((candidate) => candidate.instanceId === instanceId);
      if (query) registry.refresh(query.atom);
    },
  };
}

function InstallIcons(props: { item: PageItem; agents: ReadonlyArray<PageAgent> }) {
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
          <ProviderIcon provider={agent.provider} />
        </SharedTooltipTrigger>
      ))}
    </span>
  );
}

export function CapabilitiesPage() {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, data: vibeboss } = useVibeBossState();
  const { data, error, refresh } = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.capabilities({ environmentId, input: {} }),
  );
  const setCapability = useAtomCommand(vibeBossEnvironment.setCapability);
  const builtinsQuery = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.builtins({ environmentId, input: {} }),
  );
  const builtins = builtinsQuery.data;
  const installBuiltin = useAtomCommand(vibeBossEnvironment.installBuiltin);
  const [installing, setInstalling] = useState(false);
  const [larkMcpOpen, setLarkMcpOpen] = useState(false);
  const serverConfig = useAtomValue(primaryServerConfigAtom);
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
  const [section, setSection] = useState<VibeBossCapabilitySection>("skills");
  const [filter, setFilter] = useState<Filter>("all");
  const [byUsage, setByUsage] = useState(false);
  const [showTop, setShowTop] = useState(false);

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
  const recommended = recommendedMissing(builtins ?? null, kind);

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

  const usage = selected ? agentUsage(items, selected.key) : null;
  const extraBuiltins =
    filter === "all" ? missingBuiltins(builtins ?? null, items[section], section, kind) : [];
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
      <span className="flex w-8 justify-center">{control}</span>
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
      actions={
        selected ? (
          <AgentStack agents={agents} selected={selected.key} roles={roles} onSelect={setPicked} />
        ) : null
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
              {usage.top.map(({ section: target, item, tokens }) => (
                <div key={`${target}:${item.key}`} className="flex items-center gap-3 py-1 text-xs">
                  <span className="w-10 text-muted-foreground">{sectionLabel(target)}</span>
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  <span className="h-1 w-28 overflow-hidden rounded-full bg-muted max-sm:hidden">
                    <span
                      className="block h-full bg-primary"
                      style={{ width: `${(tokens / (usage.top[0]?.tokens ?? tokens)) * 100}%` }}
                    />
                  </span>
                  <span className="w-14 text-right tabular-nums">{formatNumber(tokens)}</span>
                  {switchFor(target, item)}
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
              <span className="text-muted-foreground">{items[key].length}</span>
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
        {recommended.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={installing}
            onClick={() => void install(recommended)}
          >
            {gt`Install recommended (${{ count: recommended.length }})`}
          </Button>
        ) : null}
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
      <section className="overflow-hidden rounded-xl border">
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
        {list.length === 0 && extraBuiltins.length === 0 ? (
          <p className="px-4 py-6 text-center text-muted-foreground text-sm">
            <T>Nothing here</T>
          </p>
        ) : (
          list.map((item) => {
            const install = selected ? installOf(item, selected.key) : undefined;
            const itemId = install && "id" in install.target ? install.target.id : null;
            const nameClass = cn(
              "min-w-0 flex-1 truncate text-sm",
              install?.enabled === false && "text-muted-foreground",
            );
            return (
              <div
                key={item.key}
                className="group/row flex items-center gap-3 border-b px-4 py-2.5 last:border-b-0"
              >
                {/* Two servers of one name come from different plugins; the id tells them apart. */}
                {itemId && itemId !== item.name ? (
                  <SharedTooltipTrigger label={itemId} render={<span className={nameClass} />}>
                    {item.name}
                  </SharedTooltipTrigger>
                ) : (
                  <span className={nameClass}>{item.name}</span>
                )}
                {item.differs ? (
                  <Badge variant="warning">
                    <T>Versions differ</T>
                  </Badge>
                ) : null}
                {builtinBadge(item.name)}
                <InstallIcons item={item} agents={agents} />
                {tokensFor(item)}
                {switchFor(section, item)}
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
