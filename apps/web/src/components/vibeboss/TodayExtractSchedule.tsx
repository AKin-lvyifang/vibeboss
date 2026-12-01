import type { EnvironmentId, VibeBossTodayExtractSchedule } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { AlarmClockIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";

import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const SUGGESTED_TIMES = ["14:00", "18:00", "11:00", "16:00", "20:00", "09:00"];

export function ExtractScheduleButton(props: {
  readonly schedule: VibeBossTodayExtractSchedule;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const { schedule } = props;
  const time = schedule.times.toSorted().join(" · ");
  return (
    <Button size="sm" variant="ghost-muted" onClick={props.onClick}>
      <AlarmClockIcon />
      {!schedule.enabled
        ? gt("Paused")
        : schedule.days === "workdays"
          ? gt("Workdays {time}", { time })
          : gt("Every day {time}", { time })}
    </Button>
  );
}

export function ExtractSchedulePanel(props: {
  readonly environmentId: EnvironmentId;
  readonly schedule: VibeBossTodayExtractSchedule;
  readonly onSaved: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(vibeBossEnvironment.setTodayExtractSchedule);
  const { schedule } = props;
  const change = async (next: Partial<VibeBossTodayExtractSchedule>) => {
    await save({ environmentId: props.environmentId, input: { ...schedule, ...next } });
    props.onSaved();
  };
  const setTime = (index: number, time: string) =>
    change({ times: schedule.times.map((old, i) => (i === index ? time : old)) });
  const added = SUGGESTED_TIMES.find((time) => !schedule.times.includes(time));
  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l bg-background">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{gt("Extraction schedule")}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt("Close")} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="flex flex-col divide-y px-4 text-sm">
        <div className="flex h-12 items-center justify-between gap-3">
          <Label htmlFor="today-extract-enabled">
            <T>Extract automatically</T>
          </Label>
          <Switch
            id="today-extract-enabled"
            checked={schedule.enabled}
            onCheckedChange={(enabled) => void change({ enabled })}
          />
        </div>
        <div className="flex flex-col gap-2 py-3">
          {schedule.times.map((time, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a time-keyed row would remount and drop focus mid-edit
            <div key={index} className="flex items-center justify-between gap-3">
              <span>{index === 0 ? <T>Time</T> : null}</span>
              <span className="flex items-center gap-1">
                <Input
                  nativeInput
                  size="sm"
                  type="time"
                  className="w-28"
                  aria-label={gt("Time", { $context: "time of day" })}
                  value={time}
                  onChange={(event) => {
                    if (/^\d{2}:\d{2}$/.test(event.target.value)) {
                      void setTime(index, event.target.value);
                    }
                  }}
                />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt("Remove time")}
                  disabled={schedule.times.length === 1}
                  onClick={() =>
                    void change({ times: schedule.times.filter((_, i) => i !== index) })
                  }
                >
                  <Trash2Icon />
                </Button>
              </span>
            </div>
          ))}
          {added !== undefined ? (
            <Button
              size="sm"
              variant="ghost-muted"
              className="self-end"
              onClick={() => void change({ times: [...schedule.times, added] })}
            >
              <PlusIcon />
              <T>Add time</T>
            </Button>
          ) : null}
        </div>
        <div className="flex h-12 items-center justify-between gap-3">
          <span>
            <T>Repeat</T>
          </span>
          <ToggleGroup
            aria-label={gt("Repeat")}
            value={[schedule.days]}
            onValueChange={(next) => {
              if (next[0] === "workdays" || next[0] === "daily") void change({ days: next[0] });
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
      </div>
    </aside>
  );
}
