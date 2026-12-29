import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  ArrowLeftRightIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  InfoIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { SettingsSection } from "../../settings/settingsLayout";
import { Button, InlineButton } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { SyncEmpty, SyncMachineIcon } from "./SyncParts";
import {
  deviceLabel,
  projectIn,
  type SyncPair,
  type SyncProject,
  unpairedProjects,
} from "./syncState";
import { listNames } from "./syncText";
import type { LoadedSync } from "./useSync";

const GRID = {
  pair: "@lg/sync:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1fr)_7.5rem]",
  merged: "@lg/sync:grid-cols-[minmax(0,1fr)_7.5rem]",
  many: "@lg/sync:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7.5rem]",
};

function PairRow(props: {
  readonly sync: LoadedSync;
  readonly pair: SyncPair;
  readonly layout: keyof typeof GRID;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { sync, pair, layout } = props;
  const { state, catalog } = sync;
  const ordered = state.devices.flatMap(
    (device) => pair.projects.find((ref) => ref.environmentId === device.environmentId) ?? [],
  );
  const names = ordered.map((ref) => projectIn(catalog, ref)?.title ?? pair.title);
  const title = layout === "pair" ? (names[0] ?? pair.title) : pair.title;
  const syncing = state.enabled
    ? ordered.filter(
        (ref) =>
          state.devices.find((device) => device.environmentId === ref.environmentId)?.included,
      )
    : ordered;
  const where = listNames(
    locale,
    syncing.map((ref) => deviceLabel(state, ref.environmentId)),
  );
  const paused = state.enabled && pair.enabled && syncing.length < 2;
  const setScope = (enabled: boolean) =>
    void sync.saveProject({
      pairId: pair.pairId,
      title: pair.title,
      enabled,
      projects: pair.projects,
    });
  return (
    <div
      className={cn(
        "grid min-h-12 grid-cols-[minmax(0,1fr)_7rem] items-center gap-x-2 border-border/50 border-t px-3 py-2 first:border-t-0 sm:px-4",
        GRID[layout],
      )}
    >
      <div
        className={cn(
          "col-start-1 row-start-1 flex min-w-0 text-sm",
          !pair.enabled && "opacity-60",
        )}
      >
        <InlineButton
          className="min-w-0 shrink"
          aria-label={gt`View project ${{ name: title }}`}
          onClick={props.onOpen}
        >
          <span className="flex min-w-0 items-center gap-2">
            <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate" dir="auto">
              {title}
            </span>
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </span>
        </InlineButton>
      </div>
      {layout === "pair" ? (
        <>
          <ArrowLeftRightIcon
            aria-hidden
            className="hidden size-3.5 text-muted-foreground @lg/sync:block"
          />
          <span
            className={cn(
              "col-start-1 row-start-2 flex min-w-0 items-center gap-1.5 ps-6 text-muted-foreground text-xs @lg/sync:col-start-auto @lg/sync:row-start-auto @lg/sync:gap-2 @lg/sync:ps-0 @lg/sync:text-foreground @lg/sync:text-sm",
              !pair.enabled && "opacity-60",
            )}
          >
            <ArrowLeftRightIcon aria-hidden className="size-3 shrink-0 @lg/sync:hidden" />
            <FolderIcon
              aria-hidden
              className="hidden size-4 shrink-0 text-muted-foreground @lg/sync:block"
            />
            <span className="min-w-0 truncate" dir="auto">
              {names[1] ?? pair.title}
            </span>
          </span>
        </>
      ) : layout === "many" ? (
        <div className="col-start-1 row-start-2 flex min-w-0 ps-6 text-xs @lg/sync:col-start-auto @lg/sync:row-start-auto @lg/sync:ps-0">
          <InlineButton
            tone="muted"
            className="min-w-0 shrink"
            aria-label={gt`Choose environments for ${{ name: title }}`}
            onClick={props.onOpen}
          >
            <span className="flex min-w-0 items-center gap-1">
              <span className="min-w-0 truncate">
                {paused ? gt`Paused · ${{ names: where }}` : where}
              </span>
              <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
            </span>
          </InlineButton>
        </div>
      ) : null}
      <div
        className={cn(
          "col-start-2 row-start-1 w-28 justify-self-end @lg/sync:col-start-auto @lg/sync:row-start-auto",
          layout !== "merged" && "row-span-2 @lg/sync:row-span-1",
        )}
      >
        <Select
          value={pair.enabled ? "on" : "off"}
          disabled={sync.locked}
          onValueChange={(value) => setScope(value === "on")}
        >
          <SelectTrigger
            size="sm"
            className="w-full min-w-0"
            aria-label={gt`Sync scope of ${{ name: title }}`}
          >
            <SelectValue>
              {(value) =>
                value === "on"
                  ? gt({ context: "project setting: is synced" })`Sync`
                  : gt`Don’t sync`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="on">
              {gt({ context: "project setting: is synced" })`Sync`}
            </SelectItem>
            <SelectItem value="off">{gt`Don’t sync`}</SelectItem>
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}

export function SyncProjects(props: {
  readonly sync: LoadedSync;
  readonly onEdit: (pair: SyncPair) => void;
  readonly onPair: (project: SyncProject) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { sync } = props;
  const { state, catalog } = sync;
  const [filter, setFilter] = useState<"paired" | "waiting">("paired");
  const waiting = catalog === null ? [] : unpairedProjects(state, catalog);
  const layout = state.devices.length > 2 ? "many" : state.lastMerge === null ? "pair" : "merged";
  const [first, second] = state.devices;
  const head = "flex min-w-0 items-center gap-2 truncate";
  return (
    <div className="space-y-2.5">
      <SettingsSection
        title={gt`Projects`}
        headerAction={
          <ToggleGroup
            aria-label={gt`Project pairing`}
            value={[filter]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "paired" || value === "waiting") setFilter(value);
            }}
          >
            <Toggle value="paired">{gt`Paired ${{ count: state.pairs.length }}`}</Toggle>
            <Toggle value="waiting">{gt`Not paired ${{ count: waiting.length }}`}</Toggle>
          </ToggleGroup>
        }
      >
        {filter === "waiting" ? (
          waiting.length === 0 ? (
            <SyncEmpty icon={CheckCheckIcon} title={gt`All projects are paired`} />
          ) : (
            <div>
              {waiting.map((project) => (
                <div
                  key={`${project.environmentId}:${project.projectId}`}
                  className="flex items-center gap-2.5 border-border/50 border-t px-3 py-2.5 first:border-t-0 sm:px-4"
                >
                  <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-sm" dir="auto">
                      {project.title}
                    </p>
                    <p className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
                      <SyncMachineIcon environmentId={project.environmentId} />
                      <span className="truncate">{deviceLabel(state, project.environmentId)}</span>
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={gt`Pair ${{ name: project.title }} manually`}
                    disabled={sync.locked || state.devices.length < 2}
                    onClick={() => props.onPair(project)}
                  >
                    {gt`Pair manually`}
                  </Button>
                </div>
              ))}
            </div>
          )
        ) : state.pairs.length === 0 ? (
          <SyncEmpty icon={FolderIcon} title={gt`No paired projects yet`} />
        ) : (
          <div>
            <div
              className={cn(
                "hidden min-h-9 items-center gap-x-2 rounded-t-xl bg-muted/30 px-3 text-muted-foreground text-xs sm:px-4 @lg/sync:grid",
                GRID[layout],
              )}
            >
              {layout === "pair" && first !== undefined && second !== undefined ? (
                <>
                  <span className={head}>
                    <SyncMachineIcon environmentId={first.environmentId} />
                    <span className="truncate">{first.label}</span>
                  </span>
                  <span />
                  <span className={head}>
                    <SyncMachineIcon environmentId={second.environmentId} />
                    <span className="truncate">{second.label}</span>
                  </span>
                </>
              ) : (
                <span>{gt`Project name`}</span>
              )}
              {layout === "many" ? <span>{gt`Environments`}</span> : null}
              <span className="ps-2">{gt`Sync scope`}</span>
            </div>
            {state.pairs.map((pair) => (
              <PairRow
                key={pair.pairId}
                sync={sync}
                pair={pair}
                layout={layout}
                onOpen={() => props.onEdit(pair)}
              />
            ))}
          </div>
        )}
      </SettingsSection>
      {filter === "paired" ? (
        <p className="flex items-start gap-1.5 px-3 text-muted-foreground text-xs leading-relaxed sm:px-4">
          <InfoIcon aria-hidden className="mt-0.75 size-3.5 shrink-0" />
          <span>
            {gt`Matching projects join sync automatically. Only project memory is synced.`}{" "}
            <InlineButton
              onClick={() => void navigate({ to: "/settings/memory", search: { tab: "project" } })}
            >
              <span className="text-primary">{gt`Project memory`}</span>
            </InlineButton>
          </span>
        </p>
      ) : null}
    </div>
  );
}
