import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import {
  ThreadId,
  textGeneratorForSelection,
  type EnvironmentId,
  type VibeBossConfig,
  type VibeBossMemoryApi,
  type VibeBossPersonalMemoryLogEntry,
  type VibeBossPersonalMemoryRunMode,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { HistoryIcon, MoonIcon, MessagesSquareIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { useTextGenerationTargets } from "../../textGenerators";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { isConfigConflict } from "../../vibebossConfigEdits";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { VibeBossNoTextGenerator } from "../settings/VibeBossGeneratorManagement";
import { ModelSelect } from "./MemberFields";
import { PendingSyncNotice } from "./RulesGuideCards";
import { ProviderSelect } from "./VibeBossShared";
import {
  ConversationSource,
  VersionHistoryPanel,
  useRestoreFailureNotice,
  type VersionHistoryItem,
} from "./VersionHistoryPanel";

import { useVibeBossTaskRefresh } from "./useVibeBossTaskRefresh";

const SOFT_LIMIT = 6000;
/** The server lists this many history entries by default and keeps at most HISTORY_KEPT. */
const HISTORY_PAGE = 100;
const HISTORY_KEPT = 500;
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
  readonly historyOpen: boolean;
  /** No API model yet: runs ask for one first. */
  readonly onChooseModel: () => void;
}) {
  const gt = useGT();
  const state = usePersonalMemoryState(props.environmentId);
  const run = useAtomCommand(vibeBossEnvironment.runPersonalMemory);
  const canRun = useAtomValue(
    vibeBossEnvironment.runPersonalMemory.permissionAtom(props.environmentId),
  );
  const resolve = useAtomCommand(vibeBossEnvironment.resolvePersonalMemoryPreview, {
    reportFailure: false,
  });
  const canResolve = useAtomValue(
    vibeBossEnvironment.resolvePersonalMemoryPreview.permissionAtom(props.environmentId),
  );
  const preview = state.data?.preview;
  const [resolving, setResolving] = useState(false);
  const [starting, setStarting] = useState(false);
  const running = state.data?.running ?? null;
  const text = props.config.sharedRules ?? "";
  const apiReady = usePersonalMemoryApiReady(props.environmentId, props.config.memoryApi);
  const { refresh } = state;

  useVibeBossTaskRefresh({
    scope: props.environmentId,
    active: state.data === null ? null : running !== null,
    intervalMs: POLL_MS,
    refresh: () => {
      if (!state.isPending) refresh();
    },
    onFinished: props.onChanged,
  });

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

  const busy = starting || running !== null || resolving;
  const decide = async (action: "apply" | "discard") => {
    if (!preview || !canResolve || busy || props.dirty) return;
    setResolving(true);
    const result = await resolve({
      environmentId: props.environmentId,
      input: { previewId: preview.id, expectedRevision: preview.baseRevision, action },
    });
    refresh();
    props.onChanged();
    setResolving(false);
    if (result._tag === "Success") {
      if (action === "apply")
        toastManager.add({ type: "success", title: gt`Personal memory saved` });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        isConfigConflict(error)
          ? { type: "warning", title: gt`This preview is out of date. Generate a new one.` }
          : {
              type: "error",
              title: gt`Could not update personal memory`,
              description: error instanceof Error ? error.message : undefined,
            },
      );
    }
  };
  // An agent may have changed it since the page read the list.
  const openHistory = () => {
    if (!props.historyOpen) refresh();
    props.onOpenHistory();
  };
  const progress =
    running === null ? null : running.phase === "merging" ? (
      running.mode === "generate" ? (
        <T>Generating personal memory</T>
      ) : (
        <T>Tidying personal memory</T>
      )
    ) : (
      <T>
        Reading <Var>{running.conversations}</Var> conversations (batch <Var>{running.done}</Var> /{" "}
        <Var>{running.total}</Var>)
      </T>
    );

  if (preview && !props.dirty) {
    return (
      <div className="overflow-hidden rounded-xl border">
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
          <h2 className="font-medium text-sm">
            <T>Personal memory preview</T>
          </h2>
          <span className="text-muted-foreground text-xs tabular-nums">
            {gt`Generated facts · ${{ count: preview.count }}`}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {resolving ? <Spinner /> : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !canResolve}
              onClick={() => void decide("discard")}
            >
              <T>Discard</T>
            </Button>
            <Button size="sm" disabled={busy || !canResolve} onClick={() => void decide("apply")}>
              <T>Write to memory</T>
            </Button>
          </div>
        </div>
        <div className="max-h-96 overflow-auto whitespace-pre-wrap px-4 py-3 text-sm leading-6 wrap-anywhere">
          {preview.text}
        </div>
        {text.trim() ? (
          <details className="border-t px-4 py-3 text-sm">
            <summary className="cursor-pointer text-muted-foreground">
              <T>Current personal memory</T>
            </summary>
            <div className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap leading-6 wrap-anywhere">
              {text}
            </div>
          </details>
        ) : null}
      </div>
    );
  }

  if (text.trim() === "" && running === null && !props.dirty) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-xl border px-6 py-20 text-center">
        <UserRoundIcon aria-hidden className="size-7 text-muted-foreground" />
        <h2 className="font-medium text-base">
          <T>No personal memory yet</T>
        </h2>
        <div className="flex items-center gap-2">
          <Button disabled={busy || !canRun} onClick={() => void start("generate")}>
            <MessagesSquareIcon />
            <T>Build from past conversations</T>
          </Button>
          <Button variant="outline" onClick={() => props.onChange(`# ${gt`About me`}\n\n`)}>
            <T>Write it myself</T>
          </Button>
          {(state.data?.log.length ?? 0) > 0 ? (
            <Button variant="ghost" onClick={openHistory}>
              <HistoryIcon />
              <T context="version history of personal memory">History</T>
            </Button>
          ) : null}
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
      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b bg-muted/40 py-1.5 pr-2 pl-4 text-muted-foreground text-xs">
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
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={props.historyOpen}
          data-pressed={props.historyOpen ? "" : undefined}
          onClick={openHistory}
        >
          <HistoryIcon />
          <T context="version history of personal memory">History</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !canRun || !!preview}
          onClick={() => void start("generate")}
        >
          <MessagesSquareIcon />
          <T context="rebuild personal memory from conversations">Regenerate</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !canRun || !!preview}
          onClick={() => void start("tidy")}
        >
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
          readOnly={busy}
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
      <VibeBossNoTextGenerator
        onOpenSettings={() => void navigate({ to: "/settings/providers" })}
      />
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

