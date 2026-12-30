import {
  lastProjectSyncAt,
  type MergedProjectFolder,
  type PairedMemorySync,
} from "@t3tools/client-runtime/state/vibeboss-project-folders";
import type { SyncState } from "@t3tools/contracts/vibebossSync";
import { useGT } from "gt-react";
import { ChevronDownIcon, LaptopIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { ProjectFavicon } from "../ProjectFavicon";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { controlText, issueText } from "./sync/syncText";

function LastProjectSync({ state, pairId }: { state: SyncState; pairId: string }) {
  const { environmentId, historyVersion: version } = state;
  const [next, setNext] = useState<{ version: string; cursor: string; number: number }>();
  const [at, setAt] = useState<string | null>(null);
  const current = next?.version === version ? next : undefined;
  const page = useEnvironmentQuery(
    vibeBossEnvironment.sync.history({
      environmentId,
      input: { version, limit: 100, ...(current && { cursor: current.cursor }) },
    }),
  );
  if (page.error !== null) return null;
  if (page.data) {
    const match = lastProjectSyncAt(page.data.entries, pairId);
    const number = current?.number ?? 1;
    if (!match && page.data.nextCursor && number < 3) {
      setNext({ version, cursor: page.data.nextCursor, number: number + 1 });
    } else if (at !== match) {
      setAt(match);
    }
  }
  return at ? (
    <time className="shrink-0" dateTime={at}>
      <RelativeTime timestamp={at} />
    </time>
  ) : null;
}

export function MemorySyncBar({
  folders,
  selected,
  onSelect,
  state,
  sync,
}: {
  folders: readonly MergedProjectFolder[];
  selected: MergedProjectFolder;
  onSelect: (folder: MergedProjectFolder) => void;
  state: SyncState;
  sync: PairedMemorySync;
}) {
  const gt = useGT();
  const label = sync.status === "paused" ? gt`Sync paused` : controlText(gt, sync.status);
  const names = folders.every((folder) => folder.name === selected.name)
    ? gt`${{ folder: selected.name }} (${{ machines: folders.map((folder) => folder.machine).join(" ↔ ") }})`
    : folders.map((folder) => folder.name).join(" ↔ ");
  const tip =
    sync.status !== "paused"
      ? names
      : sync.issue
        ? issueText(gt, state, null, sync.issue)
        : gt`Sync is paused. Files stay on every environment.`;
  const inspect = gt`View local memory by computer`;
  return (
    <>
      <SharedTooltipTrigger
        label={tip}
        render={<span className="flex min-w-0 flex-1 items-center gap-1.5" />}
      >
        <RefreshCwIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0",
            sync.status === "paused" ? "text-warning-foreground" : "text-success",
          )}
        />
        <span className="truncate">
          <strong>{label}</strong> · <bdi>{names}</bdi>
        </span>
      </SharedTooltipTrigger>
      <LastProjectSync
        key={`${state.environmentId}:${sync.pairId}`}
        state={state}
        pairId={sync.pairId}
      />
      <Menu>
        <SharedTooltipTrigger
          label={inspect}
          render={
            <MenuTrigger
              aria-label={`${inspect} · ${selected.machine}`}
              render={<Button variant="ghost-muted" size="xs" />}
            />
          }
        >
          <LaptopIcon aria-hidden data-icon="inline-start" />
          <span className="max-w-32 truncate @max-md/merged-memory:max-w-24" dir="auto">
            {selected.machine}
          </span>
          <ChevronDownIcon aria-hidden data-icon="inline-end" />
        </SharedTooltipTrigger>
        <MenuPopup align="end">
          <div className="w-68">
            <MenuGroup>
              <MenuGroupLabel>{gt`View folders by computer`}</MenuGroupLabel>
              <MenuRadioGroup
                value={selected.key}
                onValueChange={(key) => {
                  const folder = folders.find((item) => item.key === key);
                  if (folder) onSelect(folder);
                }}
              >
                {folders.map((folder) => (
                  <MenuRadioItem key={folder.key} value={folder.key} closeOnClick>
                    <span className="flex items-center gap-2">
                      <ProjectFavicon
                        project={folder.project}
                        monogramTitle={folder.name}
                        className="size-4 shrink-0"
                      />
                      <span className="min-w-0 flex-1 wrap-anywhere">
                        <bdi>{folder.name}</bdi>
                        <span className="flex items-center gap-1 text-muted-foreground text-2xs">
                          <LaptopIcon aria-hidden className="size-3" />
                          <span className="min-w-0">
                            <bdi>{folder.machine}</bdi>{" "}
                            <span className="whitespace-nowrap">· {label}</span>
                          </span>
                        </span>
                      </span>
                      <span className="size-4">
                        <MenuRadioItemIndicator />
                      </span>
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </div>
        </MenuPopup>
      </Menu>
    </>
  );
}
