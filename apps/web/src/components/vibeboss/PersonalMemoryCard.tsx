import { useNavigate } from "@tanstack/react-router";
import {
  textGeneratorForSelection,
  type EnvironmentId,
  type VibeBossConfig,
  type VibeBossMemoryApi,
  type VibeBossPersonalMemoryLogEntry,
  type VibeBossPersonalMemoryRunMode,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { HistoryIcon, MoonIcon, MessagesSquareIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { useTextGenerationTargets } from "../../textGenerators";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { ModelSelect } from "./MemberFields";
import { ProviderSelect } from "./VibeBossShared";

const SOFT_LIMIT = 6000;
const POLL_MS = 2000;

/** Whether personal memory has an API model it can run generate and tidy with. */
export function usePersonalMemoryApiReady(
  environmentId: EnvironmentId,
  api: VibeBossMemoryApi | undefined,
): boolean {
  const textGenerators = useEnvironmentSettings(
    environmentId,
    (settings) => settings.textGenerators,
  );
  return (
    api !== undefined &&
    api.model !== "" &&
    textGeneratorForSelection({ textGenerators }, api.generatorId)?.enabled === true
  );
}

/** The personal memory state the server keeps: when it was tidied, a run under way, its log. */
export function usePersonalMemoryState(environmentId: EnvironmentId) {
  return useEnvironmentQuery(vibeBossEnvironment.personalMemory({ environmentId, input: {} }));
}

/** When personal memory was last tidied, or that it never was. */
export function PersonalMemoryTidied(props: { readonly lastTidyAt: string | null | undefined }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return props.lastTidyAt ? (
    <T>
      Tidied <Var>{formatDayAwareTimestamp(props.lastTidyAt, timestampFormat)}</Var>
    </T>
  ) : (
    <T>Not tidied yet</T>
  );
}

/** Personal memory: the text itself, building and tidying it, and saving it. */
export function PersonalMemoryCard(props: {
  readonly environmentId: EnvironmentId;
  readonly config: VibeBossConfig;
  readonly dirty: boolean;
  readonly onChange: (text: string) => void;
  readonly onSave: () => void;
  /** Drops the unsaved edit; the saved text shows again. */
  readonly onDiscard: () => void;
  /** Saves pending edits before a run reads the saved text. */
  readonly beforeRun: () => Promise<boolean>;
  /** A run or an agent changed the saved text. */
  readonly onChanged: () => void;
  readonly onOpenHistory: () => void;
  /** No API model yet: runs ask for one first. */
  readonly onChooseModel: () => void;
}) {
  const gt = useGT();
  const state = usePersonalMemoryState(props.environmentId);
  const run = useAtomCommand(vibeBossEnvironment.runPersonalMemory);
  const [starting, setStarting] = useState(false);
  const running = state.data?.running ?? null;
  const isRunning = running !== null;
  const text = props.config.sharedRules ?? "";
  const apiReady = usePersonalMemoryApiReady(props.environmentId, props.config.memoryApi);
  const { refresh } = state;
  const { onChanged } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server runs generate and tidy in the background; poll its progress until it ends
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      clearInterval(timer);
      refresh();
      onChanged();
    };
  }, [isRunning, refresh, onChanged]);

  const start = async (mode: VibeBossPersonalMemoryRunMode) => {
    if (!apiReady) {
      props.onChooseModel();
      return;
    }
    setStarting(true);
    if (await props.beforeRun()) {
      await run({ environmentId: props.environmentId, input: { mode } });
      refresh();
    }
    setStarting(false);
  };

  const busy = starting || running !== null;
  const progress =
    running === null ? null : running.phase === "merging" ? (
      <T>Writing personal memory</T>
    ) : (
      <T>
        Reading conversations <Var>{running.done}</Var> / <Var>{running.total}</Var>
      </T>
    );

  if (text.trim() === "" && running === null && !props.dirty) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-xl border px-6 py-20 text-center">
        <UserRoundIcon aria-hidden className="size-7 text-muted-foreground" />
        <h2 className="font-medium text-base">
          <T>No personal memory yet</T>
        </h2>
        <div className="flex items-center gap-2">
          <Button disabled={busy} onClick={() => void start("generate")}>
            <MessagesSquareIcon />
            <T>Build from past conversations</T>
          </Button>
          <Button variant="outline" onClick={() => props.onChange(`# ${gt`About me`}\n\n`)}>
            <T>Write it myself</T>
          </Button>
        </div>
        {state.data?.lastError ? (
          <p className="text-destructive text-sm">{state.data.lastError}</p>
        ) : state.data?.lastNotice ? (
          <p className="text-muted-foreground text-sm">{state.data.lastNotice}</p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex min-h-11 items-center gap-2 border-b bg-muted/40 py-1.5 pr-2 pl-4 text-muted-foreground text-xs">
        <span className={text.length > SOFT_LIMIT ? "text-warning tabular-nums" : "tabular-nums"}>
          <T>
            <Var>{text.length.toLocaleString()}</Var> / <Var>{SOFT_LIMIT.toLocaleString()}</Var>{" "}
            characters
          </T>
        </span>
        <span aria-hidden>·</span>
        {progress !== null ? (
          <span className="flex items-center gap-1.5">
            <Spinner />
            {progress}
          </span>
        ) : state.data?.lastError ? (
          <span className="truncate text-destructive">{state.data.lastError}</span>
        ) : state.data?.lastNotice ? (
          <span>{state.data.lastNotice}</span>
        ) : (
          <span>
            <PersonalMemoryTidied lastTidyAt={state.data?.lastTidyAt} />
          </span>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={props.onOpenHistory}>
          <HistoryIcon />
          <T>History</T>
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void start("tidy")}>
          <MoonIcon />
          <T>Tidy</T>
        </Button>
        {props.dirty ? (
          <>
            <Button size="sm" variant="ghost" onClick={props.onDiscard}>
              <T>Discard</T>
            </Button>
            <Button size="sm" onClick={props.onSave}>
              <T>Save</T>
            </Button>
          </>
        ) : null}
      </div>
      <div className="p-3">
        <Textarea
          aria-label={gt`Personal memory`}
          fill
          className="h-96"
          value={text}
          onChange={(event) => props.onChange(event.target.value)}
        />
      </div>
    </div>
  );
}

/** The text generators from Settings and their models; agents are not offered. */
export function MemoryApiFields(props: {
  readonly environmentId: EnvironmentId;
  readonly value: VibeBossMemoryApi | undefined;
  readonly onChange: (value: VibeBossMemoryApi) => void;
}) {
  const navigate = useNavigate();
  const settings = useEnvironmentSettings(props.environmentId);
  const { providers } = useTextGenerationTargets({
    environmentId: props.environmentId,
    settings,
    providers: [],
    projectId: null,
    selections:
      props.value === undefined
        ? []
        : [{ instanceId: props.value.generatorId, model: props.value.model }],
  });
  if (providers.length === 0) {
    return (
      <Button variant="outline" onClick={() => void navigate({ to: "/settings/providers" })}>
        <T>Add an API in Settings</T>
      </Button>
    );
  }
  const generatorId = props.value?.generatorId ?? providers[0]!.instanceId;
  const provider = providers.find((item) => item.instanceId === generatorId);
  return (
    <>
      <ProviderSelect
        value={generatorId}
        providers={providers}
        onChange={(id) => {
          const next = providers.find((item) => item.instanceId === id);
          if (next)
            props.onChange({ generatorId: next.instanceId, model: next.models[0]?.slug ?? "" });
        }}
      />
      <ModelSelect
        provider={provider}
        value={props.value?.model ?? ""}
        onChange={(model) => props.onChange({ generatorId, model })}
      />
    </>
  );
}

export function PersonalMemoryHistory(props: {
  readonly entries: ReadonlyArray<VibeBossPersonalMemoryLogEntry>;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (props.entries.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <T>No changes yet</T>
      </p>
    );
  }
  const who = (entry: VibeBossPersonalMemoryLogEntry) => {
    switch (entry.author) {
      case "agent":
        return gt({ context: "the lead agent that wrote personal memory" })`Lead`;
      case "user":
        return gt({ context: "personal memory history: the user changed it by hand" })`You`;
      case "tidy":
        return gt`Tidy`;
      case "generate":
        return gt`Built from conversations`;
    }
  };
  const detail = (entry: VibeBossPersonalMemoryLogEntry) =>
    entry.conversations === undefined
      ? entry.source
      : gt`${{ count: entry.conversations }} conversations · ${{ model: entry.source }}`;
  return (
    <div className="flex flex-col divide-y">
      {props.entries.map((entry) => (
        <div key={entry.id} className="flex flex-col gap-1.5 py-3">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">{who(entry)}</span>
            <span className="flex-1" />
            <span className="text-muted-foreground text-xs tabular-nums">
              {formatDayAwareTimestamp(entry.at, timestampFormat)}
            </span>
          </div>
          {detail(entry) === "" ? null : (
            <span className="truncate text-muted-foreground text-xs">{detail(entry)}</span>
          )}
          {entry.added.map((line) => (
            <span
              key={`+${line}`}
              className="whitespace-pre-wrap rounded bg-success/10 px-2 font-mono text-xs leading-6"
            >
              {line}
            </span>
          ))}
          {entry.removed.map((line) => (
            <span
              key={`-${line}`}
              className="whitespace-pre-wrap rounded bg-destructive/10 px-2 font-mono text-muted-foreground text-xs leading-6 line-through"
            >
              {line}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
