import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useEffect, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../../../test/render";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useSendOnceReached, useSuperAgentSendStore } from "./superAgentSend";

const next = EnvironmentId.make("next");

function Bar({ send }: { readonly send: () => void }) {
  useSendOnceReached(next, send);
  return null;
}

/** Like the real one, it hands its text over in an effect. */
function Composer({ promptRef }: { readonly promptRef: RefObject<string> }) {
  useEffect(() => {
    promptRef.current = "Was anything published?";
  }, [promptRef]);
  return null;
}

function Conversation({ onSend }: { readonly onSend: (text: string) => void }) {
  const promptRef = useRef("");
  const send = useStableCallback(() => onSend(promptRef.current));
  return (
    <>
      <Bar send={send} />
      <Composer promptRef={promptRef} />
    </>
  );
}

it("sends the text that moved to the new computer, and only once", async () => {
  useSuperAgentSendStore.setState({ sendsFrom: next });
  const onSend = vi.fn();
  await using screen = await render(<Conversation onSend={onSend} />);
  await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
  await act(() => screen.rerender(<Conversation onSend={onSend} />));
  expect(onSend.mock.calls).toEqual([["Was anything published?"]]);
});
