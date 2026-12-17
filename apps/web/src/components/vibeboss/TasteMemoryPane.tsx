import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  isTasteScene,
  TASTE_SCENES,
  type TasteEntry,
  type TasteFields as EditableFields,
  type TasteScene,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AsideField, VibeBossAside } from "./VibeBossShared";

type TasteFields = Pick<TasteEntry, "title" | "avoid" | "want" | "recallWhen" | "scene"> & {
  readonly exception: string;
};
type TasteStatus = TasteEntry["status"];

/** What the list shows: everything, one category, entries waiting for one, or those being rewritten. */
export type TasteFilter = "all" | "unclassified" | "rewriting" | TasteScene;

export const TASTE_SCENE_LABELS = {
  ui: msg({ context: "taste memory category" })`UI & prototypes`,
  uiCopy: msg({ context: "taste memory category" })`UI copy`,
  doc: msg({ context: "taste memory category" })`Documents`,
  diagram: msg({ context: "taste memory category" })`Diagrams`,
  table: msg({ context: "taste memory category" })`Tables & data`,
  slides: msg({ context: "taste memory category" })`Slides`,
  message: msg({ context: "taste memory category" })`Outgoing messages`,
  video: msg({ context: "taste memory category" })`Video & motion`,
  image: msg({ context: "taste memory category" })`Images & covers`,
  code: msg({ context: "taste memory category" })`Code`,
} satisfies Record<TasteScene, unknown>;

/** After an entry lands in `scene`, a list narrowed to one kind moves with it so it stays in view. */
export function followScene(filter: TasteFilter, scene: TasteScene): TasteFilter {
  return filter === "all" || filter === "rewriting" ? filter : scene;
}

/** A filter is kept only while its button is on screen. */
function visibleFilter(filter: TasteFilter, entries: readonly TasteEntry[]): TasteFilter {
  const keep =
    filter === "all" ||
    (filter === "unclassified"
      ? entries.some((entry) => entry.scene === null)
      : filter === "rewriting"
        ? entries.some((entry) => entry.scene !== null && entry.status === "rewriting")
        : entries.some((entry) => entry.scene === filter));
  return keep ? filter : "all";
}
const STATUS_TONE: Record<TasteStatus, string> = {
  watch: "text-muted-foreground",
  ok: "text-success",
  rewriting: "text-warning",
};

export function useTasteList(environmentId: EnvironmentId) {
  return useEnvironmentQuery(
    vibeBossEnvironment.tasteList({ environmentId, input: { includeUnclassified: true } }),
  );
}

function SceneBadge({ scene }: { scene: TasteScene }) {
  const m = useMessages();
  return (
    <Badge variant="outline" size="sm">
      {m(TASTE_SCENE_LABELS[scene])}
    </Badge>
  );
}

/** An entry without a category is never brought to an agent, whatever its status says. */
function StatusLabel({ entry }: { entry: TasteEntry }) {
  const gt = useGT();
  const { status } = entry;
  if (entry.scene === null) {
    return (
      <span className="text-muted-foreground text-xs">
        {gt({ context: "a taste memory without a category, so never used" })`Not active`}
      </span>
    );
  }
  const label =
    status === "ok"
      ? gt({ context: "a taste memory that stopped the correction" })`Effective`
      : status === "rewriting"
        ? gt({ context: "a taste memory being rewritten" })`Rewriting`
        : gt({ context: "a taste memory still being observed" })`Watching`;
  return <span className={cn("text-xs", STATUS_TONE[status])}>{label}</span>;
}

