// VibeBoss: knowledge update records — batches, their items, and one item's before and after.
import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  KnowledgeChangeDetail,
  KnowledgePointFields,
  KnowledgeUpdates as KnowledgeUpdatesPage,
  KnowledgeUpdatesInput,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useClientSettings } from "../../../hooks/useSettings";
import { useEnvironmentQuery } from "../../../state/query";
import { shellEnvironment } from "../../../state/shell";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { formatDateTimeTimestamp } from "../../../timestampFormat";
import { bumpKnowledgeUpdates, useKnowledgePageStore } from "../../../vibebossKnowledgeStore";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../ui/sheet";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { toastManager } from "../../ui/toast";

export type KnowledgeUpdate = KnowledgeUpdatesPage["updates"][number];
type KnowledgeItem = KnowledgeUpdate["items"][number];
type KnowledgeAction = KnowledgeItem["action"];
type PointType = KnowledgePointFields["type"];
type TopicVersion = NonNullable<NonNullable<KnowledgeChangeDetail["topic"]>["after"]>;
/** A point a topic section links to; a path lets it open the file when no change view applies. */
export type KnowledgeTopicPoint = {
  readonly id: string;
  readonly title: string;
  readonly path: string;
};

const POINT_TYPES: ReadonlyArray<PointType> = ["术语", "口径", "规则", "流程", "问答", "原理"];
const PAGE_SIZE = 20;
const TABLE = "w-full text-sm";
const TH =
  "h-9 whitespace-nowrap px-3 text-left align-middle font-normal text-muted-foreground text-xs";
const TD = "whitespace-nowrap px-3 py-2 align-middle";
const ROW = "border-b last:border-b-0";

/** Reads a query again whenever an organize, edit or undo anywhere commits a new batch. */
export function useRefreshOnKnowledgeUpdates(refresh: () => void) {
  const version = useKnowledgePageStore((state) => state.updatesVersion);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a batch committed from another part of the app changed server data
  useEffect(() => {
    if (version > 0) refresh();
  }, [version, refresh]);
}

/** Like `useRefreshOnKnowledgeUpdates`, and also after a fresh library read (see `recordsVersion`). */
export function useRefreshOnKnowledgeRecords(refresh: () => void) {
  const version = useKnowledgePageStore((state) => state.updatesVersion + state.recordsVersion);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new batch or index refresh changed the visible records
  useEffect(() => {
    if (version > 0) refresh();
  }, [version, refresh]);
}
const ALL_THREADS = "\0all";
const TRAILING_PUNCTUATION = /[\s。．.，,、；;：:！!？?]+$/u;
const WALK_PAGE_SIZE = 50;

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function monthDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : new Intl.DateTimeFormat(undefined, { month: "numeric", day: "numeric" }).format(date);
}

/**
 * Conversation batches name their conversation and manual ones their point. A document batch
 * names the original it read; item paths are generated files, so without a call-limit record the
 * original is read from the first item's sources (see `UpdateName`).
 */
function updateName(update: KnowledgeUpdate): string {
  if (update.threadTitle) return update.threadTitle;
  if (update.threadId) return update.threadId;
  if (update.source === "manual" && update.items[0]) return update.items[0].title;
  const path = update.limits[0]?.path;
  if (path) return fileName(path);
  // A topic refreshed after its points changed has no original to name.
  const topic = update.items.find((item) => item.kind === "topic");
  return topic?.title ?? "-";
}

function documentSource(detail: KnowledgeChangeDetail | null | undefined): string | null {
  const sources = [...(detail?.after?.sources ?? []), ...(detail?.before?.sources ?? [])];
  const source = sources.find((entry) => entry.kind === "document");
  return source?.kind === "document" ? source.path : null;
}

function UpdateName(props: {
  readonly environmentId: EnvironmentId;
  readonly update: KnowledgeUpdate;
}) {
  const { update } = props;
  const first = update.items.find((item) => item.action !== "skipped") ?? update.items[0];
  const needsLookup =
    update.source === "document" && update.limits.length === 0 && first !== undefined;
  const detail = useEnvironmentQuery(
    needsLookup
      ? vibeBossEnvironment.knowledgeChange({
          environmentId: props.environmentId,
          input: { updateId: update.id, entryId: first.entryId },
        })
      : null,
  );
  const path = needsLookup ? documentSource(detail.data) : null;
  return path ? fileName(path) : updateName(update);
}

function useActionLabel() {
  const gt = useGT();
  return (action: KnowledgeAction): string =>
    ({
      add: gt({ context: "knowledge change kind" })`Added`,
      revise: gt({ context: "knowledge change kind" })`Revised`,
      edit: gt({ context: "knowledge change kind" })`Edited`,
      undo: gt({ context: "knowledge change kind" })`Undone`,
      skipped: gt({ context: "knowledge change kind" })`Skipped`,
    })[action];
}

