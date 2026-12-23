import type { McpServerConfig } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { GaugeIcon, LockIcon, LockOpenIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import {
  draftConfig,
  draftOf,
  draftProblem,
  keepsSavedValue,
  newVariableDraft,
  type McpServerDraft,
  type McpVariableDraft,
} from "@t3tools/client-runtime/mcp-server-form";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  installOf,
  missingValues,
  type PageAgent,
  type PageInstall,
  type PageItem,
  type PromoteSource,
  promotionSplit,
  receivesUnified,
  unifiedNameOf,
} from "./CapabilitiesPage.logic";
import { AsideField, ProviderIcon, providerName, VibeBossAside } from "./VibeBossShared";

export type UnifiedPanelMode =
  | { readonly kind: "add" }
  | {
      readonly kind: "edit";
      readonly name: string;
      readonly config: McpServerConfig;
      /** Brought back without its secrets: saving them turns it on. */
      readonly enableOnSave?: boolean;
    }
  | {
      readonly kind: "promote";
      readonly item: PageItem;
      readonly sources: ReadonlyArray<PromoteSource>;
      readonly from: string;
    };

export interface UnifiedSubmit {
  readonly name: string;
  readonly config: McpServerConfig;
  /** Own copies to switch off once it's saved. */
  readonly close: ReadonlyArray<PageInstall>;
}

const commandLineOf = (draft: McpServerDraft) =>
  [draft.command, ...draft.args.split("\n").filter((arg) => arg.length > 0)].join(" ");

function initialDraft(mode: UnifiedPanelMode, from: string): McpServerDraft {
  switch (mode.kind) {
    case "add":
      return { ...draftOf(""), variables: [newVariableDraft()] };
    case "edit":
      return draftOf(mode.name, mode.config.transport);
    case "promote": {
      const source = mode.sources.find((candidate) => candidate.key === from);
      return draftOf(unifiedNameOf(mode.item.name), source?.server.transport);
    }
  }
}

