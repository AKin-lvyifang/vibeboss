import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CalendarPlusIcon, CalendarXIcon, SettingsIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";

const POLL_MS = 3000;
const POLL_FOR_MS = 120_000;

/**
 * Calendars and Reminders have no drag-in list in System Settings: macOS adds VibeBoss there the
 * first time it asks. When access was turned down, open that pane and watch until the switch is on.
 * "accounts" is the other reason meetings stay empty: the Mac's Calendar has no account, so it
 * opens Internet Accounts, where the user adds Outlook (Exchange) or another calendar.
 */
export function TodayMacAccess(props: {
  readonly environmentId: EnvironmentId;
  readonly pane: "calendars" | "reminders" | "accounts";
  readonly compact?: boolean;
  readonly onRecheck: () => void;
}) {
  const gt = useGT();
  const open = useAtomCommand(vibeBossEnvironment.openTodayPrivacy);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const recheck = useEffectEvent(() => props.onRecheck());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the switch flips in System Settings, outside the app; check again for a while after opening it
  useEffect(() => {
    if (openedAt === null) return;
    const timer = setInterval(() => {
      if (Date.now() - openedAt > POLL_FOR_MS) clearInterval(timer);
      recheck();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [openedAt]);

  const openSettings = async () => {
    await open({ environmentId: props.environmentId, input: { pane: props.pane } });
    setOpenedAt(Date.now());
  };
  const what = props.pane === "calendars" ? gt`Calendars` : gt`Reminders`;
  const button = (
    <Button
      size="sm"
      variant={props.compact ? "outline" : "default"}
      onClick={() => void openSettings()}
    >
      <SettingsIcon />
      {props.pane === "accounts" ? <T>Connect calendar</T> : <T>Open System Settings</T>}
    </Button>
  );
  if (props.pane === "accounts") {
    return (
      <div className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2 text-sm">
        <CalendarPlusIcon className="size-4 shrink-0 text-warning" />
        <span className="flex-1">
          {openedAt === null
            ? gt`No calendar is connected, so your meetings can't show here. Add your Outlook (Exchange) or other work account to this Mac.`
            : gt`In Internet Accounts, add your account and keep Calendars turned on. This updates by itself.`}
        </span>
        {button}
      </div>
    );
  }
  if (props.compact) {
    return (
      <div className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2 text-sm">
        <CalendarXIcon className="size-4 shrink-0 text-warning" />
        <span className="flex-1">
          {openedAt === null
            ? gt`Allow KevinHarness in ${{ what }} to see your reminders here.`
            : gt`Turn on the switch next to KevinHarness. This updates by itself.`}
        </span>
        {button}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center text-sm">
      <CalendarXIcon className="size-5 text-muted-foreground" />
      <p className="text-muted-foreground">
        {openedAt === null
          ? gt`KevinHarness needs access to ${{ what }} to show your meetings.`
          : gt`Turn on the switch next to KevinHarness. This updates by itself.`}
      </p>
      {button}
    </div>
  );
}
