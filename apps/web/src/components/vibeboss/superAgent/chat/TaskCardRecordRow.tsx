import {
  type CardRecordPart,
  cardRecordParts,
  forwardTargets,
  type RecordAction,
} from "@t3tools/client-runtime/vibeboss-super-agent-chat";
import {
  type TaskCardEntry,
  taskCardKey,
  taskCardState,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  taskCardQuestionText,
  taskCardStateLabel,
} from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { TaskCardRecord, TaskCardRecordCard } from "@t3tools/contracts/vibebossTaskCards";
import { part, plural, T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  BookmarkIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  ListChecksIcon,
  ListRestartIcon,
  PlusIcon,
  SendIcon,
  SquareCheckBigIcon,
  SquareDashedIcon,
  TriangleAlertIcon,
  Undo2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { TaskKindTag, TaskSizeLights, TaskStepCheck } from "~/components/vibeboss/taskCards/parts";
import { useTaskCardHost } from "~/components/vibeboss/taskCards/taskCardHost";
import { TaskChatCard } from "~/components/vibeboss/taskCards/TaskChatCard";

import { WithChatTaskCards } from "./ChatTaskCardScope";
import { ChatLine, TaskCapsule } from "./ChatLine";
import { type ChatTaskCards, useChatTaskCards } from "./chatTaskCards";
import css from "./superAgentChat.module.css";
import { TaskIdeaCard } from "./TaskIdeaCard";
import { findEntry, useChatCard } from "./useChatCard";

type Body<Kind extends TaskCardRecord["body"]["kind"]> = Extract<
  TaskCardRecord["body"],
  { readonly kind: Kind }
>;
interface RowProps<Kind extends TaskCardRecord["body"]["kind"]> {
  readonly chat: ChatTaskCards;
  readonly record: TaskCardRecord;
  readonly body: Body<Kind>;
}

/** What a task card did to a conversation: cards, questions, and lines about them. */
export function TaskCardRecordRow({ record }: { readonly record: TaskCardRecord }) {
  return (
    <WithChatTaskCards>
      <RecordRow record={record} />
    </WithChatTaskCards>
  );
}

function RecordRow({ record }: { readonly record: TaskCardRecord }) {
  const chat = useChatTaskCards();
  const { body } = record;
  switch (body.kind) {
    case "cards":
      return <CardsRow chat={chat} record={record} body={body} />;
    case "confirmMany":
      return (
        <ol className={css.many}>
          {body.cards.map((card) => (
            <ManyItem key={taskCardKey(card.environmentId, card.id)} card={card} />
          ))}
        </ol>
      );
    case "choose":
      return <ChooseRow chat={chat} record={record} body={body} />;
    case "forward":
      return <ForwardRow chat={chat} record={record} body={body} />;
    case "answered":
      return (
        <ChatLine icon={<CornerDownRightIcon />} wraps>
          <span className="flex-none">
            <T>Answered for you</T>
          </span>
          <TaskCapsule card={body.card} entry={findEntry(chat.entries, body.card)} />
          <Tooltip>
            <TooltipTrigger render={<span className={css.words} dir="auto" />}>
              {body.answer}
            </TooltipTrigger>
            <TooltipPopup>{body.question}</TooltipPopup>
          </Tooltip>
        </ChatLine>
      );
    case "wantCard":
      return <WantCardRow chat={chat} record={record} body={body} />;
    case "hostMoved":
      return (
        <ChatLine icon={<EnvironmentMachineIcon kind={chat.machineKind(body.to)} />}>
          <LineLink onClick={chat.openHostSettings}>
            <T>
              <Var name="previous">{body.from}</Var> is offline. The Super Agent now runs on{" "}
              <Var name="computer">{body.to}</Var>
            </T>
          </LineLink>
        </ChatLine>
      );
    case "remembered":
      return <RememberedRow chat={chat} record={record} body={body} />;
    case "steps":
      return <StepsRow body={body} />;
  }
}

function LineLink(props: { readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <button type="button" className={`${css.words} ${css.link}`} onClick={props.onClick}>
      {props.children}
      <ChevronRightIcon aria-hidden />
    </button>
  );
}

/** What a click on "Send out" says for the user, drawn like a message they typed. */
function SaidOk() {
  return (
    <div className={css.said}>
      <div>
        <T context="the user agrees to have the tasks sent out, as if they typed it">OK</T>
      </div>
    </div>
  );
}

function CardsRow({ chat, record, body }: RowProps<"cards">) {
  const parts = cardRecordParts(record, chat.places, (card) => findEntry(chat.entries, card));
  const drafts = parts.flatMap((part) =>
    part.kind === "card" && part.draft !== null && part.entry !== null ? [part.entry] : [],
  );
  return (
    <>
      {body.sent === "click" && <SaidOk />}
      <div className={css.cards} data-sent={body.sent}>
        {parts.map((part) => (
          <CardPart
            key={part.kind === "sent" ? "sent" : taskCardKey(part.card.environmentId, part.card.id)}
            chat={chat}
            record={record}
            part={part}
            drafts={drafts}
          />
        ))}
      </div>
    </>
  );
}

function CardPart(props: {
  readonly chat: ChatTaskCards;
  readonly record: TaskCardRecord;
  readonly part: CardRecordPart;
  readonly drafts: ReadonlyArray<TaskCardEntry>;
}) {
  const { part } = props;
  const m = useMessages();
  const locale = useLocale();
  switch (part.kind) {
    case "sent":
      return (
        <ChatLine icon={<SendIcon />}>
          <span className={css.words}>
            <T>
              Sent out:{" "}
              <Var name="tasks">
                {new Intl.ListFormat(locale, { type: "conjunction", style: "narrow" }).format(
                  part.cards.map(({ title }) => title),
                )}
              </Var>
            </T>
          </span>
        </ChatLine>
      );
    case "replaced":
      return (
        <ChatLine>
          <span className={`${css.words} ${css.struck}`} dir="auto">
            {part.card.title}
          </span>
          <span className="flex-none">
            <T>
              Replaced by version <Var name="version">{part.planVersion}</Var>
            </T>
          </span>
        </ChatLine>
      );
    case "folded":
      return (
        <ChatLine>
          <TaskCapsule folded card={part.card} entry={part.entry} />
          {part.entry !== null && (
            <span className={css.state}>
              {taskCardStateLabel(taskCardState(part.entry.card), m)}
            </span>
          )}
        </ChatLine>
      );
    case "card":
      return <CardHere {...props} part={part} />;
  }
}

function CardHere(props: {
  readonly chat: ChatTaskCards;
  readonly record: TaskCardRecord;
  readonly part: Extract<CardRecordPart, { readonly kind: "card" }>;
  readonly drafts: ReadonlyArray<TaskCardEntry>;
}) {
  const { chat, record, part } = props;
  const { entry, detail, removed } = useChatCard(part.card);
  if (removed)
    return (
      <ChatLine>
        <span className={`${css.words} ${css.struck}`} dir="auto">
          {part.card.title}
        </span>
        <span className="flex-none">
          <T context="a task or an idea that was deleted">Removed</T>
        </span>
      </ChatLine>
    );
  if (entry === null) return <CardPlaceholder card={part.card} />;
  if (entry.card.status !== "idea") {
    const { draft } = part;
    return (
      <TaskChatCard
        entry={entry}
        detail={detail}
        draftAction={
          draft === "waits" ? null : (
            <SendOutButton record={record} entries={draft === null ? [entry] : props.drafts} />
          )
        }
      />
    );
  }
  const { title, startedAt } = entry.card;
  return (
    <>
      <TaskIdeaCard entry={entry} onOpen={chat.openIdea} />
      {startedAt !== null && (
        <div className="px-1 py-0.5 text-sm leading-relaxed">
          <T>
            “<Var name="title">{title}</Var>” was taken back and is in Ideas again.
          </T>
        </div>
      )}
    </>
  );
}

/**
 * Sends out the drafts of a row that can go, then has them shown again below the user's "OK". The
 * others stay and get the button.
 */
function SendOutButton(props: {
  readonly record: TaskCardRecord;
  readonly entries: ReadonlyArray<TaskCardEntry>;
}) {
  const { record, entries } = props;
  const chat = useChatTaskCards();
  const host = useTaskCardHost();
  const ready = entries.filter(
    (entry) =>
      host.machine(entry.environmentId).online &&
      !host.isBusy(entry) &&
      host.may(entry, "dispatch"),
  );
  const sendOut = async () => {
    const worked = await Promise.all(ready.map((entry) => host.run(entry, { kind: "dispatch" })));
    const cards = ready.flatMap(({ environmentId, card }, index) =>
      worked[index] ? [{ environmentId, id: card.id }] : [],
    );
    if (cards.length > 0) await chat.act(record, { kind: "sent", cards });
  };
  return (
    <Button size="card" disabled={ready.length === 0} onClick={() => void sendOut()}>
      {entries.length > 1 ? (
        <T context="send several drafted tasks to their projects">Send all out</T>
      ) : (
        <T context="send a drafted task to its project">Send out</T>
      )}
    </Button>
  );
}

/** The card's own size, so nothing moves when it arrives. */
function CardPlaceholder({ card }: { readonly card: TaskCardRecordCard }) {
  const gt = useGT();
  const { label, online } = useTaskCardHost().machine(card.environmentId);
  const offline = gt({ context: "computer is not connected" })`Offline`;
  return (
    <div className={css.placeholder} aria-busy={online}>
      <div>
        <TaskSizeLights size={card.size} />
        <TaskKindTag kind={card.kind} />
      </div>
      <p dir="auto">{card.title}</p>
      {!online && <small>{label === "" ? offline : `${label} · ${offline}`}</small>}
    </div>
  );
}

/** Numbered as they were asked, whatever changes since. */
function ManyItem({ card }: { readonly card: TaskCardRecordCard }) {
  const m = useMessages();
  const host = useTaskCardHost();
  const { entry } = useChatCard(card);
  return (
    <li>
      {entry === null ? (
        <span dir="auto">{card.title}</span>
      ) : (
        <>
          <button type="button" dir="auto" onClick={() => host.openDetails(entry)}>
            {entry.card.title}
          </button>
          {" · "}
          {taskCardQuestionText(entry.card, m)}
        </>
      )}
    </li>
  );
}

/** The last click on a row that did not get through. Its buttons are as they were. */
function DeliveryError({ record: { deliveryError } }: { readonly record: TaskCardRecord }) {
  if (deliveryError === undefined) return null;
  return (
    <span className={css.problem} role="alert">
      {deliveryError === "withdraw" ? (
        <T>Could not be taken back. Please try again</T>
      ) : (
        <T>Your choice did not arrive. Please try again</T>
      )}
    </span>
  );
}

/** Runs one click on a row at a time. */
function useRowAction({ act }: ChatTaskCards, record: TaskCardRecord) {
  const [busy, setBusy] = useState(false);
  const run = async (action: RecordAction) => {
    setBusy(true);
    const worked = await act(record, action);
    setBusy(false);
    return worked;
  };
  return { busy, run };
}

function ChoiceButton(props: {
  readonly card: TaskCardRecordCard;
  readonly disabled: boolean;
  readonly picked?: boolean | undefined;
  readonly onClick: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={props.disabled}
      data-picked={props.picked}
      onClick={props.onClick}
    >
      <TaskSizeLights size={props.card.size} />
      <span dir="auto">{props.card.title}</span>
    </Button>
  );
}

function ChooseRow({ chat, record, body }: RowProps<"choose">) {
  const { busy, run } = useRowAction(chat, record);
  const { picked } = body;
  const disabled = busy || picked !== null || !chat.mayAct;
  const mark = (id: string) => (picked === null ? undefined : picked === id);
  return (
    <>
      <div className="px-1 py-0.5 text-sm leading-relaxed text-foreground/90" dir="auto">
        {body.question}
      </div>
      <div className={css.choices} data-below-question>
        {body.cards.map((card) => (
          <ChoiceButton
            key={taskCardKey(card.environmentId, card.id)}
            card={card}
            disabled={disabled}
            picked={mark(card.id)}
            onClick={() => void run({ kind: "choose", card })}
          />
        ))}
        {body.allowNew && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            data-picked={mark("new")}
            onClick={() => void run({ kind: "choose", card: null })}
          >
            <PlusIcon aria-hidden />
            <span>
              <T context="none of the listed tasks, a separate one">A new one</T>
            </span>
          </Button>
        )}
        <DeliveryError record={record} />
      </div>
    </>
  );
}

