import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { type Ref, useEffect, useImperativeHandle, useState } from "react";

import { Button } from "~/components/ui/button";
import { useTaskCardStore } from "~/components/vibeboss/taskCards/taskCardStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { useAtomCommand } from "~/state/use-atom-command";

import { HostOfflineBar, useSuperAgentTakeover } from "../HostOfflineBar";
import css from "../hostOfflineBar.module.css";
import { useClaimSuperAgentHost, useSuperAgentComputers } from "../superAgentState";
import { useSuperAgentSendStore } from "./superAgentSend";

export function SuperAgentNoticeBar(props: {
  readonly text: string;
  readonly action: string;
  readonly busy: boolean;
  readonly onAction: () => void;
}) {
  return (
    <div role="status" className={css.bar}>
      <CircleAlertIcon aria-hidden />
      <span className="min-w-0 flex-1 wrap-anywhere">{props.text}</span>
      <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onAction}>
        {props.action}
      </Button>
    </div>
  );
}

/** Something is wrong with the running Super Agent, though its computer answers. */
function useSuperAgentNotice() {
  const gt = useGT();
  const { computers, host, hostComputer } = useSuperAgentComputers();
  const { claim, claiming } = useClaimSuperAgentHost();
  const open = useAtomCommand(vibeBossEnvironment.superAgent.open);
  const [opening, setOpening] = useState(false);
  const state = hostComputer?.state ?? null;
  if (host === null || state === null) return null;
  const to = computers.find(({ label }) => label === state.handover?.to);
  if (state.handover?.phase === "failed" && to !== undefined) {
    return {
      text: gt`It did not move and still runs on ${{ computer: host.label }}`,
      action: gt`Try again`,
      busy: claiming !== null || to.status !== "online",
      onAction: () => void claim(to, { expectedEpoch: host.epoch, takeover: false }),
    };
  }
  if (state.toolsMissing === true) {
    return {
      text: gt`Task cards did not connect this time, so no task can be sent out`,
      action: gt({ context: "button after something failed" })`Retry`,
      busy: opening,
      onAction: () => {
        setOpening(true);
        void open({ environmentId: host.environmentId, input: {} }).finally(() =>
          setOpening(false),
        );
      },
    };
  }
  return null;
}

export interface SuperAgentSender {
  /** Sends right away, or once a computer that can run the Super Agent was found. */
  readonly send: (sendNow: () => void) => void;
}

/** Above the composer. Keeps a message from being lost while the host is away. */
export function SuperAgentHostBar(props: {
  readonly threadRef: ScopedThreadRef;
  /** The conversation is loaded and its computer answers. */
  readonly ready: boolean;
  readonly onSend: () => void;
  readonly senderRef: Ref<SuperAgentSender>;
}) {
  const { threadRef, ready, onSend } = props;
  const { environmentId } = threadRef;
  const navigate = useNavigate();
  const { host } = useSuperAgentComputers();
  const { bar, reachHost } = useSuperAgentTakeover((text, forMs) =>
    useTaskCardStore.getState().notify(text, { forMs }),
  );
  const notice = useSuperAgentNotice();
  const sendsFrom = useSuperAgentSendStore((state) => state.sendsFrom);

  const moveTo = (next: EnvironmentId) => {
    useComposerDraftStore.getState().moveComposerContent(threadRef, {
      environmentId: next,
      threadId: superAgentThreadId,
    });
    void navigate({ to: "/super-agent" });
  };
  useImperativeHandle(props.senderRef, () => ({
    send: (sendNow) => {
      if (bar === null && host?.environmentId === environmentId) return sendNow();
      if (useSuperAgentSendStore.getState().finding) return;
      useSuperAgentSendStore.setState({ finding: true });
      void reachHost().then((reached) => {
        useSuperAgentSendStore.setState({ finding: false, sendsFrom: reached });
        if (reached !== null && reached !== environmentId) moveTo(reached);
      });
    },
  }));
  const sends = sendsFrom === environmentId && ready;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends what waited for a computer, once that computer's conversation is on screen
  useEffect(() => {
    if (!sends) return;
    useSuperAgentSendStore.setState({ sendsFrom: null });
    onSend();
  }, [sends, onSend]);

  if (bar !== null) return <HostOfflineBar {...bar} />;
  return notice === null ? null : <SuperAgentNoticeBar {...notice} />;
}
