import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  ThreadId,
  type EnvironmentId,
  type RulesHistory,
  type RulesHistoryEntry,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { PendingSyncNotice } from "./RulesGuideCards";
import {
  ConversationSource,
  VersionHistoryPanel,
  useRestoreFailureNotice,
  type RestorePreview,
  type VersionHistoryItem,
} from "./VersionHistoryPanel";

/** Lead rules history with the changes each entry made; the page refreshes it after a save. */
export function useLeadRulesHistory(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null
      ? null
      : vibeBossEnvironment.rulesHistory({ environmentId, input: { includeChanges: true } }),
  );
}

function RuleSource(props: { readonly environmentId: EnvironmentId; readonly threadId: string }) {
  const gt = useGT();
  const navigate = useNavigate();
  const ref = { environmentId: props.environmentId, threadId: ThreadId.make(props.threadId) };
  const shell = useThreadShell(ref);
  return (
    <ConversationSource
      title={shell?.title ?? gt`A conversation no longer in the list`}
      onOpen={
        shell === null
          ? null
          : () =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(ref),
              })
      }
    />
  );
}

/**
 * What restoring a version would change, with the rules version it was compared against. It is read
 * again when the confirmation opens and whenever the rules change under it, such as after a save.
 */
function useRestorePreview(
  environmentId: EnvironmentId,
  versionId: string | null,
  current: { readonly version: string | null; readonly refresh: () => void },
  openedAt: number,
) {
  const query = useEnvironmentQuery(
    versionId === null
      ? null
      : vibeBossEnvironment.rulesHistory({ environmentId, input: { previewVersionId: versionId } }),
  );
  const { refresh, dataUpdatedAt, data } = query;
  const old = versionId !== null && dataUpdatedAt > 0 && dataUpdatedAt < openedAt;
  // The list and the preview disagree on "now": whichever is older is read again, so both.
  const mismatch =
    versionId !== null &&
    data !== null &&
    current.version !== null &&
    data.version !== current.version
      ? `${data.version}:${current.version}`
      : null;
  const refreshList = current.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a preview of an older "now" must not be confirmed; it is read again against the current rules
  useEffect(() => {
    if (old) refresh();
    if (mismatch !== null) {
      refresh();
      refreshList();
    }
  }, [old, mismatch, refresh, refreshList]);
  const stale = old || mismatch !== null;
  const preview = data?.restorePreview;
  if (versionId === null || stale || data === null || preview === undefined || query.isPending) {
    return null;
  }
  const members: RestorePreview["members"] = {
    ...preview.memberChanges,
    added: preview.memberChanges.added.map(readableMember),
    removed: preview.memberChanges.removed.map(readableMember),
  };
  return { preview: { ...preview, members } satisfies RestorePreview, version: data.version };
}

/** The server's member line without its internal id and field names. */
const readableMember = (line: string) =>
  line
    .replace(/ \[[^\]]+\]/, "")
    .replace(" · speed=standard", "")
    .replace(/ · (model|effort|speed)=/g, " · ");

/** Each change since the version before it, newest first; a restore names the version it brought back. */
function toItems(
  history: typeof RulesHistory.Type,
  environmentId: EnvironmentId,
  format: (at: string) => string,
  restoredTitle: (time: string | null) => string,
  titleOf: (entry: typeof RulesHistoryEntry.Type) => string,
): ReadonlyArray<VersionHistoryItem> {
  const entries = history.entries ?? [];
  const latest = entries[0];
  return entries.map((entry) => {
    const source = entries.find(
      (item) =>
        entry.restoredFromVersionId !== undefined &&
        item.restoreVersionId === entry.restoredFromVersionId,
    );
    return {
      ...entry,
      title:
        entry.kind === "restore"
          ? restoredTitle(source === undefined ? null : format(source.at))
          : titleOf(entry),
      // The earliest kept state: there is no change before it to show.
      ...(entry.isBaseline ? { added: [], removed: [], addedCount: 0, removedCount: 0 } : {}),
      time: format(entry.at),
      ...(entry.threadId === undefined
        ? {}
        : { source: <RuleSource environmentId={environmentId} threadId={entry.threadId} /> }),
      readOnly: false,
      sameAsCurrent:
        latest !== undefined &&
        latest.kind === "restore" &&
        latest.restoredFromVersionId !== undefined &&
        latest.restoredFromVersionId === entry.restoreVersionId,
    };
  });
}

