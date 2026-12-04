import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, RulesSaved, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale } from "gt-react";
import { CheckIcon, ScanSearchIcon } from "lucide-react";
import { use, useState } from "react";

import { useTurnItemDetail } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { setRulesPage } from "../../vibebossRuleReviewStore";
import { PersonalMemoryEntryLink } from "./PersonalMemoryEntryLink";
import {
  readChangeDraft,
  isMemorySaved,
  readRulesDraft,
  readRulesRead,
  readRulesWritten,
} from "@t3tools/client-runtime/rules-guide";
import { TimelineRowCtx, type TimelineRow } from "../chat/timelineRowContext";
import { Button } from "../ui/button";
import { providerName, useEnabledProviders } from "./VibeBossShared";

const LEAD_TAB = "lead-rules";

/**
 * Rule files a save or restore could not write yet; retrying syncs the saved version again.
 * Shows that it went through once every file is in sync.
 */
export function PendingSyncNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly files: ReadonlyArray<string>;
}) {
  const syncRules = useAtomCommand(vibeBossEnvironment.syncRules);
  const [files, setFiles] = useState(props.files);
  const [busy, setBusy] = useState(false);
  if (files.length === 0) {
    return (
      <p className="text-success text-xs">
        <T>Synced.</T>
      </p>
    );
  }
  const retry = async () => {
    setBusy(true);
    const result = await syncRules({ environmentId: props.environmentId, input: {} });
    setBusy(false);
    if (result._tag !== "Success") return;
    setFiles(result.value.state.files.filter((file) => !file.inSync).map((file) => file.agentPath));
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/8 px-3 py-2 text-sm">
      <p>
        <T>These rule files are not synced yet:</T>
      </p>
      <ul className="flex flex-col gap-0.5 font-mono text-muted-foreground text-xs">
        {files.map((file) => (
          <li key={file} className="truncate">
            {file}
          </li>
        ))}
      </ul>
      <div>
        <Button size="xs" variant="outline" disabled={busy} onClick={retry}>
          <T>Retry sync</T>
        </Button>
      </div>
    </div>
  );
}

function useAgentName() {
  const providers = useEnabledProviders();
  return (instanceId: string) => {
    const provider = providers.find((item) => item.instanceId === instanceId);
    if (!provider) return instanceId;
    return (
      provider.displayName ??
      (provider.driver === "antigravity" ? "Antigravity" : providerName(provider))
    );
  };
}

