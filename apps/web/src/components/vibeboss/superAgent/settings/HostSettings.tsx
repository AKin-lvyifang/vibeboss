import type { SuperAgentHost } from "@t3tools/contracts/vibebossSuperAgent";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useState } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import {
  type SuperAgentComputer,
  useClaimSuperAgentHost,
  useSuperAgentComputers,
} from "../superAgentState";
import { quiet, SettingLine } from "./parts";
import { SwitchHostDialog } from "./SwitchHostDialog";
import { useSuperAgentLock } from "./useSuperAgentConfig";

export const SUPER_AGENT_HOST_SECTION = "super-agent-host";

const claimPermissionsAtom = environmentAtomList(
  "web-super-agent-claim-permissions",
  vibeBossEnvironment.superAgent.claimHost.permissionAtom,
);

export interface HostSettingsRow extends Pick<
  SuperAgentComputer,
  "environmentId" | "label" | "kind" | "status"
> {
  /** Why it cannot become the host. */
  readonly locked: string | undefined;
}

export function HostSettings() {
  const { computers, here, host, hostComputer } = useSuperAgentComputers();
  const permissions = useAtomValue(
    claimPermissionsAtom(environmentIdsKey(computers.map(({ environmentId }) => environmentId))),
  );
  const lockOf = useSuperAgentLock();
  const { claiming, claim } = useClaimSuperAgentHost();
  return (
    <HostSettingsView
      computers={computers.map((computer, index) => ({
        ...computer,
        locked: lockOf(computer, permissions[index] ?? false),
      }))}
      here={here}
      host={host}
      moving={claiming ?? movingTo(computers)}
      problem={
        computers.find(({ state }) => state?.handover?.phase === "failed")?.state?.handover?.to
      }
      onMakeHost={(to) =>
        void claim(to, {
          expectedEpoch: host?.epoch ?? 0,
          takeover: hostComputer?.status === "offline",
        })
      }
    />
  );
}

/** A switch another client started. */
function movingTo(computers: ReadonlyArray<SuperAgentComputer>): EnvironmentId | null {
  const to = computers.find(({ state }) => state?.handover?.phase === "preparing")?.state?.handover
    ?.to;
  return (
    computers.find((computer) => computer.environmentId === to || computer.label === to)
      ?.environmentId ?? null
  );
}

/** Which computer runs the Super Agent, and what the computers share. */
export function HostSettingsView({
  computers,
  here,
  host,
  moving,
  problem,
  onMakeHost,
}: {
  readonly computers: ReadonlyArray<HostSettingsRow>;
  readonly here: EnvironmentId | null;
  readonly host: Pick<SuperAgentHost, "environmentId" | "label"> | null;
  readonly moving: EnvironmentId | null;
  /** The computer the last switch did not reach. */
  readonly problem?: string | undefined;
  readonly onMakeHost: (computer: HostSettingsRow) => void;
}) {
  const gt = useGT();
  const [asked, setAsked] = useState<HostSettingsRow | null>(null);
  const [open, setOpen] = useState(false);
  const hostOffline = computers.some(
    (computer) => computer.environmentId === host?.environmentId && computer.status === "offline",
  );
  const canMove = ({ environmentId }: HostSettingsRow) =>
    environmentId !== host?.environmentId &&
    environmentId !== moving &&
    (host !== null || computers.length > 1);
  const always = (text: string) => <span className="text-muted-foreground text-sm">{text}</span>;
  return (
    <>
      <SettingsSection
        id={SUPER_AGENT_HOST_SECTION}
        title={gt`Computers`}
        {...(problem === undefined || host === null
          ? {}
          : {
              description: gt`The Super Agent did not move to ${{ computer: problem }}. It still runs on ${{ host: host.label }}`,
            })}
      >
        {computers.map((computer) => (
          <SettingLine
            key={computer.environmentId}
            icon={<EnvironmentMachineIcon kind={computer.kind} aria-hidden className="size-4" />}
            title={
              <>
                {computer.label}
                {computer.environmentId === here ? (
                  <span className="ms-2 font-normal text-muted-foreground text-xs">
                    {gt({ context: "the computer in use" })`This one`}
                  </span>
                ) : null}
              </>
            }
            description={<ComputerStatus status={computer.status} />}
            locked={canMove(computer) ? computer.locked : undefined}
          >
            {computer.environmentId === host?.environmentId ? (
              <>
                <Badge variant="info" size="md">
                  {gt({ context: "the computer that runs the Super Agent" })`Host`}
                </Badge>
                {always(gt`Runs the Super Agent`)}
              </>
            ) : computer.environmentId === moving ? (
              <span role="status" className={cn("flex items-center gap-1.5", quiet)}>
                <Spinner size="sm" tone="muted" aria-hidden />
                {gt`Moving the Super Agent`}
              </span>
            ) : !canMove(computer) ? null : (
              <Button
                size="sm"
                variant="outline"
                disabled={computer.status !== "online" || moving !== null}
                onClick={() => {
                  // With the host gone there is nothing to interrupt, so nothing to ask.
                  if (hostOffline) return onMakeHost(computer);
                  setAsked(computer);
                  setOpen(true);
                }}
              >
                {gt`Make host`}
              </Button>
            )}
          </SettingLine>
        ))}
      </SettingsSection>
      <SettingsSection title={gt`When the host is offline`}>
        <SettingLine
          title={gt`Switch automatically`}
          description={gt`Looks for the host twice. If it does not answer, the computer you are talking to carries on`}
        >
          {always(gt`Always on`)}
        </SettingLine>
      </SettingsSection>
      <SettingsSection title={gt`Kept the same on both`}>
        <SettingLine title={gt`Memory, rules and skills`}>
          {always(gt`Synced automatically`)}
        </SettingLine>
        <SettingLine
          title={gt`The latest conversation`}
          description={gt`So the other computer can pick it up`}
        >
          {always(gt`A copy on each`)}
        </SettingLine>
        <SettingLine
          title={gt`Task cards`}
          description={gt`Kept on the computer that does the work, seen from both`}
        >
          {always(gt`Shown live`)}
        </SettingLine>
      </SettingsSection>
      <SwitchHostDialog
        computer={asked?.label ?? ""}
        open={open}
        onOpenChange={setOpen}
        onConfirm={() => {
          setOpen(false);
          if (asked) onMakeHost(asked);
        }}
      />
    </>
  );
}

function ComputerStatus({ status }: { readonly status: SuperAgentComputer["status"] }) {
  const gt = useGT();
  return (
    <span className="flex items-center gap-1.5">
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          status === "online" ? "bg-success" : "bg-foreground/32 opacity-45",
        )}
      />
      {status === "online"
        ? gt({ context: "a computer's connection" })`Online`
        : status === "connecting"
          ? gt({ context: "a computer's connection" })`Connecting`
          : gt({ context: "a computer's connection" })`Offline`}
    </span>
  );
}