/** Corrections of the same kind each week since the entry was added. */
function Sparkline({ entry }: { entry: TasteEntry }) {
  const values = entry.weeklyHits.map((week) => week.corrections);
  if (values.length < 2) return <span className="w-14" />;
  const max = Math.max(1, ...values);
  const step = 56 / (values.length - 1);
  const points = values.map((value, i) => `${i * step},${14 - (value / max) * 12}`).join(" ");
  return (
    <svg
      aria-hidden
      viewBox="-1 0 58 16"
      className={cn("h-4 w-14 shrink-0", STATUS_TONE[entry.status])}
    >
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** The server only marks it; the lead decides where a script check goes. */
function ScriptableMark({ hint }: { hint: string }) {
  return (
    <SharedTooltipTrigger render={<Badge variant="info" size="sm" />} label={hint}>
      <T>Scriptable</T>
    </SharedTooltipTrigger>
  );
}

export function TasteMemoryList(props: {
  readonly environmentId: EnvironmentId;
  readonly selectedId: string | null;
  /** Just saved from a memory card: marked so the user sees which one it was. */
  readonly freshId?: string;
  readonly adding: boolean;
  readonly filter: TasteFilter;
  /** Shown at the top of the list, such as that taste memory is off. */
  readonly notice?: ReactNode;
  readonly onFilterChange: (filter: TasteFilter) => void;
  readonly onSelect: (id: string) => void;
  readonly onAdd: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const list = useTasteList(props.environmentId);
  const entries = list.data?.entries ?? [];
  const filter = visibleFilter(props.filter, entries);
  const used = TASTE_SCENES.filter((scene) => entries.some((entry) => entry.scene === scene));
  const unclassified = entries.filter((entry) => entry.scene === null).length;
  const rewriting = entries.filter(
    (entry) => entry.scene !== null && entry.status === "rewriting",
  ).length;
  const shown =
    filter === "all"
      ? entries
      : filter === "unclassified"
        ? entries.filter((entry) => entry.scene === null)
        : filter === "rewriting"
          ? entries.filter((entry) => entry.scene !== null && entry.status === "rewriting")
          : entries.filter((entry) => entry.scene === filter);

  return (
    <div className="overflow-hidden rounded-xl border">
      {props.notice ? <div className="border-b p-2">{props.notice}</div> : null}
      <div className="flex flex-col gap-1 border-b bg-muted/40 px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground text-xs tabular-nums">
            <T>
              <Var>{entries.length}</Var> in total
            </T>
          </span>
          <span className="flex-1" />
          <Button size="sm" variant="outline" disabled={props.adding} onClick={props.onAdd}>
            <PlusIcon />
            <T>Add</T>
          </Button>
        </div>
        {entries.length > 0 ? (
          <ToggleGroup
            className="flex-wrap"
            value={[filter]}
            onValueChange={(next) => props.onFilterChange((next[0] as TasteFilter) ?? "all")}
            aria-label={gt`Category`}
          >
            <Toggle size="xs" value="all">
              <T>All</T>
            </Toggle>
            {used.map((scene) => (
              <Toggle key={scene} size="xs" value={scene}>
                {m(TASTE_SCENE_LABELS[scene])}
              </Toggle>
            ))}
            {unclassified > 0 ? (
              <Toggle size="xs" value="unclassified">
                <span className="text-warning">{gt`${{ count: unclassified }} unclassified`}</span>
              </Toggle>
            ) : null}
            {rewriting > 0 ? (
              <Toggle size="xs" value="rewriting">
                {gt`${{ count: rewriting }} rewriting`}
              </Toggle>
            ) : null}
          </ToggleGroup>
        ) : null}
      </div>
      {list.isPending && list.data === null ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : list.error ? (
        <p className="p-4 text-destructive text-sm">{list.error}</p>
      ) : shown.length === 0 ? (
        <p className="p-8 text-center text-muted-foreground text-sm">
          {entries.length === 0 ? <T>No pitfall memory yet</T> : <T>No memories of this kind</T>}
        </p>
      ) : (
        <ul className="divide-y">
          {shown.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => props.onSelect(entry.id)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-accent/60",
                  props.selectedId === entry.id && "bg-accent",
                )}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn("truncate", entry.scene === null && "text-muted-foreground")}>
                    {entry.title}
                  </span>
                  {entry.originThread === undefined ? null : (
                    <EntryOrigin
                      title={entry.originThread.title}
                      at={entry.originThread.at ?? entry.createdAt}
                    />
                  )}
                </span>
                {props.freshId === entry.id ? (
                  <Badge variant="success" size="sm">
                    {gt`Just saved`}
                  </Badge>
                ) : null}
                {entry.scene === null ? (
                  <Badge variant="warning" size="sm">
                    {gt({ context: "a taste memory without a category" })`Unclassified`}
                  </Badge>
                ) : (
                  <SceneBadge scene={entry.scene} />
                )}
                {entry.scriptable ? <ScriptableMark hint={entry.scriptable} /> : null}
                {entry.scene === null ? <span className="w-14" /> : <Sparkline entry={entry} />}
                <span className="w-12 text-right">
                  <StatusLabel entry={entry} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The conversation an entry was saved from, under its title. */
function EntryOrigin(props: { readonly title: string; readonly at: string }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <span className="truncate text-muted-foreground text-xs">
      {gt`From the conversation “${{ title: props.title }}” · ${{
        time: formatDayAwareTimestamp(props.at, timestampFormat),
      }}`}
    </span>
  );
}

/** The one category an entry belongs to; empty until one is chosen. */
function SceneSelect(props: {
  readonly value: TasteScene | null;
  readonly onChange: (scene: TasteScene) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Select
      value={props.value}
      onValueChange={(next) => {
        if (isTasteScene(next)) props.onChange(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={gt`Category`}>
        <SelectValue placeholder={gt`Choose a category`}>
          {props.value === null ? undefined : m(TASTE_SCENE_LABELS[props.value])}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {TASTE_SCENES.map((scene) => (
          <SelectItem key={scene} value={scene}>
            {m(TASTE_SCENE_LABELS[scene])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const sameFields = (a: TasteFields, b: TasteFields) =>
  a.scene === b.scene &&
  a.title === b.title &&
  a.avoid === b.avoid &&
  a.want === b.want &&
  a.recallWhen === b.recallWhen &&
  a.exception === b.exception;

const filled = (fields: TasteFields): fields is TasteFields & typeof EditableFields.Type =>
  isTasteScene(fields.scene) &&
  [fields.title, fields.avoid, fields.want, fields.recallWhen].every((value) => value.trim());

const toFields = (entry: TasteEntry): TasteFields => ({
  ...entry,
  exception: entry.exception ?? "",
});

function trimmed(fields: TasteFields): TasteFields {
  return {
    scene: fields.scene,
    title: fields.title.trim(),
    avoid: fields.avoid.trim(),
    want: fields.want.trim(),
    recallWhen: fields.recallWhen.trim(),
    exception: fields.exception.trim(),
  };
}

function TextFields(props: {
  readonly value: TasteFields;
  readonly onChange: (next: TasteFields) => void;
}) {
  const gt = useGT();
  const set =
    (key: "avoid" | "want" | "recallWhen" | "exception") =>
    (event: { target: { value: string } }) =>
      props.onChange({ ...props.value, [key]: event.target.value });
  return (
    <>
      <AsideField label={<T>Avoid</T>}>
        <Textarea
          size="sm"
          aria-label={gt`Avoid`}
          maxLength={400}
          value={props.value.avoid}
          onChange={set("avoid")}
        />
      </AsideField>
      <AsideField label={<T>Want</T>}>
        <Textarea
          size="sm"
          aria-label={gt`Want`}
          maxLength={400}
          value={props.value.want}
          onChange={set("want")}
        />
      </AsideField>
      <AsideField label={<T>Bring it up when</T>}>
        <Textarea
          size="sm"
          aria-label={gt`Bring it up when`}
          maxLength={240}
          value={props.value.recallWhen}
          onChange={set("recallWhen")}
        />
      </AsideField>
      <AsideField label={<T>Exception</T>}>
        <Textarea
          size="sm"
          aria-label={gt`Exception`}
          maxLength={400}
          placeholder={gt({ context: "empty exception field" })`None`}
          value={props.value.exception}
          onChange={set("exception")}
        />
      </AsideField>
    </>
  );
}

function WeeklyBars({ entry }: { entry: TasteEntry }) {
  const gt = useGT();
  const max = Math.max(1, ...entry.weeklyHits.map((week) => week.corrections));
  return (
    <div className="flex h-16 items-end gap-2">
      {entry.weeklyHits.map((week, i) => (
        <div key={week.week} className="flex flex-1 flex-col items-center gap-1">
          <span className="text-muted-foreground text-xs tabular-nums">{week.corrections}</span>
          <div
            className={cn(
              "w-full max-w-6 rounded-sm",
              i === entry.weeklyHits.length - 1 ? "bg-primary" : "bg-muted-foreground/30",
            )}
            style={{ height: 2 + (week.corrections / max) * 28 }}
          />
          <span className="text-muted-foreground text-xs">
            {i === 0 ? gt`First week` : gt`Week ${{ week: i + 1 }}`}
          </span>
        </div>
      ))}
    </div>
  );
}

/** One entry: what to avoid and want can be changed, the rest is kept by the server. */
function TasteEntryAside(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: TasteEntry;
  readonly onClose: () => void;
  readonly onSaved: (scene: TasteScene) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const list = useTasteList(props.environmentId);
  const update = useAtomCommand(vibeBossEnvironment.tasteUpdate, { reportFailure: false });
  const remove = useAtomCommand(vibeBossEnvironment.tasteRemove, { reportFailure: false });
  const { entry } = props;
  const [draft, setDraft] = useState<TasteFields>(() => toFields(entry));
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const injections = entry.weeklyHits.reduce((sum, week) => sum + week.injections, 0);
  const next = trimmed(draft);
  const changed = !sameFields(next, toFields(entry));

  const conflict = () => {
    toastManager.add({
      type: "warning",
      title: gt`Not saved. This entry changed meanwhile; the latest is loaded.`,
    });
    list.refresh();
  };

  const save = async () => {
    if (!filled(next)) return;
    setBusy(true);
    const result = await update({
      environmentId: props.environmentId,
      input: { id: entry.id, expectedVersion: entry.version, fields: next },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      conflict();
      return;
    }
    toastManager.add({ type: "success", title: gt`Changes saved.` });
    props.onSaved(next.scene);
    list.refresh();
  };

  const destroy = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    const result = await remove({
      environmentId: props.environmentId,
      input: { id: entry.id, expectedVersion: entry.version },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Entry deleted.` });
      props.onClose();
      list.refresh();
    } else {
      setConfirmDelete(false);
      conflict();
    }
  };

  return (
    <VibeBossAside
      title={<T>Memory details</T>}
      onClose={props.onClose}
      footer={
        <>
          <Button
            size="sm"
            variant="ghost-destructive"
            disabled={busy}
            onClick={destroy}
            onBlur={() => setConfirmDelete(false)}
          >
            {confirmDelete ? <T>Confirm delete</T> : <T>Delete</T>}
          </Button>
          <span className="flex-1" />
          <Button size="sm" disabled={busy || !changed || !filled(next)} onClick={save}>
            <T>Save</T>
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <p className="font-medium text-sm leading-6">{entry.title}</p>
        <div className="flex flex-wrap items-center gap-2">
          <StatusLabel entry={entry} />
          {entry.scriptable ? <ScriptableMark hint={entry.scriptable} /> : null}
          <span className="text-muted-foreground text-xs tabular-nums">
            {gt`Brought in ${plural({ count: injections }, { one: "once", other: part`${{ count: injections }} times` })}`}
          </span>
        </div>
      </div>
      <AsideField label={<T>Category</T>}>
        <SceneSelect value={draft.scene} onChange={(scene) => setDraft({ ...draft, scene })} />
      </AsideField>
      {entry.scriptable ? (
        <p className="text-muted-foreground text-sm">{entry.scriptable}</p>
      ) : null}
      {entry.revisions > 0 ? (
        <AsideField
          label={
            <span className="flex justify-between gap-2">
              <T>Auto-rewritten</T>
              <span>{formatDayAwareTimestamp(entry.updatedAt, timestampFormat)}</span>
            </span>
          }
        >
          <p className="text-sm">
            {gt`Rewritten ${plural({ count: entry.revisions }, { one: "once", other: part`${{ count: entry.revisions }} times` })} after the same correction kept coming back.`}
          </p>
        </AsideField>
      ) : null}
      <TextFields value={draft} onChange={setDraft} />
      {entry.weeklyHits.length > 0 ? (
        <AsideField label={<T>Corrections each week</T>}>
          <WeeklyBars entry={entry} />
        </AsideField>
      ) : null}
      {/* The conversation it was saved from comes first; quotes and "by hand" only when they apply. */}
      {entry.originThread === undefined ? null : (
        <AsideField label={<T>Source</T>}>
          <button
            type="button"
            className="max-w-full cursor-pointer truncate text-left text-sm hover:underline"
            onClick={() =>
              entry.originThread &&
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams({
                  environmentId: props.environmentId,
                  threadId: entry.originThread.threadId,
                }),
              })
            }
          >
            {gt`From the conversation “${{ title: entry.originThread.title }}” · ${{
              time: formatDayAwareTimestamp(
                entry.originThread.at ?? entry.createdAt,
                timestampFormat,
              ),
            }}`}
          </button>
        </AsideField>
      )}
      {entry.sources.length > 0 ? (
        <AsideField label={<T>In your words</T>}>
          <ul className="flex flex-col gap-2">
            {entry.sources.map((source) => (
              <li
                key={`${source.threadId}:${source.at}`}
                className="rounded-lg border bg-muted/40 px-3 py-2 text-sm"
              >
                <p>{source.quote}</p>
                <button
                  type="button"
                  className="mt-1 max-w-full cursor-pointer truncate text-muted-foreground text-xs hover:text-foreground hover:underline"
                  onClick={() =>
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams({
                        environmentId: props.environmentId,
                        threadId: source.threadId,
                      }),
                    })
                  }
                >
                  {source.threadTitle || gt`Open thread`}
                </button>
              </li>
            ))}
          </ul>
        </AsideField>
      ) : entry.originThread === undefined && entry.author === "user" ? (
        <AsideField label={<T>Source</T>}>
          <p className="text-sm">
            <T>Added by hand</T>
          </p>
        </AsideField>
      ) : null}
    </VibeBossAside>
  );
}

/** The details of one entry by id; nothing while the list loads or once it is gone. */
export function TasteEntryAsideById(props: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly onClose: () => void;
  readonly onSaved: (scene: TasteScene) => void;
}) {
  const list = useTasteList(props.environmentId);
  const entry = list.data?.entries.find((item) => item.id === props.id);
  if (!entry) return null;
  return (
    <TasteEntryAside
      key={`${entry.id}:${entry.version}`}
      environmentId={props.environmentId}
      entry={entry}
      onClose={props.onClose}
      onSaved={props.onSaved}
    />
  );
}

const EMPTY_FIELDS: TasteFields = {
  scene: null,
  title: "",
  avoid: "",
  want: "",
  recallWhen: "",
  exception: "",
};

export function TasteNewAside(props: {
  readonly environmentId: EnvironmentId;
  /** The category the list is narrowed to, picked up front. */
  readonly scene: TasteScene | null;
  readonly onClose: () => void;
  readonly onCreated: (id: string, scene: TasteScene) => void;
}) {
  const gt = useGT();
  const list = useTasteList(props.environmentId);
  const create = useAtomCommand(vibeBossEnvironment.tasteCreate);
  const [draft, setDraft] = useState<TasteFields>({ ...EMPTY_FIELDS, scene: props.scene });
  const [busy, setBusy] = useState(false);
  const next = trimmed(draft);

  const save = async () => {
    if (!filled(next)) return;
    setBusy(true);
    const result = await create({ environmentId: props.environmentId, input: { fields: next } });
    setBusy(false);
    if (result._tag !== "Success") return;
    toastManager.add({ type: "success", title: gt`Entry added.` });
    list.refresh();
    props.onCreated(result.value.id, next.scene);
  };

  return (
    <VibeBossAside
      title={<T>Add pitfall memory</T>}
      onClose={props.onClose}
      footer={
        <>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="sm" disabled={busy || !filled(next)} onClick={save}>
            <T>Save</T>
          </Button>
        </>
      }
    >
      <AsideField label={<T>Title</T>}>
        <Input
          aria-label={gt`Title`}
          maxLength={60}
          placeholder={gt`e.g. Paginate lists longer than 10 items`}
          value={draft.title}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          autoFocus
        />
      </AsideField>
      <AsideField label={<T>Category</T>}>
        <SceneSelect value={draft.scene} onChange={(scene) => setDraft({ ...draft, scene })} />
      </AsideField>
      <TextFields value={draft} onChange={setDraft} />
    </VibeBossAside>
  );
}
