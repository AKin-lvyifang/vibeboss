import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import type { TasteEntry } from "@t3tools/contracts";
import { part, plural, T, useGT, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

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
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AsideField, VibeBossAside } from "./VibeBossShared";

type TasteFields = Pick<TasteEntry, "scene" | "title" | "avoid" | "want" | "recallWhen">;
type TasteStatus = TasteEntry["status"];

const ALL_SCENES = "";
const REWRITING = "\u0000rewriting";
const STATUS_TONE: Record<TasteStatus, string> = {
  watch: "text-muted-foreground",
  ok: "text-success",
  rewriting: "text-warning",
};

export function useTasteList(environmentId: EnvironmentId) {
  return useEnvironmentQuery(vibeBossEnvironment.tasteList({ environmentId, input: {} }));
}

function StatusLabel({ status }: { status: TasteStatus }) {
  const gt = useGT();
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
  readonly adding: boolean;
  readonly onSelect: (id: string) => void;
  readonly onAdd: () => void;
}) {
  const gt = useGT();
  const list = useTasteList(props.environmentId);
  const [scene, setScene] = useState(ALL_SCENES);
  const entries = list.data?.entries ?? [];
  const scenes = list.data?.scenes ?? [];
  const rewriting = entries.filter((entry) => entry.status === "rewriting").length;
  const shown =
    scene === ALL_SCENES
      ? entries
      : scene === REWRITING
        ? entries.filter((entry) => entry.status === "rewriting")
        : entries.filter((entry) => entry.scene === scene);

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <span className="text-muted-foreground text-xs tabular-nums">
          <T>
            <Var>{entries.length}</Var> in total
          </T>
        </span>
        {scenes.length > 0 ? (
          <ToggleGroup
            className="flex-wrap"
            value={[scene]}
            onValueChange={(next) => setScene(next[0] ?? ALL_SCENES)}
            aria-label={gt`Scene`}
          >
            <Toggle value={ALL_SCENES}>
              <T>All</T>
            </Toggle>
            {scenes.map((item) => (
              <Toggle key={item} value={item}>
                {item}
              </Toggle>
            ))}
            {rewriting > 0 ? (
              <Toggle value={REWRITING}>{gt`${{ count: rewriting }} rewriting`}</Toggle>
            ) : null}
          </ToggleGroup>
        ) : null}
        <span className="flex-1" />
        <Button size="sm" variant="outline" disabled={props.adding} onClick={props.onAdd}>
          <PlusIcon />
          <T>Add</T>
        </Button>
      </div>
      {list.isPending && list.data === null ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : list.error ? (
        <p className="p-4 text-destructive text-sm">{list.error}</p>
      ) : shown.length === 0 ? (
        <p className="p-8 text-center text-muted-foreground text-sm">
          {entries.length === 0 ? <T>No taste memory yet</T> : <T>No memories of this kind</T>}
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
                <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                <Badge variant="outline" size="sm">
                  {entry.scene}
                </Badge>
                {entry.scriptable ? <ScriptableMark hint={entry.scriptable} /> : null}
                <Sparkline entry={entry} />
                <span className="w-12 text-right">
                  <StatusLabel status={entry.status} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const sameFields = (a: TasteFields, b: TasteFields) =>
  a.scene === b.scene &&
  a.title === b.title &&
  a.avoid === b.avoid &&
  a.want === b.want &&
  a.recallWhen === b.recallWhen;

const filled = (fields: TasteFields) => Object.values(fields).every((value) => value.trim() !== "");

function trimmed(fields: TasteFields): TasteFields {
  return {
    scene: fields.scene.trim(),
    title: fields.title.trim(),
    avoid: fields.avoid.trim(),
    want: fields.want.trim(),
    recallWhen: fields.recallWhen.trim(),
  };
}

function TextFields(props: {
  readonly value: TasteFields;
  readonly onChange: (next: TasteFields) => void;
}) {
  const gt = useGT();
  const set = (key: keyof TasteFields) => (event: { target: { value: string } }) =>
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

/** `author` is coming to the contract; until then an entry without quotes was added by hand. */
const isManual = (entry: TasteEntry) =>
  "author" in entry ? entry.author === "user" : entry.sources.length === 0;

/** One entry: what to avoid and want can be changed, the rest is kept by the server. */
export function TasteEntryAside(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: TasteEntry;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const list = useTasteList(props.environmentId);
  const update = useAtomCommand(vibeBossEnvironment.tasteUpdate, { reportFailure: false });
  const remove = useAtomCommand(vibeBossEnvironment.tasteRemove, { reportFailure: false });
  const { entry } = props;
  const [draft, setDraft] = useState<TasteFields>(entry);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const injections = entry.weeklyHits.reduce((sum, week) => sum + week.injections, 0);
  const next = trimmed(draft);
  const changed = !sameFields(next, entry);

  const conflict = () => {
    toastManager.add({
      type: "warning",
      title: gt`Not saved. This entry changed meanwhile; the latest is loaded.`,
    });
    list.refresh();
  };

  const save = async () => {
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
          <Badge variant="outline">{entry.scene}</Badge>
          <StatusLabel status={entry.status} />
          {entry.scriptable ? <ScriptableMark hint={entry.scriptable} /> : null}
          <span className="text-muted-foreground text-xs tabular-nums">
            {gt`Brought in ${plural({ count: injections }, { one: "once", other: part`${{ count: injections }} times` })}`}
          </span>
        </div>
      </div>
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
      {isManual(entry) ? (
        <AsideField label={<T>Source</T>}>
          <p className="text-sm">
            <T>Added by hand</T>
          </p>
        </AsideField>
      ) : (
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
      )}
    </VibeBossAside>
  );
}

const EMPTY_FIELDS: TasteFields = { scene: "", title: "", avoid: "", want: "", recallWhen: "" };

export function TasteNewAside(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onCreated: (id: string) => void;
}) {
  const gt = useGT();
  const list = useTasteList(props.environmentId);
  const create = useAtomCommand(vibeBossEnvironment.tasteCreate);
  const [draft, setDraft] = useState(EMPTY_FIELDS);
  const [busy, setBusy] = useState(false);
  const next = trimmed(draft);
  const scenesId = "taste-scenes";

  const save = async () => {
    setBusy(true);
    const result = await create({ environmentId: props.environmentId, input: { fields: next } });
    setBusy(false);
    if (result._tag !== "Success") return;
    toastManager.add({ type: "success", title: gt`Entry added.` });
    list.refresh();
    props.onCreated(result.value.id);
  };

  return (
    <VibeBossAside
      title={<T>Add taste memory</T>}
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
      <AsideField label={<T>Scene</T>}>
        <Input
          aria-label={gt`Scene`}
          maxLength={60}
          list={scenesId}
          value={draft.scene}
          onChange={(event) => setDraft({ ...draft, scene: event.target.value })}
        />
        <datalist id={scenesId}>
          {(list.data?.scenes ?? []).map((scene) => (
            <option key={scene} value={scene} />
          ))}
        </datalist>
      </AsideField>
      <TextFields value={draft} onChange={setDraft} />
    </VibeBossAside>
  );
}