/** What the guide found before asking anything: the agents installed and the team size. */
function RulesDetectedLine(props: {
  readonly providerIds: ReadonlyArray<string>;
  readonly memberCount: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const agentName = useAgentName();
  // Chinese lists read better joined by 、 alone than with a final 和.
  const names = new Intl.ListFormat(locale, {
    type: "conjunction",
    style: locale.startsWith("zh") ? "narrow" : "long",
  }).format(props.providerIds.map(agentName));
  const count = props.memberCount;
  return (
    <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
      <ScanSearchIcon className="size-3.5 shrink-0" />
      {gt`Detected ${{ names }} · ${plural({ count }, { one: "1 member now", other: part`${{ count }} members now` })}`}
    </p>
  );
}

/** The team and lead rules stored by older versions of the guide. */
function RulesDraftCard(props: {
  readonly members: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly providerInstanceId: string;
    readonly note: string;
  }>;
  readonly leadRules: string;
}) {
  const agentName = useAgentName();
  return (
    <div className="overflow-hidden rounded-xl border bg-card text-sm">
      <div className="border-b bg-muted/40 px-3 py-1.5 font-medium text-xs">
        <T>Draft</T>
      </div>
      {props.members.length > 0 ? (
        <div className="px-3 py-2">
          <div className="mb-1 text-muted-foreground text-xs">
            <T>Members</T>
          </div>
          <table className="w-full text-xs">
            <tbody>
              {props.members.map((member) => (
                <tr key={member.id} className="border-t first:border-t-0">
                  <td className="py-1.5 pe-3 font-mono whitespace-nowrap">@{member.name}</td>
                  <td className="py-1.5 pe-3 whitespace-nowrap">
                    {agentName(member.providerInstanceId)}
                  </td>
                  <td className="py-1.5 text-muted-foreground">{member.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="border-t px-3 py-2">
        <div className="mb-1 text-muted-foreground text-xs">
          <T>Lead rules</T>
        </div>
        <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-6">
          {props.leadRules}
        </pre>
      </div>
    </div>
  );
}

/** After the guide wrote the rules: what changed, a way back, and files still to sync. */
function RulesWrittenReceipt(props: {
  readonly environmentId: EnvironmentId;
  readonly version: string;
  readonly pendingFiles: ReadonlyArray<string>;
  readonly append: boolean;
}) {
  const navigate = useNavigate();
  const restore = useAtomCommand(vibeBossEnvironment.rulesRestore);
  const history = useEnvironmentQuery(
    vibeBossEnvironment.rulesHistory({ environmentId: props.environmentId, input: {} }),
  );
  const [busy, setBusy] = useState(false);
  const [restored, setRestored] = useState<ReadonlyArray<string> | null>(null);
  const previous =
    [...(history.data?.versions ?? [])].toSorted((a, b) => b.at.localeCompare(a.at))[0] ?? null;

  // Pinned to the version this card wrote, so an older card cannot undo a later change.
  const restorePrevious = async () => {
    if (previous === null) return;
    setBusy(true);
    const result = await restore({
      environmentId: props.environmentId,
      input: { versionId: previous.id, expectedVersion: props.version },
    });
    setBusy(false);
    history.refresh();
    if (result._tag === "Success") setRestored(result.value.pendingFiles);
  };

  const open = () => {
    setRulesPage({ tab: LEAD_TAB });
    void navigate({ to: "/rules" });
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card px-3 py-2.5 text-sm">
      {restored !== null && restored.length > 0 ? null : (
        <p className="flex items-center gap-2">
          <CheckIcon className="size-4 shrink-0 text-success" />
          {restored === null ? (
            props.append ? (
              <T>Lead rules saved</T>
            ) : (
              <T>Members and lead rules written.</T>
            )
          ) : (
            <T>Members and lead rules restored.</T>
          )}
        </p>
      )}
      <div className="flex gap-1">
        {restored === null ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || previous === null}
            onClick={restorePrevious}
          >
            <T>Restore previous</T>
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={open}>
          <T>Take a look</T>
        </Button>
      </div>
      {restored === null && props.pendingFiles.length > 0 ? (
        <PendingSyncNotice environmentId={props.environmentId} files={props.pendingFiles} />
      ) : null}
      {restored !== null && restored.length > 0 ? (
        <PendingSyncNotice environmentId={props.environmentId} files={restored} />
      ) : null}
    </div>
  );
}

function ChangeDraftCard(props: {
  draftId: string;
  changes: string;
  memory: boolean;
  threadId: ThreadId;
  environmentId: EnvironmentId;
  canOperate: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<typeof RulesSaved.Type | null>();
  const confirm = useAtomCommand(vibeBossEnvironment.confirmDraft);
  const permitted = useAtomValue(
    vibeBossEnvironment.confirmDraft.permissionAtom(props.environmentId),
  );
  return (
    <div className="space-y-2 rounded-xl border bg-card px-3 py-2 text-sm">
      <strong>{props.memory ? <T>Personal memory draft</T> : <T>Lead rules draft</T>}</strong>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">
        {props.changes || <T>No changes</T>}
      </pre>
      {saved === null && <T>Personal memory saved</T>}
      {saved && (
        <RulesWrittenReceipt environmentId={props.environmentId} {...saved} append={false} />
      )}
      {props.canOperate && permitted && saved === undefined && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const result = await confirm({
              environmentId: props.environmentId,
              input: { threadId: props.threadId, draftId: props.draftId },
            });
            if (result._tag === "Success") setSaved(result.value);
            else {
              const failure = squashAtomCommandFailure(result);
              setError(failure instanceof Error ? failure.message : "");
            }
            setBusy(false);
          }}
        >
          <T>Confirm draft</T>
        </Button>
      )}
      {error !== null && <p role="alert">{error || <T>Could not send confirmation</T>}</p>}
    </div>
  );
}

/** The lead's rule-guide tool calls, read in full from the stored turn item. */
export function RulesGuideTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "vibeboss-rules" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const environmentId = ctx.activeThreadEnvironmentId;
  const detail = useTurnItemDetail(
    {
      environmentId,
      threadId: row.sourceThreadId,
      itemId: row.itemId,
      revision: row.revision,
    },
    ctx.turnItemSource?.detail,
  );
  const item = detail.data?.item;
  const output = item?.type === "dynamic_tool" ? item.output : undefined;
  if (output === undefined) return null;
  const change = readChangeDraft(row.tool, output);
  if (change)
    return (
      <ChangeDraftCard
        {...change}
        memory={row.tool === "memory"}
        key={change.draftId}
        threadId={row.sourceThreadId}
        environmentId={environmentId}
        canOperate={ctx.canOperateThread && ctx.threadRef?.threadId === row.sourceThreadId}
      />
    );
  if (row.tool === "memory")
    return isMemorySaved(output) ? (
      <p className="flex items-center gap-2 text-sm">
        <T>Personal memory saved</T>
        <PersonalMemoryEntryLink environmentId={environmentId} />
      </p>
    ) : null;
  if (row.tool === "read") {
    const read = readRulesRead(output);
    return read === null ? null : (
      <RulesDetectedLine
        providerIds={read.detectedProviders.map((provider) => provider.id)}
        memberCount={read.memberCount}
      />
    );
  }
  if (row.tool === "propose") {
    const draft = readRulesDraft(output);
    return draft === null ? null : (
      <RulesDraftCard members={draft.members} leadRules={draft.leadRules} />
    );
  }
  const written = readRulesWritten(output);
  return written === null ? null : (
    <RulesWrittenReceipt
      environmentId={environmentId}
      version={written.version}
      pendingFiles={written.pendingFiles}
      append={row.tool === "append"}
    />
  );
}
