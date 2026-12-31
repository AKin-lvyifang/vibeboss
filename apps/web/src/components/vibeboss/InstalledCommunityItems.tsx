import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MarketDelistedSkill } from "@t3tools/contracts/vibeboss";
import { useGT } from "gt-react";
import { useState } from "react";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { MarketDialog, Warning } from "./community/SkillDialog";
import { syncedTarget } from "./community/community";

export function DelistedSkillAction({
  environmentId,
  skill,
  agents,
  refresh,
}: {
  environmentId: EnvironmentId;
  skill: MarketDelistedSkill;
  agents: string;
  refresh: () => void;
}) {
  const gt = useGT();
  const { id: name, kind, folders } = skill;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const market = vibeBossEnvironment.market;
  const canRemove = useAtomValue(market.remove.permissionAtom(environmentId));
  const remove = useAtomCommand(market.remove, { reportFailure: false });
  const undo = useAtomCommand(market.undoRemove, { reportFailure: false });
  const change = async (at?: string) => {
    if (busy) return;
    const input = { id: name, kinds: [kind] as const };
    setBusy(true);
    const applyChange = async () => {
      const result = at
        ? await undo({ environmentId, input: { ...input, at } })
        : await remove({ environmentId, input });
      if (
        result._tag !== "Success" ||
        result.value.results[0].failure ||
        !result.value.results[0].changed
      ) {
        toastManager.add({
          type: "error",
          title: `${agents} · ${gt`Something went wrong. Please try again.`}`,
        });
        return;
      }
      refresh();
      setConfirm(false);
      const when =
        "at" in result.value && typeof result.value.at === "string" ? result.value.at : undefined;
      const toastId = toastManager.add({
        type: "success",
        title: at
          ? gt`Restored “${{ name }}” for ${{ agents }}.`
          : gt`Removed “${{ name }}” from ${{ agents }}.`,
        ...(!at && when
          ? {
              actionProps: {
                children: gt`Undo`,
                onClick: () => {
                  toastManager.close(toastId);
                  void change(when);
                },
              },
            }
          : {}),
      });
    };
    return applyChange().finally(() => {
      setBusy(false);
    });
  };
  return (
    <>
      <Button
        size="sm"
        variant="ghost-destructive"
        disabled={busy || !canRemove}
        onClick={() => setConfirm(true)}
      >{gt`Uninstall`}</Button>
      {confirm ? (
        <MarketDialog
          small
          title={gt`Uninstall skill`}
          close={() => setConfirm(false)}
          footer={
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm(false)}
              >{gt`Cancel`}</Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => void change()}
              >{gt`Confirm uninstall`}</Button>
            </>
          }
        >
          <p>{gt`Uninstall “${{ name }}” from ${{ agents }}?`}</p>
          {folders.length > 1 ? <p>{folders.join(", ")}</p> : null}
          {syncedTarget(kind) ? (
            <Warning>{gt`This also uninstalls it on synced computers. You can undo it on this computer.`}</Warning>
          ) : null}
        </MarketDialog>
      ) : null}
    </>
  );
}