/** The lead rules version list in the page's side panel, restoring rules and members together. */
export function LeadRulesHistoryAside(props: {
  readonly environmentId: EnvironmentId;
  readonly dirty: boolean;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
  readonly onClose: () => void;
  /** `synced` is false when some rule files still wait for a retry. */
  readonly onRestored: (synced: boolean) => void;
  /** The rules changed elsewhere since this page read them. */
  readonly onStale: () => void;
}) {
  const gt = useGT();
  const { environmentId } = props;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const history = useLeadRulesHistory(environmentId);
  const restore = useAtomCommand(vibeBossEnvironment.rulesRestore, { reportFailure: false });
  const noticeFailure = useRestoreFailureNotice();
  const canRestore = useAtomValue(vibeBossEnvironment.rulesRestore.permissionAtom(environmentId));
  const [confirming, setConfirming] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState(0);
  const [restoring, setRestoring] = useState(false);
  // The top entry before the last restore: the one above it now is what the restore added.
  const [freshAfter, setFreshAfter] = useState<string | null>(null);
  const [unsynced, setUnsynced] = useState<ReadonlyArray<string> | null>(null);
  const entries = history.data?.entries ?? [];
  const confirmingVersion = entries.find((entry) => entry.id === confirming)?.restoreVersionId;
  const previewed = useRestorePreview(
    environmentId,
    confirmingVersion ?? null,
    { version: history.data?.version ?? null, refresh: history.refresh },
    openedAt,
  );

  const titleOf = (entry: typeof RulesHistoryEntry.Type) => {
    if (entry.isBaseline) return gt`Earliest kept version`;
    switch (entry.kind) {
      case "manual":
        return gt({ context: "lead rules history: the user saved them" })`Saved by hand`;
      case "append":
        return gt`Appended by the lead`;
      case "confirmedDraft":
        return gt`Guided writing`;
      case "restore":
      case "unknown":
        return gt`Source not recorded`;
    }
  };
  const items =
    history.data === null
      ? []
      : toItems(
          history.data,
          environmentId,
          (at) => formatDayAwareTimestamp(at, timestampFormat),
          (time) =>
            time === null
              ? gt`Restored an earlier version`
              : gt`Restored the version from ${{ time }}`,
          titleOf,
        );

  // Restores against the version the preview was compared with: if the rules changed since, the
  // server refuses and the confirmation reads the new difference.
  const run = async (id: string) => {
    const entry = entries.find((item) => item.id === id);
    if (entry?.restoreVersionId == null || previewed === null || props.dirty) return;
    setRestoring(true);
    const result = await restore({
      environmentId,
      input: { versionId: entry.restoreVersionId, expectedVersion: previewed.version },
    });
    setRestoring(false);
    history.refresh();
    if (result._tag !== "Success") {
      if (noticeFailure(result)) props.onStale();
      setOpenedAt(Date.now());
      return;
    }
    setConfirming(null);
    setUnsynced(result.value.pendingFiles.length > 0 ? result.value.pendingFiles : null);
    setFreshAfter(entries[0]?.id ?? "");
    setTimeout(() => setFreshAfter(null), 2500);
    props.onRestored(result.value.pendingFiles.length === 0);
  };

  return (
    <VersionHistoryPanel
      title={<T>Lead rules history</T>}
      onClose={props.onClose}
      items={items}
      loading={history.isPending}
      error={history.error}
      dirty={props.dirty}
      onSave={props.onSave}
      onDiscard={props.onDiscard}
      canRestore={canRestore}
      confirming={confirming}
      onConfirmingChange={(id) => {
        setOpenedAt(Date.now());
        setConfirming(id);
      }}
      preview={previewed?.preview ?? null}
      restoring={restoring}
      onRestore={(id) => void run(id)}
      fresh={freshAfter !== null && items[0]?.id !== freshAfter ? (items[0]?.id ?? null) : null}
      notice={
        unsynced === null ? null : (
          <PendingSyncNotice
            key={unsynced.join("\n")}
            environmentId={environmentId}
            files={unsynced}
          />
        )
      }
    />
  );
}
