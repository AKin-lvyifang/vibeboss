import { useAtomValue } from "@effect/atom-react";
import {
  HANDOFF_LINK_DEFAULT_ACCESS,
  handoffLinkCandidates,
  handoffRequestDisplay,
  type HandoffRequestItem,
  handoffRequestTarget,
} from "@t3tools/client-runtime/handoff-request";
import { linkRequestFailureMessage } from "@t3tools/client-runtime/link-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope, type AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Result from "effect/Result";
import { T, msg, useGT, useMessages } from "gt-react";
import { CheckIcon, LockIcon, MinusIcon, MonitorUpIcon } from "lucide-react";
import { useRef, useState } from "react";

import { mintPairingCodeOn } from "~/state/peerPairingCode";
import { peerLinkEnvironment, useLinkableMachines } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentsWithScope } from "~/state/session";
import { canMoveThreadsAtom, threadHandoffEnvironment } from "~/state/threadHandoff";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { LinkAccessPicker } from "../settings/LinkAccessPicker";
import {
  threadMoveMachineReason,
  type ThreadMoveRequest,
  useThreadMoveContents,
} from "../vibeboss/ThreadMoveContents";
import { threadMoveOptionAvailable } from "../vibeboss/threadMove.logic";
import { useHandoffProject } from "./useHandoffProject";
import { WorkLogRow } from "./WorkLog";

const TITLE = msg("Move this thread");

/** An agent's ask to move its thread: the user picks the machine and moves it, or declines. */
export function HandoffRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: HandoffRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const m = useMessages();
  const display = handoffRequestDisplay(props.item, props.visibility, m);
  if (display.kind === "pending") {
    return <PendingHandoffRequest environmentId={props.environmentId} item={props.item} />;
  }
  const Icon =
    display.kind === "pending-elsewhere" ? LockIcon : display.accepted ? CheckIcon : MinusIcon;
  return (
    <WorkLogRow
      data-v2-item-type={props.item.type}
      icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
      label={
        <>
          {m(TITLE)} · {display.label}
        </>
      }
    />
  );
}

function PendingHandoffRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: HandoffRequestItem;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const canMove = useAtomValue(canMoveThreadsAtom(props.environmentId));
  const targets = useEnvironmentQuery(
    threadHandoffEnvironment.options({
      environmentId: props.environmentId,
      input: { threadId: item.threadId, includeContents: true },
    }),
  );
  const start = useAtomCommand(threadHandoffEnvironment.start, { reportFailure: false });
  const cancel = useAtomCommand(threadHandoffEnvironment.cancel, { reportFailure: false });
  const link = useAtomCommand(peerLinkEnvironment.link, {
    // The failure cause holds the request, and with it the code; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const [access, setAccess] = useState<AuthMcpClientAccess>(HANDOFF_LINK_DEFAULT_ACCESS);
  const [linked, setLinked] = useState<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Two clicks can land before a render.
  const inFlight = useRef(false);
  const options = targets.data?.options ?? [];
  const summary = targets.data?.summary;
  // Machines this client is connected to and may link the thread's environment to itself.
  const candidates = handoffLinkCandidates(useLinkableMachines(props.environmentId, true));
  const mayLink = useEnvironmentsWithScope(candidates, AuthAccessWriteScope);
  // Linking is changed on this thread's machine too, which this session may not be allowed to.
  const mayLinkHere = useAtomValue(peerLinkEnvironment.link.permissionAtom(props.environmentId));
  const linkable = candidates.filter(
    (machine) =>
      targets.data !== null &&
      mayLinkHere &&
      mayLink.has(machine.environmentId) &&
      !options.some((option) => option.environmentId === machine.environmentId),
  );
  const wanted = picked ?? item.environmentId;
  // Until the machines are read again, the one just linked still counts as not linked.
  const justLinked = targets.isPending && linked?.environmentId === wanted ? linked : undefined;
  const toLink = justLinked
    ? undefined
    : linkable.find((machine) => machine.environmentId === wanted);
  const chosen =
    toLink !== undefined
      ? undefined
      : summary
        ? options.find(
            (option) => option.environmentId === wanted && threadMoveOptionAvailable(option, true),
          )
        : handoffRequestTarget(options, wanted);
  const target = toLink ?? chosen;
  const awaited = target === undefined ? justLinked : undefined;
  const suggestedProject =
    target?.environmentId === item.environmentId ? item.projectId : undefined;
  const contents = useThreadMoveContents({
    threadRef: { environmentId: props.environmentId, threadId: item.threadId },
    summary,
    scratch: targets.data?.scratch === true,
    option: chosen,
    disabled: submitting || !canMove,
    suggestedProjectId: suggestedProject,
    continues: item.continuationPrompt !== undefined,
  });
  const needsProject =
    summary === undefined &&
    suggestedProject === undefined &&
    (toLink !== undefined
      ? targets.data?.scratch !== true
      : chosen?.projectSelectionRequired === true);
  const project = useHandoffProject(
    { environmentId: props.environmentId, threadId: item.threadId },
    target?.environmentId,
    needsProject,
    submitting || !canMove,
    chosen?.projectChoices,
  );

  const answer = async (send: () => ReturnType<typeof start> | ReturnType<typeof cancel>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await send().finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt`The thread could not be moved.`);
  };
  const disabled = submitting || !canMove;

  const move = (environmentId: EnvironmentId, request: ThreadMoveRequest) =>
    start({
      environmentId: props.environmentId,
      input: {
        threadId: item.threadId,
        environmentId,
        turnItemId: item.id,
        ...request,
      },
    });

  /** Links the thread's environment to `machine`; resolves to what went wrong, or null. */
  const linkTo = async (machine: (typeof linkable)[number]): Promise<unknown> => {
    const [url, ...alternateUrls] = machine.urls;
    if (url === undefined) return "interrupted";
    const code = await mintPairingCodeOn(machine.environmentId, access);
    if (Result.isFailure(code)) return code.failure;
    const linked = await link({
      environmentId: props.environmentId,
      input: {
        url,
        ...(alternateUrls.length === 0 ? {} : { alternateUrls }),
        pairingCode: code.success,
        access,
        expectedEnvironmentId: machine.environmentId,
        expectedLabel: machine.label,
      },
    });
    if (linked._tag !== "Failure") return null;
    return isAtomCommandInterrupted(linked) ? "interrupted" : squashAtomCommandFailure(linked);
  };

  /**
   * Links to a machine this client is connected to. The move follows at once only where the
   * environment cannot say what would move; otherwise the user still has to choose that.
   */
  const linkMachine = async (machine: (typeof linkable)[number], request: ThreadMoveRequest) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const failure = await linkTo(machine);
    inFlight.current = false;
    setSubmitting(false);
    if (failure !== null) {
      if (failure !== "interrupted") setError(linkRequestFailureMessage(failure, m));
      return;
    }
    setPicked(machine.environmentId);
    if (summary) setLinked({ environmentId: machine.environmentId, label: machine.label });
    targets.refresh();
    if (!summary) await answer(() => move(machine.environmentId, request));
  };

  const moveToTarget = (request: ThreadMoveRequest) => {
    if (toLink !== undefined) void linkMachine(toLink, request);
    else if (chosen !== undefined) void answer(() => move(chosen.environmentId, request));
  };
  const clone = summary ? contents?.clone : project.clone;
  const requestFor = (cloned?: ProjectId): ThreadMoveRequest => {
    if (contents) return contents.request(cloned);
    const projectId = cloned ?? project.projectId ?? suggestedProject;
    return projectId === undefined ? {} : { projectId };
  };

  return (
    <section
      data-v2-item-type={item.type}
      aria-label={m(TITLE)}
      className="flex min-w-0 flex-col rounded-xl border border-border/60 bg-card p-1"
    >
      <div className="flex min-h-9 min-w-0 items-center gap-2 px-2.5 pb-1">
        <MonitorUpIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
        <h3 className="min-w-0 flex-1 text-sm font-medium text-foreground">
          <T>Move this thread to another machine?</T>
        </h3>
      </div>
      <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-background px-2.5 pt-2 pb-2.5">
        {targets.data && !summary ? (
          <p className="min-w-0 px-1 text-xs text-muted-foreground">
            <T>
              It moves with its conversation and its code, uncommitted changes included. This copy
              becomes read-only.
            </T>
          </p>
        ) : null}
        <Select
          value={target?.environmentId ?? null}
          disabled={disabled || (options.length === 0 && linkable.length === 0)}
          onValueChange={(value) => {
            if (value) setPicked(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Machine to continue on`}>
            <SelectValue>
              {target?.label ??
                awaited?.label ??
                (targets.data === null && targets.error === null
                  ? gt`Asking linked machines…`
                  : gt`Choose a machine`)}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {options.map((option) => (
              <SelectItem
                key={option.environmentId}
                value={option.environmentId}
                disabled={!threadMoveOptionAvailable(option, summary !== undefined)}
              >
                {threadMoveOptionAvailable(option, summary !== undefined)
                  ? option.label
                  : option.reasonCode === undefined
                    ? `${option.label}: ${option.reason}`
                    : `${option.label}: ${threadMoveMachineReason(option.reasonCode, m)}`}
              </SelectItem>
            ))}
            {linkable.map((machine) => (
              <SelectItem key={machine.environmentId} value={machine.environmentId}>
                {gt`${{ machine: machine.label }} (not linked yet)`}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {toLink !== undefined ? (
          <div className="flex min-w-0 flex-col gap-2">
            <p className="px-1 text-xs text-muted-foreground">
              {summary
                ? gt`This machine is not linked to ${{ machine: toLink.label }} yet. Link them first, with a code this device creates there. Choose what agents here may do there.`
                : gt`This machine is not linked to ${{ machine: toLink.label }} yet. Moving the thread links them first, with a code this device creates there. Choose what agents here may do there.`}
            </p>
            <LinkAccessPicker value={access} onChange={setAccess} disabled={disabled} forWriting />
          </div>
        ) : null}
        {awaited ? (
          <p className="flex items-center gap-2 px-1 text-muted-foreground text-sm">
            <Spinner size="sm" />
            {gt`Asking linked machines…`}
          </p>
        ) : null}
        {contents ? (
          <div className="px-1">
            {contents.panel}
            <p className="pt-2 text-muted-foreground text-xs">
              <T>The original thread becomes read-only after the move</T>
            </p>
          </div>
        ) : null}
        {project.picker}
        {needsProject && project.picker === null && project.clone === undefined ? (
          <p className="px-1 text-xs text-muted-foreground">
            {chosen?.reason ?? gt`No project is available on this machine.`}
          </p>
        ) : null}
        {(error ?? targets.error) !== null ? (
          <p role="alert" className="px-1 text-xs text-destructive">
            {error ?? targets.error}
          </p>
        ) : !canMove ? (
          <p className="px-1 text-xs text-muted-foreground">
            <T>Only someone who can run agents on this machine can move it or decline.</T>
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-1">
          <Button
            type="button"
            disabled={
              disabled ||
              target === undefined ||
              (contents ? !contents.ready : needsProject && !project.projectId && !project.clone)
            }
            onClick={() => {
              if (clone) clone((projectId) => moveToTarget(requestFor(projectId)));
              else moveToTarget(requestFor());
            }}
          >
            {clone ? (
              gt`Add project and move`
            ) : toLink === undefined ? (
              <T>Move</T>
            ) : summary ? (
              <T>Link machine</T>
            ) : (
              <T>Link and move</T>
            )}
          </Button>
          <Button
            type="button"
            variant="ghost-muted"
            disabled={disabled}
            onClick={() =>
              void answer(() =>
                cancel({
                  environmentId: props.environmentId,
                  input: { threadId: item.threadId, turnItemId: item.id },
                }),
              )
            }
          >
            <T>Not now</T>
          </Button>
        </div>
      </div>
    </section>
  );
}
