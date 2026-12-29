import type { FleetLayout } from "@t3tools/client-runtime/environments-map";
import { useGT, useLocale } from "gt-react";
import {
  ArrowUpDownIcon,
  CircleAlertIcon,
  Link2Icon,
  Link2OffIcon,
  PauseIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../ui/popover";
import { CONTROL_HEIGHT, type SyncControlPlace, syncLines } from "./syncMap";
import {
  controlState,
  isBusy,
  isFull,
  joinProblem,
  type SyncControlState,
  syncBlocker,
} from "./syncState";
import { controlText, issueText, leaveText, listNames, problemText } from "./syncText";
import type { LoadedSync } from "./useSync";

const ICON = {
  out: Link2Icon,
  paused: PauseIcon,
  merging: RefreshCwIcon,
  catching_up: RefreshCwIcon,
  checking: RefreshCwIcon,
  syncing: RefreshCwIcon,
  synced: ArrowUpDownIcon,
} satisfies Record<SyncControlState, unknown>;

const TONE = {
  out: "border-dashed border-primary/45 text-primary",
  paused: "text-warning-foreground",
  merging: "border-success/45 text-success-foreground",
  catching_up: "border-success/45 text-success-foreground",
  checking: "border-success/45 text-success-foreground",
  syncing: "border-success/45 text-success-foreground",
  synced: "border-success/45 text-success-foreground",
} satisfies Record<SyncControlState, string>;

export function SyncMapLines(props: {
  readonly layout: FleetLayout;
  readonly state: LoadedSync["state"];
}) {
  const { lines } = syncLines(props.layout, props.state);
  return (
    <g fill="none">
      {lines.map((line) =>
        line.joint === undefined ? (
          <path key={line.key} d={line.d} className="stroke-background" strokeWidth={7} />
        ) : null,
      )}
      {lines
        .toSorted((a, b) => Number(a.active) - Number(b.active))
        .map((line) => (
          <g
            key={line.key}
            className={line.active ? "text-foreground/85" : "text-muted-foreground/55"}
            data-sync-line={line.active ? "on" : "off"}
          >
            <path
              d={line.d}
              stroke="currentColor"
              strokeWidth={line.active ? 3.5 : 1.8}
              strokeDasharray={line.active ? undefined : "5 5"}
            />
            {line.joint === undefined ? null : (
              <circle
                cx={line.joint.x}
                cy={line.joint.y}
                r={line.active ? 3.7 : 3}
                fill="currentColor"
              />
            )}
            {line.arrows.map((arrow) => (
              <path key={arrow} d={arrow} fill="currentColor" />
            ))}
          </g>
        ))}
    </g>
  );
}

function SyncControl(props: {
  readonly place: SyncControlPlace;
  readonly sync: LoadedSync;
  readonly onStart: () => void;
  readonly onTunnel: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { place, sync, onStart, onTunnel } = props;
  const { state, catalog } = sync;
  const [open, setOpen] = useState(false);
  const control = controlState(state, place.devices);
  const outside = control === "out";
  const names = listNames(
    locale,
    place.devices.map((device) => device.label),
  );
  const joining = place.devices.find((device) => !device.included);
  const full = outside && state.enabled && isFull(state);
  const blocker = state.enabled ? null : syncBlocker(state);
  const [problem = null] = place.devices.flatMap((device) =>
    device.environmentId === state.environmentId ? [] : (joinProblem(device) ?? []),
  );
  // Another computer's problem stands on its line, unless something here stops them all.
  const stopped =
    blocker !== null &&
    (blocker.reason === "device_limit" || blocker.environmentId === state.environmentId);
  const kept = outside && problem !== null && !stopped;
  const issue = stopped ? blocker : (problem ?? blocker);
  const reason = issue === null ? null : issueText(gt, state, catalog, issue);
  const disabled =
    sync.locked || (outside && !kept && !full && (isBusy(state) || blocker !== null));
  const text = kept ? problemText(gt, problem) : controlText(gt, control);
  const Icon = kept ? CircleAlertIcon : ICON[control];
  const label =
    outside && reason !== null
      ? gt`${{ names }}: connect sync. ${{ reason }}`
      : outside
        ? gt`${{ names }}: connect sync`
        : gt`${{ names }}: ${{ status: text }}. Disconnect sync`;
  const className = cn(
    "group/sync absolute inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border bg-card px-1.5 text-xs leading-none outline-none ring-ring/40 before:absolute before:-inset-y-1.5 before:inset-x-0 hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:hover:border-border",
    kept ? "border-dashed text-warning-foreground" : TONE[control],
    disabled && outside && "border-border text-muted-foreground",
  );
  const position = {
    left: place.left,
    top: place.top,
    width: place.width,
    height: CONTROL_HEIGHT,
  };
  const face = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span
        className={cn(
          "min-w-0 truncate py-0.5",
          !outside && !disabled && "group-hover/sync:hidden group-focus-visible/sync:hidden",
        )}
      >
        {text}
      </span>
      {!outside && !disabled ? (
        <span className="hidden min-w-0 truncate py-0.5 group-hover/sync:inline group-focus-visible/sync:inline">
          {gt`Disconnect sync`}
        </span>
      ) : null}
    </>
  );
  if (outside && !full && !kept) {
    return (
      <button
        type="button"
        data-fleet-item=""
        data-sync-control={control}
        className={className}
        style={position}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          if (!state.enabled) onStart();
          else if (joining !== undefined) void sync.setMember(joining.environmentId, true);
        }}
      >
        {face}
      </button>
    );
  }
  const leave = async () => {
    const [only] = place.devices;
    const left =
      place.devices.length > 1 || only === undefined
        ? await sync.setEnabled(false)
        : await sync.setMember(only.environmentId, false);
    if (left) setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        render={
          <button
            type="button"
            data-fleet-item=""
            data-sync-control={control}
            className={className}
            style={position}
            aria-label={label}
          />
        }
      >
        {face}
      </PopoverTrigger>
      <PopoverPopup data-fleet-item="" width="sm" padding="compact">
        <PopoverTitle>{names}</PopoverTitle>
        <p className="mt-2 mb-1 text-muted-foreground text-xs leading-relaxed">
          {!outside && reason !== null ? <span className="mb-1.5 block">{reason}</span> : null}
          {kept
            ? reason
            : full
              ? gt`The VibeBoss connection syncs up to ${{ limit: state.limit ?? state.count }} computers, and ${{ count: state.count }} are connected. Disconnect one first, or use your own Cloudflare tunnel.`
              : leaveText(gt, locale, state, place.devices)}
        </p>
        {kept ? null : full ? (
          onTunnel === undefined ? null : (
            <Button
              size="sm"
              variant="outline"
              className="mt-2 mb-1 w-full"
              onClick={() => {
                setOpen(false);
                onTunnel();
              }}
            >
              {gt`Use your own Cloudflare tunnel`}
            </Button>
          )
        ) : (
          <Button
            size="sm"
            variant="destructive-outline"
            className="mt-2 mb-1 w-full"
            disabled={sync.locked}
            onClick={() => void leave()}
          >
            <Link2OffIcon />
            {gt`Disconnect sync`}
          </Button>
        )}
      </PopoverPopup>
    </Popover>
  );
}

export function SyncMapControls(props: {
  readonly layout: FleetLayout;
  readonly sync: LoadedSync;
  readonly onStart: () => void;
  readonly onTunnel: (() => void) | undefined;
}) {
  const { controls } = syncLines(props.layout, props.sync.state);
  return controls.map((place) => (
    <SyncControl
      key={place.devices.map((device) => device.environmentId).join("\n")}
      place={place}
      sync={props.sync}
      onStart={props.onStart}
      onTunnel={props.onTunnel}
    />
  ));
}
