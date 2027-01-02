import { useAtomValue } from "@effect/atom-react";
import { useGT, useLocale } from "gt-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { type ChatTaskCards, useLiveChatTaskCards } from "./chatTaskCards";
import { stripMarks } from "../profile/profile.logic";
import css from "./superAgentChat.module.css";

/** Sent within one reply when a citation opens, so the one open before it closes. */
const OPENED = "vibeboss:memory-citation";

function useDay() {
  const locale = useLocale();
  return (at: string) => {
    const date = new Date(at);
    // Chinese writes days as the design does: 12-23.
    return locale.startsWith("zh")
      ? [date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-")
      : new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date);
  };
}

const CLOSED: ReturnType<ChatTaskCards["citationAtom"]> = Atom.make(AsyncResult.initial());

function LiveCitation({
  chat,
  id,
  children,
}: {
  readonly chat: ChatTaskCards;
  readonly id: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const day = useDay();
  const quoteId = useId();
  const [block, setBlock] = useState<Element | null>(null);
  const read = useAtomValue(block === null ? CLOSED : chat.citationAtom(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens in the DOM for another citation of the same reply, which the markdown renderer keeps apart from this one
  useEffect(() => {
    const reply = block?.closest(".chat-markdown");
    if (!reply) return;
    const close = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== quoteId) setBlock(null);
    };
    reply.addEventListener(OPENED, close);
    return () => reply.removeEventListener(OPENED, close);
  }, [block, quoteId]);

  const [unknown, setUnknown] = useState(false);
  if (!unknown && AsyncResult.isFailure(read)) setUnknown(true);
  // Nothing is known about it, so it reads as the words it is.
  if (unknown) return <span>{children}</span>;
  const toggle = ({ currentTarget }: MouseEvent) => {
    if (block !== null) return setBlock(null);
    currentTarget
      .closest(".chat-markdown")
      ?.dispatchEvent(new CustomEvent(OPENED, { detail: quoteId }));
    setBlock(currentTarget.closest("p, li, td, th, blockquote") ?? currentTarget.parentElement);
  };
  const cited = block !== null && AsyncResult.isSuccess(read) ? read.value : null;
  const said = (place: string | null, at: string | null) =>
    place !== null && at !== null
      ? gt`Said in ${{ place }} on ${{ day: day(at) }}`
      : at !== null
        ? gt`Said on ${{ day: day(at) }}`
        : place !== null
          ? gt`Said in ${{ place }}`
          : null;
  return (
    <>
      <button
        type="button"
        className={css.citation}
        aria-expanded={block !== null}
        onClick={toggle}
      >
        {children}
      </button>
      {cited !== null &&
        block !== null &&
        // Below the whole paragraph, whichever part of it was clicked.
        createPortal(
          <span className={css.quote}>
            <span>{stripMarks(cited.text)}</span>
            <span>{said(cited.source, cited.at)}</span>
          </span>,
          block,
        )}
    </>
  );
}

/** Words in the Super Agent's reply that rest on something you said. A click shows that sentence. */
export function MemoryCitation({
  id,
  children,
  ...plain
}: { readonly id: string } & Pick<ComponentProps<"a">, "children" | "className">) {
  const live = useLiveChatTaskCards();
  if (!live?.chat.superAgent) return <a {...plain}>{children}</a>;
  return (
    <LiveCitation chat={live.chat} id={id}>
      {children}
    </LiveCitation>
  );
}
