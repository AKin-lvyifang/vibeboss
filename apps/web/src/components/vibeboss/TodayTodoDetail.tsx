import type {
  VibeBossTodayTier,
  VibeBossTodayTodo,
  VibeBossTodayTodoPatch,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BookmarkIcon,
  CalendarIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FlagIcon,
  FolderIcon,
  MinusIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Calendar } from "../ui/calendar";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { DEFAULT_DUE_TIME, dueLabel, isoDate, parseDate } from "./todayWeek";

export function useWeekdays(): ReadonlyArray<string> {
  const gt = useGT();
  return [gt("Mon"), gt("Tue"), gt("Wed"), gt("Thu"), gt("Fri"), gt("Sat"), gt("Sun")];
}

export function TodayTodoDetail(props: {
  readonly todo: VibeBossTodayTodo;
  readonly projects: ReadonlyArray<string>;
  readonly now: Date;
  /** Archived to-dos are kept for looking back and can't be changed. */
  readonly readOnly: boolean;
  readonly onPatch: (patch: VibeBossTodayTodoPatch) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { todo, onPatch } = props;
  const [showMessages, setShowMessages] = useState(false);
  const tiers: ReadonlyArray<[VibeBossTodayTier, string, React.ReactNode]> = [
    ["hi", gt("Important"), <FlagIcon key="hi" />],
    ["mid", gt("Normal"), <BookmarkIcon key="mid" />],
    ["lo", gt("Nothing to do"), <MinusIcon key="lo" />],
  ];
  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-l bg-background">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{todo.title}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={gt("Close")} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <fieldset disabled={props.readOnly} className="min-w-0">
          <dl className="grid grid-cols-[20px_1fr] items-center gap-x-2 gap-y-3 text-sm">
            <dt className="text-muted-foreground">
              <FlagIcon className="size-4" />
            </dt>
            <dd>
              <ToggleGroup
                aria-label={gt("Importance")}
                value={[todo.tier]}
                onValueChange={(next) => {
                  const tier = tiers.find(([key]) => key === next[0])?.[0];
                  if (tier !== undefined) onPatch({ tier });
                }}
              >
                {tiers.map(([key, label, icon]) => (
                  <Toggle key={key} value={key} className="whitespace-nowrap">
                    {icon}
                    {label}
                  </Toggle>
                ))}
              </ToggleGroup>
            </dd>
            <dt className="text-muted-foreground">
              <CalendarIcon className="size-4" />
            </dt>
            <dd>
              <DuePicker todo={todo} now={props.now} onPatch={onPatch} />
            </dd>
            <dt className="text-muted-foreground">
              <UsersIcon className="size-4" />
            </dt>
            <dd>
              <PeopleEditor people={todo.people} onChange={(people) => onPatch({ people })} />
            </dd>
            <dt className="text-muted-foreground">
              <FolderIcon className="size-4" />
            </dt>
            <dd>
              <ProjectEditor
                project={todo.project}
                projects={props.projects}
                onChange={(project) => onPatch({ project })}
              />
            </dd>
          </dl>
        </fieldset>
        {todo.why !== "" ? (
          <p className="mt-4 rounded-lg border bg-card px-3 py-2.5 text-sm">{todo.why}</p>
        ) : null}
        {todo.background !== "" ? (
          <section className="mt-5 flex flex-col gap-3 text-sm">
            <h3 className="font-medium">
              <T>Background</T>
            </h3>
            <p>{todo.background}</p>
            {todo.asks.length > 0 ? (
              <>
                <h3 className="font-medium">
                  <T>What you need to do</T>
                </h3>
                <ul className="list-disc pl-5">
                  {todo.asks.map((ask) => (
                    <li key={ask}>{ask}</li>
                  ))}
                </ul>
              </>
            ) : null}
            {todo.waiting !== "" ? (
              <>
                <h3 className="font-medium">
                  <T>Who is waiting</T>
                </h3>
                <p>{todo.waiting}</p>
              </>
            ) : null}
          </section>
        ) : null}
        {todo.messages.length > 0 ? (
          <div className="mt-5 overflow-hidden rounded-lg border">
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-muted-foreground text-xs hover:bg-accent/50"
              onClick={() => setShowMessages(!showMessages)}
            >
              <ChevronRightIcon
                className={cn("size-3.5 transition-transform", showMessages && "rotate-90")}
              />
              <span className="flex-1 truncate">
                {gt("{chat} · {count} original messages", {
                  chat: todo.chat,
                  count: todo.messages.length,
                })}
              </span>
            </button>
            {showMessages ? (
              <div className="flex flex-col gap-3 border-t p-3">
                {todo.messages.map((message) => (
                  <div key={message.id} className="text-sm">
                    <div className="flex items-center gap-2 text-xs">
                      <b className="font-medium">{message.sender}</b>
                      <span className="text-muted-foreground tabular-nums">{message.at}</span>
                      <span className="flex-1" />
                      {message.link !== "" ? (
                        <a
                          href={message.link}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
                        >
                          <ExternalLinkIcon className="size-3" />
                          <T>Open in Lark</T>
                        </a>
                      ) : null}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                      {message.text}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  );
}

function DuePicker(props: {
  readonly todo: VibeBossTodayTodo;
  readonly now: Date;
  readonly onPatch: (patch: VibeBossTodayTodoPatch) => void;
}) {
  const gt = useGT();
  const weekdays = useWeekdays();
  const [open, setOpen] = useState(false);
  const { due } = props.todo;
  const selected = due === null ? undefined : parseDate(due.date);
  return (
    <div className="flex items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="outline" size="sm" />}>
          {due === null ? gt("No deadline") : dueLabel(due, props.now, weekdays).split(" ")[0]}
          {due === null ? null : <span className="text-muted-foreground">{due.date.slice(5)}</span>}
        </PopoverTrigger>
        <PopoverPopup align="start" aria-label={gt("Choose a deadline")}>
          <Calendar
            mode="single"
            weekStartsOn={1}
            {...(selected === undefined ? {} : { selected, defaultMonth: selected })}
            onSelect={(day: Date | undefined) => {
              if (day === undefined) return;
              props.onPatch({ due: { date: isoDate(day), time: due?.time ?? DEFAULT_DUE_TIME } });
              setOpen(false);
            }}
          />
          <div className="flex justify-end border-t px-2 pt-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                props.onPatch({ due: null });
                setOpen(false);
              }}
            >
              <T>No deadline</T>
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
      {due !== null ? (
        <Input
          nativeInput
          type="time"
          size="sm"
          className="w-28"
          aria-label={gt("Time")}
          defaultValue={due.time}
          onBlur={(event) => {
            const time = event.target.value;
            if (/^\d{2}:\d{2}$/.test(time) && time !== due.time) {
              props.onPatch({ due: { date: due.date, time } });
            }
          }}
        />
      ) : null}
    </div>
  );
}

function PeopleEditor(props: {
  readonly people: ReadonlyArray<string>;
  readonly onChange: (people: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const add = () => {
    const name = draft.trim();
    setDraft("");
    if (name !== "" && !props.people.includes(name)) props.onChange([...props.people, name]);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {props.people.map((name) => (
        <span
          key={name}
          className="flex h-7 items-center gap-0.5 rounded-md bg-accent pr-1 pl-2 text-sm"
        >
          {name}
          <button
            type="button"
            aria-label={gt("Remove {name}", { name })}
            className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
            onClick={() => props.onChange(props.people.filter((item) => item !== name))}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <Input
        size="sm"
        className="w-28"
        value={draft}
        placeholder={props.people.length === 0 ? gt("Add people") : gt("Add")}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={add}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) add();
        }}
      />
    </div>
  );
}

function ProjectEditor(props: {
  readonly project: string;
  readonly projects: ReadonlyArray<string>;
  readonly onChange: (project: string) => void;
}) {
  const gt = useGT();
  const listId = "today-projects";
  return (
    <>
      <Input
        size="sm"
        className="w-40"
        list={listId}
        aria-label={gt("Project")}
        defaultValue={props.project}
        onBlur={(event) => {
          const value = event.target.value.trim();
          if (value !== "" && value !== props.project) props.onChange(value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
        }}
      />
      <datalist id={listId}>
        {props.projects.map((project) => (
          <option key={project} value={project} />
        ))}
      </datalist>
    </>
  );
}