function ForwardRow({ chat, record, body }: RowProps<"forward">) {
  const { busy, run } = useRowAction(chat, record);
  const [moving, setMoving] = useState(false);
  const entry = findEntry(chat.entries, body.card);
  const title = entry?.card.title ?? body.card.title;
  if (body.state === "withdrawn") {
    return (
      <ChatLine icon={<Undo2Icon />}>
        <span className={css.words}>
          <T>
            Taken back. <Var name="task">{title}</Var> is not affected
          </T>
        </span>
      </ChatLine>
    );
  }
  const lost = body.state === "undelivered";
  const disabled = busy || !chat.mayAct;
  const targets = lost ? [] : forwardTargets(chat.entries, body.card);
  return (
    <>
      <ChatLine icon={lost ? <TriangleAlertIcon /> : <CornerDownRightIcon />} wraps>
        <span className="flex-none">
          {lost ? (
            <T>Not delivered</T>
          ) : (
            <T context="a sentence was given to a task">Passed on to</T>
          )}
        </span>
        <TaskCapsule card={body.card} entry={entry} />
        <DeliveryError record={record} />
        <span className={css.actions} data-end="">
          {lost ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={disabled}
              onClick={() => void run({ kind: "resend" })}
            >
              <T>Send again</T>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={moving}
              disabled={disabled || targets.length === 0}
              onClick={() => setMoving(!moving)}
            >
              <T>Move to another task</T>
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={disabled}
            onClick={() => void run({ kind: "withdraw" })}
          >
            <T context="take back a sentence that was passed on">Take back</T>
          </Button>
        </span>
      </ChatLine>
      {moving && targets.length > 0 && (
        <div className={css.choices}>
          {targets.map(({ key, environmentId, card }) => (
            <ChoiceButton
              key={key}
              card={{ ...card, environmentId }}
              disabled={disabled}
              onClick={() =>
                void run({ kind: "move", card: { environmentId, id: card.id } }).then((worked) => {
                  if (worked) setMoving(false);
                })
              }
            />
          ))}
        </div>
      )}
    </>
  );
}

function WantCardRow({ chat, body }: RowProps<"wantCard">) {
  const [busy, setBusy] = useState(false);
  const choose = (create: boolean) => {
    setBusy(true);
    void chat.chooseCard(create).then(() => setBusy(false));
  };
  const disabled = busy || !chat.mayAct;
  if (body.state === "carded") {
    return (
      <ChatLine icon={<SquareCheckBigIcon />}>
        <span className={css.words}>
          <T>A task card was made. It is in Tasks</T>
        </span>
      </ChatLine>
    );
  }
  if (body.state === "declined") {
    return (
      <ChatLine icon={<SquareDashedIcon />}>
        <span className={css.words}>
          <T>No task card for this thread</T>
        </span>
        <span className={css.actions}>
          <Button size="xs" variant="ghost-muted" disabled={disabled} onClick={() => choose(true)}>
            <T>Make a task card</T>
          </Button>
        </span>
      </ChatLine>
    );
  }
  return (
    <div className={css.want}>
      <SquareCheckBigIcon aria-hidden />
      <span>
        <T>Make a task card?</T>
      </span>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => choose(false)}>
        <T context="answer to: make a task card?">Not for this thread</T>
      </Button>
      <Button size="sm" disabled={disabled} onClick={() => choose(true)}>
        <T>Make a task card</T>
      </Button>
    </div>
  );
}

