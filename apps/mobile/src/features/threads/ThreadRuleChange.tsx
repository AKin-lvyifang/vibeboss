import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  readChangeDraft,
  isMemorySaved,
  readRulesWritten,
  readRulesDraft,
} from "@t3tools/client-runtime/rules-guide";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { useAtomCommand } from "../../state/use-atom-command";

export function ThreadRuleChange({
  entry,
  environmentId,
  threadId,
}: {
  entry: Extract<ThreadFeedEntry, { type: "rule-change" }>;
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const detail = useEnvironmentQuery(
    orchestrationEnvironment.turnItem({
      environmentId,
      input: { threadId: entry.sourceThreadId, itemId: entry.itemId, revision: entry.revision },
    }),
  );
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const confirm = useAtomCommand(vibeBossEnvironment.confirmDraft);
  const permitted = useAtomValue(vibeBossEnvironment.confirmDraft.permissionAtom(environmentId));
  const gt = useGT();
  const item = detail.data?.item;
  if (item?.type !== "dynamic_tool") return null;
  const draft = readChangeDraft(entry.tool, item.output);
  if (!draft) {
    if (entry.tool === "memory" && isMemorySaved(item.output))
      return (
        <Text>
          <T>Personal memory saved</T>
        </Text>
      );
    if (entry.tool === "propose")
      return <Text selectable>{readRulesDraft(item.output)?.leadRules}</Text>;
    const written = readRulesWritten(item.output);
    return written ? (
      <View>
        <Text>
          <T>Lead rules saved</T>
        </Text>
        {written.pendingFiles.length > 0 && (
          <Text selectable>{written.pendingFiles.join("\n")}</Text>
        )}
      </View>
    ) : null;
  }
  return (
    <View className="my-1 gap-2 rounded-lg border border-border p-3">
      <Text>
        {entry.tool === "memory" ? <T>Personal memory draft</T> : <T>Lead rules draft</T>}
      </Text>
      <Text selectable>{draft.changes || <T>No changes</T>}</Text>
      {saved === draft.draftId && (
        <Text>
          {entry.tool === "memory" ? <T>Personal memory saved</T> : <T>Lead rules saved</T>}
        </Text>
      )}
      {entry.sourceThreadId === threadId && permitted && saved !== draft.draftId && (
        <Button
          label={gt`Confirm draft`}
          size="compact"
          disabled={busy}
          onPress={async () => {
            setBusy(true);
            const result = await confirm({
              environmentId,
              input: { threadId, draftId: draft.draftId },
            });
            setBusy(false);
            if (result._tag === "Success") setSaved(draft.draftId);
            else {
              const cause = squashAtomCommandFailure(result);
              Dialog.alert(
                gt`Could not send confirmation`,
                cause instanceof Error ? cause.message : undefined,
              );
            }
          }}
        />
      )}
    </View>
  );
}
