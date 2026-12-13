import type { VibeBossTodayExtractSchedule, VibeBossTodayState } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { AlarmClockIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useTodayModelName } from "./TodayModel";

type ScheduleDays = VibeBossTodayExtractSchedule["days"];

export function TodayScheduleButton(props: {
  readonly enabled: boolean;
  readonly days: ScheduleDays;
  readonly time: string;
  readonly model: VibeBossTodayState["model"];
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const model = useTodayModelName(props.model);
  const time = props.time;
  const when = !props.enabled
    ? gt`Paused`
    : props.days === "workdays"
      ? gt`Workdays ${{ time }}`
      : gt`Every day ${{ time }}`;
  return (
    <Button size="sm" variant="ghost-muted" className="min-w-0 shrink" onClick={props.onClick}>
      <AlarmClockIcon />
      <span className="truncate">{gt`${{ when }} · ${{ model }}`}</span>
    </Button>
  );
}

export function TodaySchedulePanel(props: {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l bg-background">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{props.title}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="flex flex-col divide-y px-4 text-sm">{props.children}</div>
    </aside>
  );
}

export function TodayScheduleEnabledRow(props: {
  readonly id: string;
  readonly label: ReactNode;
  readonly enabled: boolean;
  readonly onChange: (enabled: boolean) => void;
}) {
  return (
    <div className="flex h-12 items-center justify-between gap-3">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Switch id={props.id} checked={props.enabled} onCheckedChange={props.onChange} />
    </div>
  );
}

export function TodayScheduleTimeInput(props: {
  readonly time: string;
  readonly onChange: (time: string) => void;
}) {
  const gt = useGT();
  return (
    <Input
      nativeInput
      size="sm"
      type="time"
      className="w-28"
      aria-label={gt({ context: "time of day" })`Time`}
      value={props.time}
      onChange={(event) => {
        if (/^\d{2}:\d{2}$/.test(event.target.value)) props.onChange(event.target.value);
      }}
    />
  );
}

export function TodayScheduleRepeatRow(props: {
  readonly days: ScheduleDays;
  readonly onChange: (days: ScheduleDays) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex h-12 items-center justify-between gap-3">
      <span>
        <T>Repeat</T>
      </span>
      <ToggleGroup
        aria-label={gt`Repeat`}
        value={[props.days]}
        onValueChange={(next) => {
          if (next[0] === "workdays" || next[0] === "daily") props.onChange(next[0]);
        }}
      >
        <Toggle value="workdays">
          <T>Workdays</T>
        </Toggle>
        <Toggle value="daily">
          <T>Every day</T>
        </Toggle>
      </ToggleGroup>
    </div>
  );
}
