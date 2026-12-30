import { useAtomValue } from "@effect/atom-react";
import { defaultHandoffTarget } from "@t3tools/client-runtime/state/peerLinks";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { useEnvironmentMachines } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { threadHandoffDialog, threadHandoffEnvironment } from "~/state/threadHandoff";
import { useAtomCommand } from "~/state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { useHandoffProject } from "./useHandoffProject";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { type ThreadMoveRequest, useThreadMoveContents } from "../vibeboss/ThreadMoveContents";
import { ThreadMoveMachines } from "../vibeboss/ThreadMoveMachines";
import { threadMoveOptionAvailable } from "../vibeboss/threadMove.logic";

export function ThreadHandoffDialogHost() {
  const request = useAtomValue(threadHandoffDialog.atom);
  if (request === null) return null;
  const close = () => threadHandoffDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ThreadHandoffDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function ThreadHandoffDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const machines = useEnvironmentMachines();
  const targets = useEnvironmentQuery(
    threadHandoffEnvironment.options({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, includeContents: true },
    }),
  );
  const start = useAtomCommand(threadHandoffEnvironment.start, { reportFailure: false });
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const options = targets.data?.options ?? [];
  const summary = targets.data?.summary;
  const chosen = summary
    ? options.find(
        (option) => option.environmentId === picked && threadMoveOptionAvailable(option, true),
      )
    : defaultHandoffTarget(options, picked);
  const contents = useThreadMoveContents({
    threadRef,
    summary,
    scratch: targets.data?.scratch === true,
    option: chosen,
    disabled: false,
  });
  const needsProject = summary === undefined && chosen?.projectSelectionRequired === true;
  const project = useHandoffProject(
    threadRef,
    chosen?.environmentId,
    needsProject,
    false,
    chosen?.projectChoices,
  );

  // The move outlasts the dialog: the thread's own notice shows how it goes.
  const move = (request: ThreadMoveRequest) => {
    if (chosen === undefined) return;
    onClose();
    void start({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        environmentId: chosen.environmentId,
        ...request,
      },
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not move the thread to ${{ machine: chosen.label }}`,
          ...(error instanceof Error ? { description: error.message } : {}),
        }),
      );
    });
  };

  const clone = summary ? contents?.clone : project.clone;
  const requestFor = (cloned?: ProjectId): ThreadMoveRequest => {
    if (contents) return contents.request(cloned);
    const projectId = cloned ?? project.projectId;
    return projectId === undefined ? {} : { projectId };
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Continue on another machine</T>
          </DialogTitle>
          {targets.data && !summary ? (
            <DialogDescription>
              <T>
                The thread moves with its conversation and its code, including commits you have not
                pushed and uncommitted changes. This copy becomes read-only.
              </T>
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          {targets.data === null && targets.error === null ? (
            <p className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner size="sm" />
              <T>Asking linked machines…</T>
            </p>
          ) : targets.data === null ? (
            <p role="alert" className="text-destructive text-sm">
              {targets.error}
            </p>
          ) : options.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {gt`This machine has no linked machines.`}{" "}
              <Link
                to="/settings/connections"
                className="underline"
                onClick={() => {
                  if (view !== window) void window.desktopBridge?.revealWindow();
                  onClose();
                }}
              >
                {gt`Link one in Settings`}
              </Link>
            </p>
          ) : summary ? (
            <div className="flex flex-col gap-6 pt-1">
              <ThreadMoveMachines
                options={options}
                value={chosen?.environmentId}
                onChange={setPicked}
              />
              {contents?.panel}
            </div>
          ) : (
            <RadioGroup
              aria-label={gt`Machine to continue on`}
              value={chosen?.environmentId ?? ""}
              onValueChange={(value) => setPicked(value as EnvironmentId)}
            >
              {options.map((option) => (
                <label
                  key={option.environmentId}
                  className="flex items-start gap-2.5 text-sm has-data-disabled:text-muted-foreground"
                >
                  <Radio
                    className="mt-0.5"
                    value={option.environmentId}
                    disabled={!threadMoveOptionAvailable(option, false)}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      <EnvironmentMachineIcon
                        kind={machines.get(option.environmentId) ?? "server"}
                        className="size-3.5 shrink-0"
                      />
                      <span className="truncate">
                        <Var>{option.label}</Var>
                      </span>
                    </span>
                    {option.reason === null ? null : (
                      <span className="text-muted-foreground text-xs">{option.reason}</span>
                    )}
                  </span>
                </label>
              ))}
            </RadioGroup>
          )}
          {project.picker}
        </DialogPanel>
        <DialogFooter className="flex-row flex-wrap items-center justify-end">
          {contents ? (
            <p className="me-auto text-muted-foreground text-xs max-sm:w-full sm:flex-1 sm:basis-40">
              <T>The original thread becomes read-only after the move</T>
            </p>
          ) : null}
          <Button variant="outline" size="sm" className="max-sm:flex-1" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            className="max-w-full max-sm:flex-1"
            onClick={() => {
              if (clone) clone((projectId) => move(requestFor(projectId)));
              else move(requestFor());
            }}
            disabled={
              chosen === undefined ||
              (contents ? !contents.ready : needsProject && !project.projectId && !project.clone)
            }
          >
            <span className="truncate">
              {clone
                ? gt`Add project and move`
                : chosen === undefined
                  ? gt`Move thread`
                  : gt`Move to ${{ machine: chosen.label }}`}
            </span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
