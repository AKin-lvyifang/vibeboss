import type {
  EnvironmentId,
  VibeBossTodayExtractSchedule,
  VibeBossTodayState,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";

import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { TodayModelRow } from "./TodayModel";
import {
  TodayScheduleButton,
  TodayScheduleEnabledRow,
  TodaySchedulePanel,
  TodayScheduleRepeatRow,
  TodayScheduleTimeInput,
} from "./TodayScheduleControls";

const SUGGESTED_TIMES = ["14:00", "18:00", "11:00", "16:00", "20:00", "09:00"];

export function ExtractScheduleButton(props: {
  readonly schedule: VibeBossTodayExtractSchedule;
  readonly model: VibeBossTodayState["model"];
  readonly onClick: () => void;
}) {
  return (
    <TodayScheduleButton
      enabled={props.schedule.enabled}
      days={props.schedule.days}
      time={props.schedule.times.toSorted().join(" · ")}
      model={props.model}
      onClick={props.onClick}
    />
  );
}

export function ExtractSchedulePanel(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly onSaved: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(vibeBossEnvironment.setTodayExtractSchedule);
  const schedule = props.state.schedule;
  const change = async (next: Partial<VibeBossTodayExtractSchedule>) => {
    await save({ environmentId: props.environmentId, input: { ...schedule, ...next } });
    props.onSaved();
  };
  const setTime = (index: number, time: string) =>
    change({ times: schedule.times.map((old, i) => (i === index ? time : old)) });
  const added = SUGGESTED_TIMES.find((time) => !schedule.times.includes(time));
  return (
    <TodaySchedulePanel title={gt`Extraction settings`} onClose={props.onClose}>
      <TodayScheduleEnabledRow
        id="today-extract-enabled"
        label={<T>Extract automatically</T>}
        enabled={schedule.enabled}
        onChange={(enabled) => void change({ enabled })}
      />
      <div className="flex flex-col gap-2 py-3">
        {schedule.times.map((time, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- a time-keyed row would remount and drop focus mid-edit
          <div key={index} className="flex items-center justify-between gap-3">
            <span>{index === 0 ? <T>Time</T> : null}</span>
            <span className="flex items-center gap-1">
              <TodayScheduleTimeInput
                time={time}
                onChange={(value) => void setTime(index, value)}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Remove time`}
                disabled={schedule.times.length === 1}
                onClick={() => void change({ times: schedule.times.filter((_, i) => i !== index) })}
              >
                <Trash2Icon />
              </Button>
            </span>
          </div>
        ))}
        {added !== undefined ? (
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground text-xs">
              <T>Each extra time uses more of Doubao's Lark quota</T>
            </span>
            <Button
              size="sm"
              variant="ghost-muted"
              className="shrink-0"
              onClick={() => void change({ times: [...schedule.times, added] })}
            >
              <PlusIcon />
              <T>Add time</T>
            </Button>
          </div>
        ) : null}
      </div>
      <TodayScheduleRepeatRow days={schedule.days} onChange={(days) => void change({ days })} />
      <TodayModelRow
        environmentId={props.environmentId}
        state={props.state}
        onSaved={props.onSaved}
      />
      <div className="flex flex-col py-3">
        <h3 className="pb-1 text-muted-foreground text-xs">
          <T>Also, when extracting</T>
        </h3>
        <TrackingSwitch
          id="today-auto-done"
          label={gt`Mark finished ones done`}
          detail={gt`You can undo a wrong one`}
          checked={schedule.autoDone !== false}
          onChange={(autoDone) => void change({ autoDone })}
        />
        <TrackingSwitch
          id="today-shelf"
          label={gt`Shelve quiet ones`}
          detail={gt`Normal to-dos with no new message and no deadline for 7 days`}
          checked={schedule.shelf !== false}
          onChange={(shelf) => void change({ shelf })}
        />
        <TrackingSwitch
          id="today-remind"
          label={gt`Remind me of important ones`}
          detail={gt`Up to 7 at a time, notified when you have no meeting`}
          checked={schedule.remind !== false}
          onChange={(remind) => void change({ remind })}
        />
      </div>
    </TodaySchedulePanel>
  );
}

function TrackingSwitch(props: {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 py-1.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={props.id}>{props.label}</Label>
        <span className="text-muted-foreground text-xs">{props.detail}</span>
      </div>
      <Switch id={props.id} checked={props.checked} onCheckedChange={props.onChange} />
    </div>
  );
}