/** Personal memory's version list in the side panel: who changed it, how, and a way back. */
export function PersonalMemoryHistoryAside(props: {
  readonly environmentId: EnvironmentId;
  readonly dirty: boolean;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
  readonly onClose: () => void;
  /** The saved text changed: the editor reads it again. */
  readonly onRestored: () => void;
  /** A version to light up, such as the one a memory card wrote. */
  readonly highlight?: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId } = props;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  // The page's own read: saves and runs refresh it, so its revision is "now".
  const current = usePersonalMemoryState(environmentId);
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const longer = useEnvironmentQuery(
    limit === HISTORY_PAGE
      ? null
      : vibeBossEnvironment.personalMemory({ environmentId, input: { limit } }),
  );
  // The longer list last shown: it stays while the next page loads, so the list and its scroll
  // position hold and the new entries land below.
  const [shownLonger, setShownLonger] = useState<ReadonlyArray<VibeBossPersonalMemoryLogEntry>>([]);
  if (longer.data !== null && longer.data.log !== shownLonger) setShownLonger(longer.data.log);
  const loadingMore = limit !== HISTORY_PAGE && longer.data === null;
  const nowRevision = current.data?.revision ?? null;
  const restore = useAtomCommand(vibeBossEnvironment.restorePersonalMemory, {
    reportFailure: false,
  });
  const noticeFailure = useRestoreFailureNotice();
  const canRestore = useAtomValue(
    vibeBossEnvironment.restorePersonalMemory.permissionAtom(environmentId),
  );
  const [confirming, setConfirming] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [freshAfter, setFreshAfter] = useState<string | null>(null);
  const [unsynced, setUnsynced] = useState<ReadonlyArray<string> | null>(null);
  const preview = useEnvironmentQuery(
    confirming === null
      ? null
      : vibeBossEnvironment.personalMemory({
          environmentId,
          input: { previewEntryId: confirming },
        }),
  );
  // Reads that disagree on the revision: whichever is older is read again, so all of them.
  const longerStale =
    longer.data !== null && nowRevision !== null && longer.data.revision !== nowRevision
      ? `${longer.data.revision}:${nowRevision}`
      : null;
  const previewStale =
    preview.data !== null && nowRevision !== null && preview.data.revision !== nowRevision
      ? `${preview.data.revision}:${nowRevision}`
      : null;
  const { refresh: refreshLonger } = longer;
  const { refresh: refreshPreview } = preview;
  const { refresh: refreshCurrent } = current;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- personal memory changed after these were read (a save, a run, an agent); read them again
  useEffect(() => {
    if (longerStale !== null) refreshLonger();
    if (previewStale !== null) refreshPreview();
    if (longerStale !== null || previewStale !== null) refreshCurrent();
  }, [longerStale, previewStale, refreshLonger, refreshPreview, refreshCurrent]);
  const previewed =
    preview.isPending || previewStale !== null || preview.data?.restorePreview === undefined
      ? null
      : { preview: preview.data.restorePreview, revision: preview.data.revision };
  const log =
    limit === HISTORY_PAGE
      ? (current.data?.log ?? [])
      : (longer.data?.log ?? (shownLonger.length > 0 ? shownLonger : (current.data?.log ?? [])));
  const latest = log[0];
  const format = (at: string) => formatDayAwareTimestamp(at, timestampFormat);

  const titleOf = (entry: VibeBossPersonalMemoryLogEntry) => {
    if (entry.action === "restore") {
      const from = log.find((item) => item.id === entry.restoredFromId);
      return from === undefined
        ? gt`Restored an earlier version`
        : gt`Restored the version from ${{ time: format(from.at) }}`;
    }
    if (entry.action === "baseline") return gt`When history started`;
    switch (entry.author) {
      case "agent":
        return gt`Changed by the lead`;
      case "user":
        return gt({ context: "personal memory history: the user saved it" })`Saved by hand`;
      case "tidy":
        return gt`Tidy`;
      case "generate":
        return gt`Built from conversations`;
    }
  };
  const sourceOf = (entry: VibeBossPersonalMemoryLogEntry): ReactNode => {
    if (entry.author === "agent" && entry.source !== "") {
      const { threadId } = entry;
      return (
        <ConversationSource
          title={entry.source}
          onOpen={
            threadId === undefined
              ? null
              : () =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams({
                      environmentId,
                      threadId: ThreadId.make(threadId),
                    }),
                  })
          }
        />
      );
    }
    if (entry.conversations !== undefined) {
      return (
        <span className="truncate">
          {gt`${{ count: entry.conversations }} conversations · ${{ model: entry.source }}`}
        </span>
      );
    }
    return entry.source === "" ? undefined : <span className="truncate">{entry.source}</span>;
  };
  const items = log.map((entry): VersionHistoryItem => ({
    id: entry.id,
    title: titleOf(entry),
    time: format(entry.at),
    source: sourceOf(entry),
    added: entry.added,
    removed: entry.removed,
    addedCount: entry.added.length,
    removedCount: entry.removed.length,
    readOnly: !entry.canRestore,
    sameAsCurrent:
      latest !== undefined && latest.action === "restore" && latest.restoredFromId === entry.id,
  }));

  // Restores against the revision the preview was compared with: if personal memory changed since,
  // the server refuses and the confirmation reads the new difference.
  const run = async (entryId: string) => {
    if (previewed === null || props.dirty) return;
    setRestoring(true);
    const result = await restore({
      environmentId,
      input: { entryId, expectedRevision: previewed.revision },
    });
    setRestoring(false);
    current.refresh();
    if (result._tag !== "Success") {
      if (noticeFailure(result)) props.onRestored();
      refreshPreview();
      return;
    }
    setConfirming(null);
    setUnsynced(result.value.pendingFiles.length > 0 ? result.value.pendingFiles : null);
    setFreshAfter(latest?.id ?? "");
    setTimeout(() => setFreshAfter(null), 2500);
    props.onRestored();
    if (result.value.pendingFiles.length === 0) {
      toastManager.add({ type: "success", title: gt`Personal memory restored` });
    }
  };

  return (
    <VersionHistoryPanel
      title={<T>Personal memory history</T>}
      onClose={props.onClose}
      items={items}
      loading={current.isPending}
      error={longer.error ?? current.error}
      dirty={props.dirty}
      onSave={props.onSave}
      onDiscard={props.onDiscard}
      canRestore={canRestore}
      confirming={confirming}
      onConfirmingChange={setConfirming}
      preview={previewed?.preview ?? null}
      restoring={restoring}
      onRestore={(id) => void run(id)}
      fresh={
        freshAfter !== null && items[0]?.id !== freshAfter
          ? (items[0]?.id ?? null)
          : (props.highlight ?? null)
      }
      notice={
        unsynced === null ? null : (
          <PendingSyncNotice
            key={unsynced.join("\n")}
            environmentId={environmentId}
            files={unsynced}
          />
        )
      }
      more={
        loadingMore || (log.length >= limit && limit < HISTORY_KEPT) ? (
          <div className="flex justify-center py-3">
            <Button
              size="xs"
              variant="ghost"
              disabled={loadingMore}
              onClick={() => setLimit(Math.min(limit + HISTORY_PAGE, HISTORY_KEPT))}
            >
              {loadingMore ? <Spinner /> : null}
              <T>Load earlier entries</T>
            </Button>
          </div>
        ) : null
      }
    />
  );
}