function useSourceLabel() {
  const gt = useGT();
  return (source: KnowledgeUpdate["source"]): string =>
    ({
      conversation: gt({ context: "where a knowledge update came from" })`Conversation`,
      document: gt({ context: "where a knowledge update came from" })`Document`,
      manual: gt({ context: "where a knowledge update came from" })`Manual`,
    })[source];
}

function Correction(props: { readonly correction: KnowledgeItem["corrections"][number] }) {
  const gt = useGT();
  const { replacement } = props.correction;
  const original = props.correction.original.replace(TRAILING_PUNCTUATION, "");
  const date = monthDay(props.correction.changedAt);
  return (
    <p className="rounded-lg border border-warning/30 bg-warning/8 px-3 py-2 text-sm">
      {gt`The original says ${{ original }}; changed to ${{ replacement }} on ${{ date }}`}
    </p>
  );
}

/** One batch's remarks: reworded, and documents that stopped at the call limit. */
function updateRemarks(
  update: KnowledgeUpdate,
  labels: { reworded: string; limit: string; truncated: string },
) {
  return [
    update.reworded ? labels.reworded : null,
    update.limits.length > 0 ? labels.limit : null,
    (update.truncatedReplies ?? 0) > 0 ? labels.truncated : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/** Batches newest first, filtered by conversation, a page at a time. */
export function KnowledgeUpdatesTable(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpen: (update: KnowledgeUpdate) => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const sourceLabel = useSourceLabel();
  const [thread, setThread] = useState(ALL_THREADS);
  const [cursors, setCursors] = useState<ReadonlyArray<number>>([]);
  const [threads, setThreads] = useState<ReadonlyMap<string, string>>(new Map());
  const before = cursors.at(-1);
  const input: KnowledgeUpdatesInput = {
    limit: PAGE_SIZE,
    ...(thread === ALL_THREADS ? {} : { threadId: thread }),
    ...(before === undefined ? {} : { before }),
  };
  const page = useEnvironmentQuery(
    vibeBossEnvironment.knowledgeUpdates({ environmentId: props.environmentId, input }),
  );
  useRefreshOnKnowledgeRecords(page.refresh);
  const updates = page.data?.updates ?? [];
  const missing = updates.filter(
    (update) => update.threadId !== null && !threads.has(update.threadId),
  );
  if (missing.length > 0) {
    const next = new Map(threads);
    for (const update of missing) next.set(update.threadId!, updateName(update));
    setThreads(next);
  }
  const remarks = {
    reworded: gt`Reworded`,
    limit: gt`Call limit reached`,
    truncated: gt`AI reply cut short`,
  };
  const readUpdates = useAtomCommand(vibeBossEnvironment.readKnowledgeUpdates);
  const [walk, setWalk] = useState<"idle" | "loading" | "done">("idle");
  // The filter lists every conversation with a batch, not only those on pages already viewed.
  const loadAllThreads = async () => {
    if (walk !== "idle") return;
    setWalk("loading");
    const found = new Map<string, string>();
    let cursor: number | undefined;
    for (;;) {
      const result = await readUpdates({
        environmentId: props.environmentId,
        input: { limit: WALK_PAGE_SIZE, ...(cursor === undefined ? {} : { before: cursor }) },
      });
      if (result._tag !== "Success") {
        setWalk("idle");
        return;
      }
      for (const update of result.value.updates) {
        if (update.threadId !== null && !found.has(update.threadId)) {
          found.set(update.threadId, updateName(update));
        }
      }
      if (result.value.nextBefore === null) break;
      cursor = result.value.nextBefore;
    }
    setThreads((current) => new Map([...current, ...found]));
    setWalk("done");
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-56 max-w-full">
          <Select
            value={thread}
            onOpenChange={(open) => {
              if (open) void loadAllThreads();
            }}
            onValueChange={(next) => {
              if (typeof next !== "string") return;
              setThread(next);
              setCursors([]);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Conversation`} className="w-full min-w-0">
              <SelectValue>
                {() => (
                  <span className="truncate">
                    {thread === ALL_THREADS
                      ? gt`All conversations`
                      : (threads.get(thread) ?? thread)}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
            {/* Options arrive after opening; trigger-aligned placement sizes the list only once. */}
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value={ALL_THREADS}>{gt`All conversations`}</SelectItem>
              {[...threads].map(([id, title]) => (
                <SelectItem key={id} value={id}>
                  {title}
                </SelectItem>
              ))}
              {walk === "loading" ? (
                <div className="flex justify-center py-1.5">
                  <Spinner />
                </div>
              ) : null}
            </SelectPopup>
          </Select>
        </div>
        <span className="flex-1" />
        {page.isPending ? <Spinner /> : null}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Newer`}
          disabled={cursors.length === 0}
          onClick={() => setCursors(cursors.slice(0, -1))}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Older`}
          disabled={(page.data?.nextBefore ?? null) === null}
          onClick={() => {
            const next = page.data?.nextBefore;
            if (next != null) setCursors([...cursors, next]);
          }}
        >
          <ChevronRightIcon />
        </Button>
      </div>
      {page.error ? <p className="text-destructive text-sm">{page.error}</p> : null}
      <div className="overflow-x-auto rounded-xl border">
        <table className={TABLE} aria-label={gt`Update records`}>
          <thead className="border-b">
            <tr className={ROW}>
              <th className={TH}>
                <T>Time</T>
              </th>
              <th className={TH}>
                <T context="where a knowledge update came from">Source</T>
              </th>
              <th className={TH}>
                <T>Project</T>
              </th>
              <th className={TH}>
                <T>Conversation / document</T>
              </th>
              <th className={`${TH} text-right`}>
                <T context="knowledge change kind">Added</T>
              </th>
              <th className={`${TH} text-right`}>
                <T context="knowledge change kind">Revised</T>
              </th>
              <th className={`${TH} text-right`}>
                <T context="knowledge change kind">Conflicts</T>
              </th>
              <th className={`${TH} text-right`}>
                <T context="knowledge change kind">Skipped</T>
              </th>
              <th className={`${TH} text-right`}>
                <T context="knowledge change kind">Undecided</T>
              </th>
              <th className={TH}>
                <T>Remarks</T>
              </th>
            </tr>
          </thead>
          <tbody>
            {updates.map((update) => (
              <tr
                key={update.id}
                className={`${ROW} cursor-pointer outline-none hover:bg-accent/50 focus-visible:bg-accent/50`}
                tabIndex={0}
                onClick={() => props.onOpen(update)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") props.onOpen(update);
                }}
              >
                <td className={`${TD} text-muted-foreground tabular-nums`}>
                  {formatDateTimeTimestamp(update.createdAt, timestampFormat)}
                </td>
                <td className={TD}>{sourceLabel(update.source)}</td>
                <td className={`${TD} max-w-40 truncate`}>{update.projectTitle ?? "-"}</td>
                <td className={`${TD} max-w-64 truncate font-medium`}>
                  <UpdateName environmentId={props.environmentId} update={update} />
                </td>
                <td className={`${TD} text-right tabular-nums`}>{update.counts.added}</td>
                <td className={`${TD} text-right tabular-nums`}>{update.counts.revised}</td>
                <td className={`${TD} text-right tabular-nums`}>{update.counts.conflicts}</td>
                <td className={`${TD} text-right tabular-nums`}>{update.counts.skipped}</td>
                <td className={`${TD} text-right tabular-nums`}>{update.counts.deferred}</td>
                <td className={`${TD} text-muted-foreground`}>
                  {updateRemarks(update, remarks) || "-"}
                </td>
              </tr>
            ))}
            {page.data && updates.length === 0 ? (
              <tr className={ROW}>
                <td colSpan={10} className="px-3 py-6 text-center text-muted-foreground">
                  <T>No update records</T>
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Field(props: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5rem_1fr] gap-2 text-sm">
      <span className="text-muted-foreground">{props.label}</span>
      <div className="min-w-0 whitespace-pre-wrap break-words">{props.children}</div>
    </div>
  );
}

function VersionBlock(props: {
  readonly title: ReactNode;
  readonly version: KnowledgeChangeDetail["after"];
}) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border px-4 py-3">
      <h3 className="text-muted-foreground text-xs">{props.title}</h3>
      {props.version === null ? (
        <p className="text-muted-foreground text-sm">-</p>
      ) : (
        <>
          <Field label={<T>Name</T>}>{props.version.title}</Field>
          <Field label={<T>Type</T>}>{props.version.type}</Field>
          <Field label={<T>Aliases</T>}>{props.version.aliases.join("、") || "-"}</Field>
          <Field label={<T>Scope</T>}>{props.version.scope}</Field>
          <Field label={<T>Content</T>}>{props.version.body}</Field>
        </>
      )}
    </section>
  );
}

type Origin = NonNullable<KnowledgeItem["origin"]>;

function useOriginLabel() {
  const gt = useGT();
  return (origin: Origin): string =>
    origin === "confirmed_ai" ? gt`AI conclusion, confirmed` : gt`You said`;
}

/**
 * Where a conversation point came from. Sources written before AI conclusions have no role and
 * are the owner's words; the shown version is the one an undo removed when nothing replaced it.
 */
function OriginBlock(props: { readonly data: KnowledgeChangeDetail }) {
  const originLabel = useOriginLabel();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const conversation = (props.data.after ?? props.data.before)?.sources.flatMap((source) =>
    source.kind === "conversation" ? [source] : [],
  );
  if (!conversation?.length && props.data.origin === undefined) return null;
  const origin = props.data.origin ?? "user";
  const ai = (conversation ?? []).filter((source) => source.role === "assistant");
  const own = (conversation ?? []).filter((source) => source.role !== "assistant");
  const confirmedAt =
    props.data.confirmedAt ?? ai.find((source) => source.confirmedAt)?.confirmedAt;
  const quotes = (list: typeof own) => (
    <div className="flex flex-col gap-1.5">
      {list.map((source) => (
        <p key={`${source.messageId}:${source.quote}`}>{source.quote}</p>
      ))}
    </div>
  );
  return (
    <section className="flex flex-col gap-2 rounded-xl border px-4 py-3">
      {origin === "confirmed_ai" || own.length === 0 ? (
        <Field label={<T>Source</T>}>
          {originLabel(origin)}
          {origin === "confirmed_ai" && confirmedAt ? (
            <span className="text-muted-foreground">
              {" · "}
              {formatDateTimeTimestamp(confirmedAt, timestampFormat)}
            </span>
          ) : null}
        </Field>
      ) : null}
      {ai.length > 0 ? <Field label={<T>AI said</T>}>{quotes(ai)}</Field> : null}
      {own.length > 0 ? (
        <Field label={origin === "confirmed_ai" ? <T>You confirmed</T> : <T>You said</T>}>
          {quotes(own)}
        </Field>
      ) : null}
    </section>
  );
}

function splitAliases(text: string): string[] {
  return text
    .split(/[,，、\n]/u)
    .map((alias) => alias.trim())
    .filter((alias) => alias !== "");
}

const SOURCE_LINE = /\n*来源 → \[\[([^\]\n]+)\]\]\s*$/u;

interface TopicSection {
  readonly title: string;
  readonly text: string;
  readonly pointId: string | null;
}

/** A topic body is `## point` sections, each ending in a `来源 → [[K-…]]` line. */
function topicSections(body: string): { lead: string; sections: TopicSection[] } {
  const [lead = "", ...parts] = body.split(/^## /mu);
  return {
    lead: lead.trim(),
    sections: parts.map((part) => {
      const lineEnd = part.indexOf("\n");
      const rest = lineEnd === -1 ? "" : part.slice(lineEnd + 1);
      const source = SOURCE_LINE.exec(rest);
      return {
        title: (lineEnd === -1 ? part : part.slice(0, lineEnd)).trim(),
        text: (source ? rest.slice(0, source.index) : rest).trim(),
        pointId: source?.[1] ?? null,
      };
    }),
  };
}

function composeTopic(lead: string, sections: ReadonlyArray<TopicSection>): string {
  return [
    lead,
    ...sections.map((section) =>
      [`## ${section.title}`, section.text, section.pointId ? `来源 → [[${section.pointId}]]` : ""]
        .filter((part) => part !== "")
        .join("\n\n"),
    ),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

function TopicBlock(props: {
  readonly title: ReactNode;
  readonly version: TopicVersion | null;
  readonly linkFor: (pointId: string) => (() => void) | null;
}) {
  const { version } = props;
  const parsed = version ? topicSections(version.body) : null;
  const sourceIds = (version?.sources ?? []).flatMap((source) =>
    source.kind === "point" ? [source.id] : [],
  );
  return (
    <section className="flex flex-col gap-2 rounded-xl border px-4 py-3">
      <h3 className="text-muted-foreground text-xs">{props.title}</h3>
      {version === null || parsed === null ? (
        <p className="text-muted-foreground text-sm">-</p>
      ) : (
        <>
          <Field label={<T>Name</T>}>{version.title}</Field>
          <Field label={<T>Scope</T>}>{version.scope}</Field>
          {parsed.lead ? <Field label={<T>Content</T>}>{parsed.lead}</Field> : null}
          {parsed.sections.length === 0 && !parsed.lead ? (
            <Field label={<T>Content</T>}>{version.body}</Field>
          ) : null}
          {parsed.sections.map((section, index) => {
            const pointId = section.pointId ?? sourceIds[index] ?? null;
            const open = pointId === null ? null : props.linkFor(pointId);
            return (
              <div key={pointId ?? section.title} className="flex flex-col gap-1 border-t pt-2">
                <h4 className="font-medium text-sm">
                  {open ? (
                    <button
                      type="button"
                      onClick={open}
                      className="text-left text-primary outline-none hover:underline focus-visible:underline"
                    >
                      {section.title}
                    </button>
                  ) : (
                    section.title
                  )}
                </h4>
                <p className="whitespace-pre-wrap break-words text-sm">{section.text || "-"}</p>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

function TopicEditForm(props: {
  readonly initial: TopicVersion;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (topic: { title: string; body: string }) => void;
}) {
  const parsed = topicSections(props.initial.body);
  const sectioned = parsed.sections.length > 0;
  const [title, setTitle] = useState(props.initial.title);
  const [texts, setTexts] = useState(() => parsed.sections.map((section) => section.text));
  const [body, setBody] = useState(props.initial.body);
  const next = sectioned
    ? composeTopic(
        parsed.lead,
        parsed.sections.map((section, index) => ({ ...section, text: texts[index]!.trim() })),
      )
    : body.trim();
  const valid = title.trim() !== "" && next !== "";
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) props.onSave({ title: title.trim(), body: next });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="knowledge-topic-title">
          <T>Name</T>
        </Label>
        <Input
          id="knowledge-topic-title"
          size="sm"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      {sectioned ? (
        parsed.sections.map((section, index) => (
          <div key={section.pointId ?? section.title} className="flex flex-col gap-1.5">
            <Label htmlFor={`knowledge-topic-section-${index}`}>{section.title}</Label>
            <Textarea
              id={`knowledge-topic-section-${index}`}
              rows={4}
              value={texts[index]}
              onChange={(event) =>
                setTexts(texts.map((text, at) => (at === index ? event.target.value : text)))
              }
            />
          </div>
        ))
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="knowledge-topic-body">
            <T>Content</T>
          </Label>
          <Textarea
            id="knowledge-topic-body"
            rows={10}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={!valid || props.busy}>
          <T>Save</T>
        </Button>
      </div>
    </form>
  );
}

function EditForm(props: {
  readonly initial: KnowledgePointFields;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (point: KnowledgePointFields) => void;
}) {
  const gt = useGT();
  const [title, setTitle] = useState(props.initial.title);
  const [type, setType] = useState<PointType>(props.initial.type);
  const [aliases, setAliases] = useState(props.initial.aliases.join("、"));
  const [scope, setScope] = useState(props.initial.scope);
  const [body, setBody] = useState(props.initial.body);
  const valid = title.trim() !== "" && scope.trim() !== "" && body.trim() !== "";
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        props.onSave({
          title: title.trim(),
          type,
          aliases: splitAliases(aliases),
          scope: scope.trim(),
          body: body.trim(),
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="knowledge-edit-title">
          <T>Name</T>
        </Label>
        <Input
          id="knowledge-edit-title"
          size="sm"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label>
          <T>Type</T>
        </Label>
        <Select
          value={type}
          onValueChange={(next) => {
            if (typeof next === "string") setType(next as PointType);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Type`} className="w-full min-w-0">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {POINT_TYPES.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="knowledge-edit-aliases">
          <T>Aliases</T>
        </Label>
        <Input
          id="knowledge-edit-aliases"
          size="sm"
          value={aliases}
          onChange={(event) => setAliases(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="knowledge-edit-scope">
          <T>Scope</T>
        </Label>
        <Input
          id="knowledge-edit-scope"
          size="sm"
          value={scope}
          onChange={(event) => setScope(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="knowledge-edit-body">
          <T>Content</T>
        </Label>
        <Textarea
          id="knowledge-edit-body"
          rows={6}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={!valid || props.busy}>
          <T>Save</T>
        </Button>
      </div>
    </form>
  );
}

function useEditPermissions(environmentId: EnvironmentId) {
  const point = useAtomValue(vibeBossEnvironment.editKnowledgePoint.permissionAtom(environmentId));
  const topic = useAtomValue(vibeBossEnvironment.editKnowledgeTopic.permissionAtom(environmentId));
  return { point, topic };
}

/** One item: what it was, what it became, and the edit and undo it still allows. */
function ChangeView(props: {
  readonly environmentId: EnvironmentId;
  readonly change: { updateId: string; entryId: string };
  readonly startEditing: boolean;
  readonly linkFor: (pointId: string) => (() => void) | null;
  readonly onOpenFile: ((path: string) => void) | null;
  readonly onBack: () => void;
  readonly onChanged: (next: KnowledgeChangeDetail) => void;
}) {
  const gt = useGT();
  const actionLabel = useActionLabel();
  const detail = useEnvironmentQuery(
    vibeBossEnvironment.knowledgeChange({
      environmentId: props.environmentId,
      input: props.change,
    }),
  );
  const edit = useAtomCommand(vibeBossEnvironment.editKnowledgePoint);
  const editTopic = useAtomCommand(vibeBossEnvironment.editKnowledgeTopic);
  const undo = useAtomCommand(vibeBossEnvironment.undoKnowledgeChange);
  const [editing, setEditing] = useState(props.startEditing);
  const [busy, setBusy] = useState(false);
  const data = detail.data;
  const isTopic = data !== null && (data.kind === "topic" || data.topic !== undefined);
  const topicAfter = data?.topic?.after ?? null;
  const editable = useEditPermissions(props.environmentId);
  const allowUndo = useAtomValue(
    vibeBossEnvironment.undoKnowledgeChange.permissionAtom(props.environmentId),
  );
  const canEdit =
    data?.current === true &&
    (isTopic ? editable.topic && topicAfter !== null : editable.point && data.after !== null);
  const canUndo =
    allowUndo &&
    data?.current === true &&
    (data.action === "add" || data.action === "revise" || data.action === "edit");

  const finishSave = async (
    run: () => Promise<{ _tag: string; value?: KnowledgeChangeDetail }>,
  ) => {
    if (!canEdit || busy) return;
    setBusy(true);
    const result = await run();
    setBusy(false);
    detail.refresh();
    if (result._tag !== "Success" || result.value === undefined) return;
    setEditing(false);
    toastManager.add({ type: "success", title: gt`Saved` });
    props.onChanged(result.value);
  };
  const save = (point: KnowledgePointFields) =>
    finishSave(() =>
      edit({ environmentId: props.environmentId, input: { ...props.change, point } }),
    );
  const saveTopic = (topic: { title: string; body: string }) =>
    finishSave(() =>
      editTopic({ environmentId: props.environmentId, input: { ...props.change, topic } }),
    );
  const runUndo = async () => {
    if (!canUndo || busy) return;
    setBusy(true);
    const result = await undo({ environmentId: props.environmentId, input: props.change });
    setBusy(false);
    detail.refresh();
    if (result._tag !== "Success") return;
    toastManager.add({ type: "success", title: gt`Undone` });
    props.onChanged(result.value);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6">
      <div>
        <Button size="xs" variant="ghost" onClick={props.onBack}>
          <ArrowLeftIcon />
          <T>Back</T>
        </Button>
      </div>
      {detail.error ? <p className="text-destructive text-sm">{detail.error}</p> : null}
      {data ? (
        <>
          <div className="flex flex-col gap-1">
            <h3 className="font-medium text-base">{data.title}</h3>
            <p className="text-muted-foreground text-xs">
              {actionLabel(data.action)}
              {data.current || data.action === "skipped" ? null : ` · ${gt`Superseded`}`} ·{" "}
              {data.path}
            </p>
          </div>
          {data.corrections.map((correction) => (
            <Correction key={`${correction.path}:${correction.revision}`} correction={correction} />
          ))}
          {data.action === "skipped" && data.reason ? (
            <Field label={<T>Reason</T>}>{data.reason}</Field>
          ) : null}
          {editing && canEdit && isTopic && topicAfter ? (
            <TopicEditForm
              initial={topicAfter}
              busy={busy}
              onCancel={() => setEditing(false)}
              onSave={(topic) => void saveTopic(topic)}
            />
          ) : editing && canEdit && !isTopic && data.after ? (
            <EditForm
              initial={data.after}
              busy={busy}
              onCancel={() => setEditing(false)}
              onSave={(point) => void save(point)}
            />
          ) : (
            <>
              {data.action === "skipped" ? null : isTopic ? (
                <>
                  <TopicBlock
                    title={<T>Before</T>}
                    version={data.topic?.before ?? null}
                    linkFor={props.linkFor}
                  />
                  <TopicBlock title={<T>After</T>} version={topicAfter} linkFor={props.linkFor} />
                </>
              ) : (
                <>
                  <OriginBlock data={data} />
                  <VersionBlock title={<T>Before</T>} version={data.before} />
                  <VersionBlock title={<T>After</T>} version={data.after} />
                </>
              )}
              {canEdit || canUndo || (isTopic && props.onOpenFile) ? (
                <div className="flex justify-end gap-2">
                  {isTopic && props.onOpenFile ? (
                    <Button size="sm" variant="ghost" onClick={() => props.onOpenFile?.(data.path)}>
                      <T>Open file</T>
                    </Button>
                  ) : null}
                  {canUndo ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void runUndo()}
                    >
                      <T>Undo</T>
                    </Button>
                  ) : null}
                  {canEdit ? (
                    <Button size="sm" disabled={busy} onClick={() => setEditing(true)}>
                      <T context="verb, edit a knowledge point">Edit</T>
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </>
      ) : detail.isPending ? (
        <Spinner />
      ) : null}
    </div>
  );
}

function BatchView(props: {
  readonly environmentId: EnvironmentId;
  readonly update: KnowledgeUpdate;
  readonly onView: (item: KnowledgeItem, edit: boolean) => void;
}) {
  const gt = useGT();
  const actionLabel = useActionLabel();
  const originLabel = useOriginLabel();
  const { update } = props;
  const editable = useEditPermissions(props.environmentId);
  const truncated = update.truncatedReplies ?? 0;
  const counts = [
    [gt({ context: "knowledge change kind" })`Added`, update.counts.added],
    [gt({ context: "knowledge change kind" })`Revised`, update.counts.revised],
    [gt({ context: "knowledge change kind" })`Conflicts`, update.counts.conflicts],
    [gt({ context: "knowledge change kind" })`Skipped`, update.counts.skipped],
    [gt({ context: "knowledge change kind" })`Undecided`, update.counts.deferred],
    ...(update.counts.topics
      ? ([[gt({ context: "knowledge change kind" })`Topics`, update.counts.topics]] as const)
      : []),
  ];
  return (
    <div className="@container flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {counts.map(([label, count]) => (
          <span key={label}>
            <span className="text-muted-foreground">{label} </span>
            <span className="font-medium tabular-nums">{count}</span>
          </span>
        ))}
        {update.reworded ? (
          <Badge variant="warning" size="sm">
            <T>Reworded</T>
          </Badge>
        ) : null}
      </div>
      {truncated > 0 ? (
        <p className="text-muted-foreground text-sm">
          {gt`AI replies kept only in part: ${{ count: truncated }}`}
        </p>
      ) : null}
      {update.items.length > 0 ? (
        <div className="overflow-hidden rounded-xl border @max-lg:shrink-0 @max-lg:overflow-x-auto">
          <table className={`${TABLE} @max-lg:block`} aria-label={gt`Changes in this update`}>
            <thead className="border-b @max-lg:sr-only">
              <tr className={ROW}>
                <th className={TH}>
                  <T>Change</T>
                </th>
                <th className={TH}>
                  <T>Name</T>
                </th>
                <th className={`${TH} text-right`}>
                  <T>Actions</T>
                </th>
              </tr>
            </thead>
            <tbody className="@max-lg:block">
              {update.items.map((item) => (
                <tr
                  key={item.entryId}
                  className={`${ROW} @max-lg:grid @max-lg:grid-cols-[minmax(0,1fr)_auto] @max-lg:items-center`}
                >
                  <td
                    className={`${TD} text-muted-foreground @max-lg:pr-0 @max-lg:whitespace-normal @max-lg:wrap-anywhere`}
                  >
                    {item.kind === "topic" && item.action === "skipped" && item.reason
                      ? item.reason
                      : item.current || item.action === "skipped"
                        ? actionLabel(item.action)
                        : gt`Superseded`}
                    {item.corrections.length > 0 ? ` · ${gt`Conflict`}` : ""}
                    {item.kind !== "topic" && item.origin ? ` · ${originLabel(item.origin)}` : ""}
                  </td>
                  <td
                    className={`${TD} max-w-56 truncate @max-lg:col-span-2 @max-lg:row-start-1 @max-lg:max-w-none @max-lg:pb-0`}
                  >
                    {item.title}
                    {item.kind === "topic" ? (
                      <span className="ms-2">
                        <Badge variant="outline" size="sm">
                          <T context="generated topic document">Topic</T>
                        </Badge>
                      </span>
                    ) : null}
                  </td>
                  <td className={`${TD} text-right`}>
                    <Button size="xs" variant="ghost" onClick={() => props.onView(item, false)}>
                      <T context="verb, opens a knowledge change">View</T>
                    </Button>
                    {(item.kind === "topic" ? editable.topic : editable.point) &&
                    item.current &&
                    item.action !== "skipped" &&
                    item.action !== "undo" ? (
                      <Button size="xs" variant="ghost" onClick={() => props.onView(item, true)}>
                        <T context="verb, edit a knowledge point">Edit</T>
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rounded-xl border px-4 py-6 text-center text-muted-foreground text-sm">
          <T>No knowledge changed in this update</T>
        </p>
      )}
      {update.limits.map((limit) => (
        <section
          key={limit.path}
          aria-label={gt`Call limits`}
          className="flex flex-col gap-2 rounded-xl border px-4 py-3"
        >
          <h3 className="break-all font-medium text-sm">{fileName(limit.path)}</h3>
          <Field label={<T>Calls</T>}>
            <span className="tabular-nums">{limit.calls}</span>
          </Field>
          <Field label={<T>Characters covered</T>}>
            <span className="tabular-nums">
              {limit.processed.toLocaleString()} / {limit.total.toLocaleString()}
            </span>
          </Field>
          <Field label={<T>Stopped because</T>}>{limit.reason}</Field>
        </section>
      ))}
    </div>
  );
}

/**
 * One update batch in a side sheet, read fresh by its id so it follows edits and undos. Opening
 * an item shows its before and after; edits and undos land as new batches, so the caller refreshes.
 */
export function KnowledgeUpdateSheet(props: {
  readonly environmentId: EnvironmentId;
  /** The batch to show, or null when closed; `entryId` opens one of its items straight away. */
  readonly target: {
    updateId: string;
    threadId?: string;
    entryId?: string;
    points?: ReadonlyArray<KnowledgeTopicPoint>;
  } | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const sourceLabel = useSourceLabel();
  const [change, setChange] = useState<{
    updateId: string;
    entryId: string;
    edit: boolean;
  } | null>(null);
  const targetKey =
    props.target === null ? null : `${props.target.updateId}:${props.target.entryId ?? ""}`;
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (targetKey !== openedFor) {
    setOpenedFor(targetKey);
    setChange(
      props.target?.entryId
        ? { updateId: props.target.updateId, entryId: props.target.entryId, edit: false }
        : null,
    );
  }
  const batch = useEnvironmentQuery(
    props.target === null
      ? null
      : vibeBossEnvironment.knowledgeUpdates({
          environmentId: props.environmentId,
          input: {
            updateId: props.target.updateId,
            ...(props.target.threadId ? { threadId: props.target.threadId } : {}),
          },
        }),
  );
  const update = batch.data?.updates[0];
  // Opened from a record rather than its document, a topic's point files come from the topic
  // document, found by the ID in its file name.
  const topicId =
    change !== null &&
    update?.items.some((entry) => entry.kind === "topic" && entry.entryId === change.entryId)
      ? change.entryId
      : null;
  const topicDocs = useEnvironmentQuery(
    props.target?.points === undefined && topicId !== null
      ? vibeBossEnvironment.knowledgeDocuments({
          environmentId: props.environmentId,
          input: { query: topicId },
        })
      : null,
  );
  const points =
    props.target?.points ??
    topicDocs.data?.docs.find((doc) => doc.generated?.id === topicId)?.generated?.points;
  const knowledge = useEnvironmentQuery(
    topicId === null
      ? null
      : vibeBossEnvironment.knowledge({
          environmentId: props.environmentId,
          input: { paged: true },
        }),
  );
  const folder = knowledge.data?.config.folder ?? null;
  const reveal = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const onOpenFile =
    folder === null
      ? null
      : (path: string) =>
          void reveal({
            environmentId: props.environmentId,
            input: {
              cwd: `${folder.replace(/[\\/]+$/, "")}/${path}`,
              editor: "file-manager",
              reveal: true,
            },
          });
  // A section opens its point's change when this batch has one, else the point's file.
  const linkFor = (pointId: string): (() => void) | null => {
    const item = update?.items.find((entry) => entry.kind !== "topic" && entry.entryId === pointId);
    if (item)
      return () => setChange({ updateId: item.updateId, entryId: item.entryId, edit: false });
    const point = points?.find((entry) => entry.id === pointId);
    return point && onOpenFile ? () => onOpenFile(point.path) : null;
  };
  return (
    <Sheet open={props.target !== null} onOpenChange={(open) => (open ? null : props.onClose())}>
      <SheetPopup className="max-w-xl">
        <SheetHeader>
          <div className="pe-8">
            <SheetTitle>
              {update ? (
                <UpdateName environmentId={props.environmentId} update={update} />
              ) : (
                gt`Update record`
              )}
            </SheetTitle>
          </div>
          {update ? (
            <p className="text-muted-foreground text-xs">
              {[
                sourceLabel(update.source),
                update.projectTitle,
                formatDateTimeTimestamp(update.createdAt, timestampFormat),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
        </SheetHeader>
        {batch.error ? <p className="px-6 text-destructive text-sm">{batch.error}</p> : null}
        {change !== null ? (
          <ChangeView
            key={`${change.updateId}:${change.entryId}`}
            environmentId={props.environmentId}
            change={{ updateId: change.updateId, entryId: change.entryId }}
            startEditing={change.edit}
            linkFor={linkFor}
            onOpenFile={onOpenFile}
            onBack={() => setChange(null)}
            onChanged={(next) => {
              batch.refresh();
              bumpKnowledgeUpdates();
              setChange({ updateId: next.updateId, entryId: next.entryId, edit: false });
            }}
          />
        ) : update ? (
          <BatchView
            environmentId={props.environmentId}
            update={update}
            onView={(item, edit) =>
              setChange({ updateId: item.updateId, entryId: item.entryId, edit })
            }
          />
        ) : batch.isPending ? (
          <div className="px-6">
            <Spinner />
          </div>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

/** Starts organizing now and reports how it went; the overview it belongs to refreshes after. */
export function useOrganizeKnowledgeNow(environmentId: EnvironmentId | null, threadId?: string) {
  const gt = useGT();
  const organize = useAtomCommand(vibeBossEnvironment.organizeKnowledgeNow);
  const allowed = useAtomValue(
    vibeBossEnvironment.organizeKnowledgeNow.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const run = async (): Promise<boolean> => {
    if (environmentId === null || !allowed || busy) return false;
    setBusy(true);
    const result = await organize({
      environmentId,
      input: threadId === undefined ? {} : { threadId },
    });
    setBusy(false);
    if (result._tag !== "Success") return false;
    const { status, failedCount } = result.value;
    bumpKnowledgeUpdates();
    if (status === "committed")
      toastManager.add({ type: "success", title: gt`Knowledge organized` });
    else if (status === "empty")
      toastManager.add({ type: "info", title: gt`Nothing new to organize` });
    else if (status === "running")
      toastManager.add({ type: "info", title: gt`Already organizing` });
    else if (status === "disabled")
      toastManager.add({ type: "warning", title: gt`Knowledge is off for these conversations` });
    else if (status === "partial")
      toastManager.add({
        type: "warning",
        title: gt`Partly organized. ${{ count: failedCount }} failed; try again.`,
      });
    else toastManager.add({ type: "error", title: gt`Organizing failed. Try again.` });
    return true;
  };
  return { run, busy, allowed };
}

const RUNNING_POLL_MS = 3000;

/** The knowledge overview, read again every few seconds while an organizer run is under way. */
export function useKnowledgeOverview(environmentId: EnvironmentId | null, threadId?: string) {
  const overview = useEnvironmentQuery(
    environmentId === null
      ? null
      : vibeBossEnvironment.knowledgeOverview({
          environmentId,
          input: threadId === undefined ? {} : { threadId },
        }),
  );
  const running = overview.data?.running === true;
  const { refresh } = overview;
  useRefreshOnKnowledgeRecords(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server has no push for organizer runs, so poll until it goes idle
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);
  return overview;
}
