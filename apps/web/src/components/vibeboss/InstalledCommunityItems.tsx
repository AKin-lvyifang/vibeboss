import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MarketDelistedSkill } from "@t3tools/contracts/vibeboss";
import type { PluginInstalled } from "@t3tools/contracts/vibebossPlugins";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { useState } from "react";
import { isElectron } from "../../env";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Source } from "./community/Catalog";
import { InstalledPluginDetails, RemovePluginDialog } from "./community/PluginDialog";
import { MarketDialog, Warning } from "./community/SkillDialog";
import { syncedTarget } from "./community/community";
import { useRemovePlugin } from "./community/useCommunityPlugins";
import { usePluginActivation } from "./plugins/PluginActivation";
import { PluginIcon } from "./plugins/PluginNavigation";
import { usePluginText } from "./plugins/usePlugins";

const plugins = vibeBossEnvironment.plugins;

export function InstalledPlugins({
  environmentId,
  items,
}: {
  environmentId: EnvironmentId;
  items: readonly PluginInstalled[];
}) {
  const gt = useGT();
  const text = usePluginText();
  const navigate = useNavigate();
  const canToggle = useAtomValue(plugins.setEnabled.permissionAtom(environmentId));
  const canRemove = useAtomValue(plugins.remove.permissionAtom(environmentId));
  const activation = usePluginActivation(environmentId);
  const remove = useRemovePlugin(environmentId);
  const [dialog, setDialog] = useState<{ mode: "detail" | "remove"; id: string }>();
  const [busy, setBusy] = useState<string>();
  const current = items.find((entry) => entry.plugin.id === dialog?.id);
  const close = () => setDialog(undefined);
  const change = async (entry: PluginInstalled, enabled?: boolean) => {
    if (busy) return;
    const { id } = entry.plugin;
    setBusy(id);
    const applyChange = async () => {
      if (enabled === undefined) {
        await remove(entry.plugin);
        close();
      } else {
        await activation.change(entry.plugin, enabled);
      }
    };
    return applyChange()
      .catch(() => {
        toastManager.add({ type: "error", title: gt`Something went wrong. Please try again.` });
      })
      .finally(() => {
        setBusy(undefined);
      });
  };
  return (
    <section className="@container/installed overflow-hidden rounded-xl border">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <PuzzleIcon className="size-4 text-muted-foreground" />
        <h2 className="font-medium text-sm">{gt`VibeBoss plugins`}</h2>
        <span className="text-muted-foreground text-xs tabular-nums">{items.length}</span>
      </div>
      {items.map((entry) => {
        const { plugin, enabled, delisted, blockedReason } = entry;
        const { id, label } = plugin;
        const name = text(plugin.name);
        const local = delisted || label === "trial" || !!blockedReason;
        return (
          <div
            key={id}
            className="flex min-w-0 flex-wrap items-center gap-3 border-b px-4 py-2.5 last:border-b-0 @max-sm/installed:gap-2 @max-sm/installed:px-3"
          >
            <PluginIcon plugin={{ id }} className="size-4 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-1 items-center gap-2 @max-md/installed:flex-col @max-md/installed:items-start @max-md/installed:gap-0.5">
              <button
                type="button"
                className="min-w-0 max-w-full truncate text-left text-sm hover:underline"
                onClick={() =>
                  local
                    ? setDialog({ mode: "detail", id })
                    : void navigate({
                        to: "/community",
                        search: { tab: "plugins", plugin: id, environmentId },
                      })
                }
              >
                {name}
              </button>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
                <Source label={label} />
                {delisted ? <span>{gt`Delisted`}</span> : null}
                {blockedReason ? <span>{gt`Blocked`}</span> : null}
              </div>
            </div>
            <Switch
              size="sm"
              aria-label={name}
              checked={enabled}
              disabled={
                !!busy ||
                !canToggle ||
                !!blockedReason ||
                (!enabled && plugin.runtime === "process" && !isElectron)
              }
              onCheckedChange={(value) => void change(entry, value)}
            />
            <Button
              size="sm"
              variant="ghost-destructive"
              disabled={!!busy || !canRemove}
              aria-label={gt`Uninstall ${{ name }}`}
              onClick={() => setDialog({ mode: "remove", id })}
            >{gt`Uninstall`}</Button>
            {activation.feedback(entry)}
          </div>
        );
      })}
      {current && dialog?.mode === "detail" ? (
        <InstalledPluginDetails entry={current} close={close} />
      ) : null}
      {current && dialog?.mode === "remove" ? (
        <RemovePluginDialog
          name={text(current.plugin.name)}
          busy={!!busy}
          cancel={close}
          confirm={() => void change(current)}
        />
      ) : null}
    </section>
  );
}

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