function RememberedRow({ chat, body }: RowProps<"remembered">) {
  const [busy, setBusy] = useState(false);
  // The row itself is written once; what was clicked here counts until it catches up.
  const [clicked, setClicked] = useState<boolean | null>(null);
  const undone = clicked ?? body.undone;
  const change = () => {
    setBusy(true);
    void chat.remember(body.changeId, undone).then((worked) => {
      if (worked) setClicked(!undone);
      setBusy(false);
    });
  };
  return (
    <ChatLine icon={<BookmarkIcon />}>
      <button type="button" className={`${css.words} ${css.link}`} onClick={chat.openProfile}>
        {undone ? (
          <span className={css.struck} dir="auto">
            {body.text}
          </span>
        ) : (
          <T>
            Remembered: <Var name="text">{body.text}</Var>
          </T>
        )}
      </button>
      <span className={css.actions}>
        <Button size="xs" variant="ghost-muted" disabled={busy || !chat.mayAct} onClick={change}>
          {undone ? (
            <T context="write an undone memory again">Restore</T>
          ) : (
            <T context="take back a memory decision">Undo</T>
          )}
        </Button>
      </span>
    </ChatLine>
  );
}

/** What the lead did to the steps of its card, in its own thread. */
function StepsRow({ body }: { readonly body: Body<"steps"> }) {
  const gt = useGT();
  const { written, finished, removed, added } = body;
  return (
    <>
      {written !== undefined && (
        <ChatLine icon={<ListChecksIcon />}>
          <span className={css.words}>
            {gt`${plural({ count: written }, { one: "Wrote 1 step", other: part`Wrote ${{ count: written }} steps` })}`}
          </span>
        </ChatLine>
      )}
      {(removed > 0 || added > 0) && (
        <ChatLine icon={<ListRestartIcon />}>
          <span className={css.words}>
            {removed === 0
              ? gt`Changed the steps: ${{ added }} added`
              : added === 0
                ? gt`Changed the steps: ${{ removed }} dropped`
                : gt`Changed the steps: ${{ removed }} dropped, ${{ added }} added`}
          </span>
        </ChatLine>
      )}
      {finished.map(({ label, title, note }) => (
        <div key={label} className={css.finished}>
          <TaskStepCheck mark="done" />
          <div className="min-w-0">
            <b dir="auto">
              {label}
              {"\u2003"}
              {title}
            </b>
            {note !== undefined && <p dir="auto">{note}</p>}
          </div>
        </div>
      ))}
    </>
  );
}
