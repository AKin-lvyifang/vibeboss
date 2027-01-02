import { isHandoverRefusal } from "@t3tools/client-runtime/vibeboss-super-agent-chat";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { CommandId, EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";
import { create } from "zustand";

interface HeldMessage {
  readonly messageId: MessageId;
  readonly commandId: CommandId;
  /** Where its text is. The page may show the new host before the message is sent again. */
  readonly from: ScopedThreadRef;
}

/**
 * A message that waits for a computer to run the Super Agent. It outlives the conversation it was
 * written in, since another computer has a thread of its own.
 */
export const useSuperAgentSendStore = create<{
  readonly finding: boolean;
  readonly sendsFrom: EnvironmentId | null;
  /** Refused because the Super Agent was moving. Its text is back in the composer. */
  readonly held: HeldMessage | null;
  /** The computers said that they are moving since it was refused. */
  readonly sawMove: boolean;
}>(() => ({ finding: false, sendsFrom: null, held: null, sawMove: false }));

/** Sends what waited for a computer, once the conversation on that computer is on screen. */
export function useSendOnceReached(shown: EnvironmentId | null, send: () => void) {
  const sends = useSuperAgentSendStore(({ sendsFrom }) => shown !== null && sendsFrom === shown);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the conversation on another computer is a new page, so no handler is left to send from
  useEffect(() => {
    if (!sends) return;
    // The composer takes over the text in an effect of its own, which may run after this one.
    const timer = setTimeout(() => {
      useSuperAgentSendStore.setState({ sendsFrom: null });
      send();
    });
    return () => clearTimeout(timer);
  }, [sends, send]);
}

/** The ids a refused message goes out with again. They are used once. */
export function takeHeldMessage(): HeldMessage | null {
  const { held } = useSuperAgentSendStore.getState();
  if (held !== null) useSuperAgentSendStore.setState({ held: null });
  return held;
}

/** False for any other failure. */
export function holdDuringHandover(
  failure: AtomCommandResult<unknown, unknown>,
  message: HeldMessage,
): boolean {
  if (failure._tag !== "Failure" || !isHandoverRefusal(squashAtomCommandFailure(failure))) {
    return false;
  }
  useSuperAgentSendStore.setState({ finding: true, held: message, sawMove: false });
  return true;
}