/** Adding, editing or promoting a unified MCP server, in the page's side panel. */
export function UnifiedMcpPanel(props: {
  readonly mode: UnifiedPanelMode;
  readonly agents: ReadonlyArray<PageAgent>;
  /** Unified server names already taken. */
  readonly names: ReadonlySet<string>;
  /** Its estimated cost per turn, when an agent has measured the same server. */
  readonly tokensOf: (name: string) => number | null;
  readonly onClose: () => void;
  /** Resolves with an error to show, or null once saved. */
  readonly onSubmit: (submit: UnifiedSubmit) => Promise<string | null>;
}) {
  const gt = useGT();
  const { mode, agents } = props;
  const [from, setFrom] = useState(mode.kind === "promote" ? mode.from : "");
  const [draft, setDraft] = useState(() => initialDraft(mode, from));
  const [commandLine, setCommandLine] = useState(() => commandLineOf(draft));
  const [closeOwn, setCloseOwn] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const promote = mode.kind === "promote" ? mode : null;
  const source = promote?.sources.find((candidate) => candidate.key === from);
  const locked = promote !== null;
  const update = (patch: Partial<McpServerDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const updateVariable = (id: number, patch: Partial<McpVariableDraft>) =>
    update({
      variables: draft.variables.map((variable) =>
        variable.id === id ? { ...variable, ...patch } : variable,
      ),
    });
  const pickSource = (key: string) => {
    setFrom(key);
    const next = initialDraft(mode, key);
    setDraft(next);
    setCommandLine(commandLineOf(next));
  };

  // One field holds the whole command line; it splits into command and arguments only once edited.
  const parts = commandLine.trim().split(/\s+/).filter(Boolean);
  const edited =
    draft.kind === "stdio" && commandLine !== commandLineOf(initialDraft(mode, from))
      ? { command: parts[0] ?? "", args: parts.slice(1).join("\n") }
      : {};
  // Environment variables and headers keep their secrets apart: after a switch of connection no
  // saved value carries over, and every one has to be entered again.
  const savedKind = mode.kind === "edit" ? mode.config.transport.type : null;
  const kindChanged = savedKind !== null && draft.kind !== savedKind;
  const effective: McpServerDraft = {
    ...draft,
    ...edited,
    ...("command" in edited ? { savedArgs: undefined } : {}),
    variables: draft.variables
      .filter((variable) => variable.name.trim().length > 0 || variable.value.length > 0)
      .map(({ savedAs, ...variable }) =>
        kindChanged || savedAs === undefined ? variable : { ...variable, savedAs },
      ),
  } as McpServerDraft;
  const taken = new Set(
    [...props.names].filter((name) => mode.kind !== "edit" || name !== mode.name),
  );
  const draftIssue = draftProblem(effective, taken);
  const name = effective.name.trim();
  const previous = mode.kind === "edit" ? mode.config : undefined;
  // The same rule the page applies before any write: an empty value counts as missing unless the
  // saved server still keeps it, whether or not the row is marked sensitive.
  const missingList = missingValues(draftConfig(effective, previous), previous);
  const missing = missingList.join(", ");
  const problem =
    draftIssue ??
    (missingList.length > 0
      ? ({ field: "variable", id: -1, reason: "value" } as const)
      : undefined);

  const message = (() => {
    if (!problem) return null;
    switch (problem.field) {
      case "name":
        if (name.length === 0) return null;
        return problem.reason === "taken"
          ? gt`Unified servers already have ${{ name }}`
          : gt`Use lowercase letters, digits, - and _, starting with a letter`;
      case "command":
        return null;
      case "url":
        return problem.reason === "missing" ? null : gt`Enter an http:// or https:// URL`;
      case "variable":
        return problem.reason === "name"
          ? gt`Names can't have spaces`
          : problem.reason === "duplicate"
            ? gt`A name is used twice`
            : promote
              ? gt`Fill in ${{ names: missing }} to make it unified`
              : gt`Fill in ${{ names: missing }}, or remove the row`;
      default:
        return null;
    }
  })();

  const transport = draftConfig(effective).transport;
  const reach = agents.filter((agent) => receivesUnified(agent, transport));
  const split = promote ? promotionSplit(promote.item, agents, transport) : null;
  const tokens = promote
    ? (installOf(promote.item, source?.agent.key ?? "")?.tokens ?? props.tokensOf(name))
    : props.tokensOf(name);
  const unreachedLabel = (agent: PageAgent) =>
    gt`VibeBoss can only hand ${{ agent: providerName(agent.provider) }} MCP servers it starts by command`;
  const names = (list: ReadonlyArray<PageAgent>) =>
    list.map((agent) => providerName(agent.provider)).join(gt({ context: "list separator" })`, `);
  const closeAgents = (split?.close ?? []).flatMap((install) => {
    const agent = agents.find((candidate) => candidate.key === install.agent);
    return agent ? [agent] : [];
  });

  const submit = async () => {
    if (problem) return;
    setSaving(true);
    setFailure(null);
    const error = await props.onSubmit({
      name,
      config: draftConfig(effective, previous),
      close: closeOwn ? (split?.close ?? []) : [],
    });
    setSaving(false);
    if (error !== null) setFailure(error);
  };

  const sourceLabel = ({ agent, variant }: PromoteSource) =>
    variant === "cli"
      ? gt`${{ agent: providerName(agent.provider) }} (CLI)`
      : variant === "app"
        ? gt`${{ agent: providerName(agent.provider) }} (app)`
        : providerName(agent.provider);

  const http = draft.kind === "http";
  const title =
    mode.kind === "add"
      ? gt`Add a unified server`
      : mode.kind === "edit"
        ? gt`Edit unified server`
        : gt`Make unified`;

  return (
    <VibeBossAside
      title={title}
      onClose={props.onClose}
      footer={
        <>
          <span className="min-w-0 flex-1 text-destructive-foreground text-xs">
            {failure ?? message}
          </span>
          <Button variant="outline" size="sm" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            disabled={problem !== undefined || saving}
            aria-busy={saving}
            onClick={() => void submit()}
          >
            {mode.kind === "edit" && mode.enableOnSave ? (
              <T>Save and turn on</T>
            ) : mode.kind === "edit" ? (
              <T>Save</T>
            ) : mode.kind === "promote" ? (
              <T>Make unified</T>
            ) : (
              <T context="verb, adds a unified MCP server">Add</T>
            )}
          </Button>
        </>
      }
    >
      {promote ? (
        <AsideField label={<T context="where a server's config is taken from">From</T>}>
          {promote.sources.length > 1 ? (
            <Select
              value={from}
              onValueChange={(value) => {
                if (value !== null) pickSource(value);
              }}
            >
              <SelectTrigger aria-label={gt`Take the config from`} size="sm">
                <SelectValue>
                  {source ? (
                    <span className="flex items-center gap-2">
                      <ProviderIcon provider={source.agent.provider} />
                      {sourceLabel(source)}
                    </span>
                  ) : null}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {promote.sources.map((candidate) => (
                  <SelectItem key={candidate.key} value={candidate.key}>
                    <span className="flex items-center gap-2">
                      <ProviderIcon provider={candidate.agent.provider} />
                      {sourceLabel(candidate)}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : source ? (
            <span className="flex items-center gap-2 text-sm">
              <ProviderIcon provider={source.agent.provider} />
              {gt`${{ agent: providerName(source.agent.provider) }}'s config`}
            </span>
          ) : null}
        </AsideField>
      ) : null}
      <AsideField label={<T>Name</T>}>
        <Input
          value={draft.name}
          disabled={mode.kind !== "add"}
          autoComplete="off"
          spellCheck={false}
          placeholder={gt`Starts with a lowercase letter, like github`}
          onChange={(event) => update({ name: event.target.value })}
        />
      </AsideField>
      <AsideField label={<T>Connection</T>}>
        {locked ? (
          <Input
            disabled
            value={
              http
                ? gt({ context: "MCP connection kind" })`URL`
                : gt({ context: "MCP connection kind" })`Command`
            }
          />
        ) : (
          <ToggleGroup
            value={[draft.kind]}
            onValueChange={(value) => {
              const kind = value[0];
              if (kind === "stdio" || kind === "http") update({ kind });
            }}
          >
            <ToggleGroupItem value="stdio">
              <T context="MCP connection kind">Command</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="http">
              <T context="MCP connection kind">URL</T>
            </ToggleGroupItem>
          </ToggleGroup>
        )}
      </AsideField>
      <AsideField label={http ? <T context="MCP connection kind">URL</T> : <T>Start command</T>}>
        {http ? (
          <Input
            value={draft.url}
            disabled={locked}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://"
            onChange={(event) => update({ url: event.target.value })}
          />
        ) : (
          <Input
            value={commandLine}
            disabled={locked}
            autoComplete="off"
            spellCheck={false}
            // oxlint-disable-next-line t3code/no-untranslated-copy -- an example command, which stays English
            placeholder="npx -y @playwright/mcp@latest"
            onChange={(event) => setCommandLine(event.target.value)}
          />
        )}
      </AsideField>
      {draft.variables.length > 0 || !locked ? (
        <AsideField label={http ? <T>Headers</T> : <T>Environment variables</T>}>
          {draft.variables.map((variable) => {
            const saved = !kindChanged && keepsSavedValue(variable);
            return (
              <div key={variable.id} className="flex items-center gap-1.5">
                <Input
                  size="sm"
                  className="w-36 shrink-0"
                  value={variable.name}
                  disabled={locked}
                  autoComplete="off"
                  spellCheck={false}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- example names, which stay English
                  placeholder={http ? "Authorization" : "API_KEY"}
                  aria-label={http ? gt`Header name` : gt`Variable name`}
                  onChange={(event) => updateVariable(variable.id, { name: event.target.value })}
                />
                <Input
                  size="sm"
                  className="min-w-0 flex-1"
                  type={variable.sensitive ? "password" : "text"}
                  value={variable.value}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    saved
                      ? gt`Saved, leave empty to keep`
                      : locked && variable.sensitive
                        ? gt`Enter it again`
                        : gt`Value`
                  }
                  aria-label={gt`Value of ${{ name: variable.name }}`}
                  onChange={(event) => updateVariable(variable.id, { value: event.target.value })}
                />
                <SharedTooltipTrigger
                  label={
                    variable.sensitive
                      ? gt`Sensitive: kept in the secret store`
                      : gt`Not sensitive: written in the config`
                  }
                  render={<span />}
                >
                  <Toggle
                    size="sm"
                    pressed={variable.sensitive}
                    // A saved secret turns plain only once its value is typed again.
                    disabled={saved}
                    aria-label={gt`Sensitive`}
                    onPressedChange={(pressed) =>
                      updateVariable(variable.id, { sensitive: pressed })
                    }
                  >
                    {variable.sensitive ? <LockIcon /> : <LockOpenIcon />}
                  </Toggle>
                </SharedTooltipTrigger>
                {locked ? null : (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Remove this row`}
                    onClick={() =>
                      update({ variables: draft.variables.filter(({ id }) => id !== variable.id) })
                    }
                  >
                    <XIcon />
                  </Button>
                )}
              </div>
            );
          })}
          {locked ? null : (
            <div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => update({ variables: [...draft.variables, newVariableDraft()] })}
              >
                <PlusIcon />
                <T>Add a row</T>
              </Button>
            </div>
          )}
        </AsideField>
      ) : null}
      <AsideField label={<T context="the agents a unified server goes to">Sent to</T>}>
        <div className="flex items-center gap-1.5">
          {agents.map((agent) => {
            const reached = reach.includes(agent);
            return (
              <SharedTooltipTrigger
                key={agent.key}
                label={reached ? providerName(agent.provider) : unreachedLabel(agent)}
                render={<span className={reached ? undefined : "opacity-30 grayscale"} />}
              >
                <ProviderIcon provider={agent.provider} />
              </SharedTooltipTrigger>
            );
          })}
          <span className="ml-1 text-muted-foreground text-xs">
            {reach.length === agents.length
              ? gt`All agents`
              : gt`${{ count: reach.length }} / ${{ total: agents.length }} agents`}
          </span>
        </div>
      </AsideField>
      {promote && closeAgents.length > 0 ? (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={closeOwn} onCheckedChange={(checked) => setCloseOwn(checked)} />
          <span className="flex flex-col gap-0.5">
            {gt`Also turn off ${{ agents: names(closeAgents) }}'s own copy`}
            {split && split.keep.length > 0 ? (
              <span className="text-muted-foreground text-xs">
                {gt`${{ agents: names(split.keep) }} can't receive unified servers and keeps its own`}
              </span>
            ) : null}
          </span>
        </label>
      ) : null}
      {promote && source && source.server.dropped.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          {gt`VibeBoss doesn't keep these settings: ${{ settings: source.server.dropped.join(", ") }}.`}
        </p>
      ) : null}
      <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <GaugeIcon className="size-3.5" />
        {tokens === null
          ? gt`Its context cost shows after a session has used it`
          : gt`Each agent that receives it carries about ${{ tokens: tokens.toLocaleString() }} more tokens per turn`}
      </p>
    </VibeBossAside>
  );
}
