import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  VibeBossMemoryFile,
  VibeBossMemoryKind,
  VibeBossMemoryLogEntry,
  VibeBossMemoryState,
} from "@t3tools/contracts/vibebossMemory";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  BrainIcon,
  BrushCleaningIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDotIcon,
  FileTextIcon,
  FolderOpenIcon,
  HistoryIcon,
  ListChecksIcon,
  PencilIcon,
  PlusIcon,
  RulerIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { formatDayAwareTimestamp, formatShortTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  CLOSED_TASK_GROUPS,
  currentBody,
  findMemoryFile,
  groupTasks,
  type MemoryView,
  newTaskContent,
  parseMemoryView,
  staleTaskDays,
  taskBody,
  type TaskGroupKey,
} from "./projectMemory.logic";
import {
  memoryDraftKey,
  requestOnMemoryFile,
  setMemoryDraft,
  useMemoryDrafts,
  useMemoryRequests,
} from "./projectMemoryDrafts";
import { refreshProjectMemory } from "./refreshProjectMemory";

const LIST_KINDS = new Set<VibeBossMemoryKind>(["spec", "task", "archive"]);
const INDENT = ["ps-2", "ps-7", "ps-12", "ps-17"] as const;

export const KIND_ICON = {
  current: FileTextIcon,
  decisions: ListChecksIcon,
  spec: RulerIcon,
  task: CircleDotIcon,
  archive: ArchiveIcon,
} as const;

interface MemoryTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function useTimestamp() {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const messages = useMessages();
  return (iso: string) =>
    formatDayAwareTimestamp(iso, timestampFormat, undefined, undefined, messages);
}

export function useKindLabel() {
  const gt = useGT();
  return (kind: VibeBossMemoryKind) =>
    ({
      current: gt`Current state`,
      decisions: gt`Decisions`,
      spec: gt`Project specs`,
      task: gt`Tasks`,
      archive: gt({ context: "noun, finished tasks" })`Archive`,
    })[kind];
}

function IconAction(props: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={props.label}
            disabled={props.disabled}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.label}</TooltipPopup>
    </Tooltip>
  );
}

/** Tidy and Open folder: shown at the right of every view's header. */
function MemoryTools(props: MemoryTarget & { folder: string; onTidied: () => void }) {
  const gt = useGT();
  const tidyMemory = useAtomCommand(vibeBossEnvironment.tidyMemory);
  const reveal = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const [tidying, setTidying] = useState(false);
  return (
    <>
      <IconAction
        label={tidying ? gt`Tidying…` : gt({ context: "verb, tidies project memory" })`Tidy`}
        disabled={tidying}
        onClick={async () => {
          setTidying(true);
          await tidyMemory({
            environmentId: props.environmentId,
            input: { projectId: props.projectId },
          });
          setTidying(false);
          props.onTidied();
        }}
      >
        <BrushCleaningIcon aria-hidden className={tidying ? "animate-pulse" : undefined} />
      </IconAction>
      <IconAction
        label={gt`Open folder`}
        onClick={() =>
          void reveal({
            environmentId: props.environmentId,
            input: { cwd: props.folder, editor: "file-manager", reveal: false },
          })
        }
      >
        <FolderOpenIcon aria-hidden />
      </IconAction>
    </>
  );
}

function Header(props: { back?: () => void; title: string; children?: ReactNode }) {
  const gt = useGT();
  return (
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-1 ps-4 pe-2">
      {props.back ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Back`}
          onClick={props.back}
          className="-ms-2"
        >
          <ArrowLeftIcon aria-hidden />
        </Button>
      ) : null}
      {/* On a narrow page the buttons move below a file's name instead of squeezing it out. */}
      <h2
        className={cn(
          "min-w-0 flex-1 truncate font-semibold text-sm",
          props.back && "basis-20 leading-11",
        )}
      >
        {props.title}
      </h2>
      <div className="ms-auto flex shrink-0 items-center gap-0.5">{props.children}</div>
    </div>
  );
}

/** Passes on what a request brought back, or says that it failed and gives null. */
function useSaved(failureTitle?: string) {
  const gt = useGT();
  const messages = useMessages();
  return <A, E>(result: AtomCommandResult<A, E>): A | null => {
    if (result._tag === "Success") return result.value;
    toastManager.add({
      type: "error",
      title: failureTitle ?? gt`Could not save`,
      description: errorDisplayMessage(squashAtomCommandFailure(result), messages) ?? undefined,
    });
    return null;
  };
}

/** Says why reading failed. Anything shown below it is from the last time it worked. */
function ReadError(props: { error: string | null; onRetry: () => void; className?: string }) {
  if (props.error === null) return null;
  return (
    <div
      className={cn(
        "mb-3 flex flex-wrap items-center gap-2 text-destructive text-sm",
        props.className,
      )}
    >
      <span className="min-w-0 wrap-anywhere">{props.error}</span>
      <Button size="xs" variant="outline" onClick={props.onRetry}>
        <T>Retry</T>
      </Button>
    </div>
  );
}

/** One file's text and the draft over it. Reading the file again leaves the draft alone. */
function useMemoryEditor(props: {
  target: MemoryTarget;
  path: string;
  /** Null for a file that is not there yet: it reads as empty and a save creates it. */
  file: VibeBossMemoryFile | null;
  onSaved: () => void;
}) {
  const { target, path, file } = props;
  const content = useEnvironmentQuery(
    file
      ? vibeBossEnvironment.readMemory({
          environmentId: target.environmentId,
          input: { projectId: target.projectId, path },
        })
      : null,
  );
  const gt = useGT();
  const write = useAtomCommand(vibeBossEnvironment.writeMemory);
  const readFile = useAtomQueryRunner(vibeBossEnvironment.readMemory, { refresh: true });
  const saved = useSaved();
  const key = memoryDraftKey(target, path);
  const draft = useMemoryDrafts((drafts) => drafts[key]?.text ?? null);
  const setDraft = (next: string | null) =>
    setMemoryDraft(
      key,
      next === null
        ? null
        : { text: next, file, version: useMemoryDrafts.getState()[key]?.version },
    );
  const busy = useMemoryRequests((requests) => requests[key] ?? false);
  // A draft that was already open when the page came back must not take the focus.
  const [started, setStarted] = useState(false);
  const text = file ? (content.data?.content ?? null) : "";
  // Until the file is read again, an edit would start from its earlier text.
  const ready = text !== null && !content.isPending && content.error === null;
  const readError = <ReadError error={content.error} onRetry={content.refresh} />;
  const start = () => {
    setStarted(true);
    if (text !== null) setMemoryDraft(key, { text, file, version: content.data?.version });
  };
  const save = async () => {
    if (draft === null) return;
    await requestOnMemoryFile(key, async () => {
      const { environmentId, projectId } = target;
      const version = useMemoryDrafts.getState()[key]?.version;
      const startFrom = (next: string | undefined) => {
        const kept = useMemoryDrafts.getState()[key];
        if (kept !== undefined) setMemoryDraft(key, { ...kept, version: next });
      };
      const readVersion = async () => {
        const latest = await readFile({ environmentId, input: { projectId, path } });
        return latest._tag === "Success" ? latest.value.version : undefined;
      };
      const result = await write({
        environmentId,
        input: {
          projectId,
          path,
          content: draft,
          ...(version === undefined ? {} : { expectedVersion: version }),
          ...(version === undefined && file === null ? { createOnly: true } : {}),
        },
      });
      if (result._tag === "Failure" && version !== undefined) {
        const latest = await readVersion();
        if (latest !== undefined && latest !== version) {
          startFrom(latest);
          toastManager.add({
            type: "warning",
            title: gt`This was updated elsewhere. The latest is loaded; your edits are kept, save again.`,
          });
          content.refresh();
          return;
        }
      }
      if (saved(result) === null) return;
      // Words typed while this was saving are still unsaved, so only the saved text goes.
      if (useMemoryDrafts.getState()[key]?.text === draft) setDraft(null);
      else startFrom(await readVersion());
      content.refresh();
      props.onSaved();
    });
  };
  return { key, text, ready, readError, draft, setDraft, start, started, busy, save };
}

/** One file: read as Markdown, edited in place. */
export function MemoryDocument(props: {
  target: MemoryTarget;
  memory: VibeBossMemoryState;
  file: VibeBossMemoryFile;
  title: string;
  tools: ReactNode;
  back: (() => void) | undefined;
  onChanged: () => void;
  onArchived: () => void;
  onDeleted: () => void;
}) {
  const gt = useGT();
  const time = useTimestamp();
  const { file, target } = props;
  const editor = useMemoryEditor({ target, path: file.path, file, onSaved: props.onChanged });
  const { draft, setDraft, busy, save } = editor;
  const archive = useAtomCommand(vibeBossEnvironment.archiveMemory);
  const deleteSpec = useAtomCommand(vibeBossEnvironment.deleteMemorySpec);
  const canDelete = useAtomValue(
    vibeBossEnvironment.deleteMemorySpec.permissionAtom(target.environmentId),
  );
  const deleted = useSaved(gt`Could not delete`);
  const readList = useAtomQueryRunner(vibeBossEnvironment.memory);
  const registry = useContext(RegistryContext);
  const shownPath = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a delete that returns after the user moved on must not take them back
  useEffect(() => {
    shownPath.current = file.path;
    return () => {
      shownPath.current = null;
    };
  }, [file.path]);
  const remove = () =>
    requestOnMemoryFile(editor.key, async () => {
      const { environmentId, projectId } = target;
      const input = { projectId, path: file.path };
      if (deleted(await deleteSpec({ environmentId, input })) === null) return;
      setDraft(null);
      if (shownPath.current === file.path) props.onDeleted();
      refreshProjectMemory(registry, target);
      // Until the list is read again it still offers this file.
      await readList({ environmentId, input: { projectId } });
    });
  const text = editor.text ?? "";
  const state = file.progress?.state ?? null;
  const taskGroupLabel = useTaskGroupLabel();

  return (
    <>
      <Header title={props.title} {...(props.back ? { back: props.back } : {})}>
        {draft !== null ? (
          <>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              {gt`Cancel`}
            </Button>
            <Button size="xs" disabled={busy} onClick={() => void save()}>
              <T>Save</T>
            </Button>
          </>
        ) : (
          <>
            {file.kind === "task" ? (
              <IconAction
                label={gt({ context: "verb, moves a finished task to the archive" })`Archive`}
                onClick={async () => {
                  const result = await archive({
                    environmentId: target.environmentId,
                    input: { projectId: target.projectId, path: file.path },
                  });
                  if (result._tag === "Success") props.onArchived();
                }}
              >
                <ArchiveIcon aria-hidden />
              </IconAction>
            ) : null}
            {file.kind === "spec" ? (
              <IconAction
                label={gt({ context: "verb, deletes a project spec" })`Delete`}
                disabled={busy || !canDelete}
                onClick={() => void remove()}
              >
                <Trash2Icon aria-hidden />
              </IconAction>
            ) : null}
            <IconAction label={gt`Edit`} disabled={busy || !editor.ready} onClick={editor.start}>
              <PencilIcon aria-hidden />
            </IconAction>
            {props.tools}
          </>
        )}
      </Header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {draft !== null ? (
          <div className="flex h-full flex-col gap-2">
            {file.kind === "decisions" ? (
              <p className="text-muted-foreground text-xs">
                <T>Add new decisions at the end. Earlier decisions stay.</T>
              </p>
            ) : null}
            <Textarea
              autoFocus={editor.started}
              aria-label={props.title}
              fill
              className="min-h-80 flex-1"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
        ) : (
          <>
            {editor.readError}
            {state === null ? (
              <p className="mb-3 text-muted-foreground text-xs tabular-nums">
                {time(file.modifiedAt)}
              </p>
            ) : (
              <div className="mb-3.5 rounded-lg bg-accent px-3 py-2.5 text-sm">
                <div className="mb-0.5 flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium">{taskGroupLabel(state)}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {time(file.modifiedAt)}
                  </span>
                </div>
                <p dir="auto" className="wrap-anywhere">
                  {file.progress?.summary}
                </p>
              </div>
            )}
            {editor.text === null ? null : text.trim() === "" ? (
              <p className="text-muted-foreground text-sm">
                <T>Nothing here yet</T>
              </p>
            ) : (
              <ChatMarkdown
                text={taskBody(file, text)}
                cwd={props.memory.folder}
                environmentId={target.environmentId}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}

function useTaskGroupLabel() {
  const gt = useGT();
  return (key: TaskGroupKey) =>
    ({
      等你定: gt({ context: "group of project memory tasks" })`Waiting on you`,
      进行中: gt({ context: "group of project memory tasks" })`In progress`,
      等实测: gt({ context: "group of project memory tasks" })`Needs a real test`,
      暂停: gt({ context: "group of project memory tasks" })`Paused`,
      none: gt({ context: "group of project memory tasks" })`No progress noted`,
    })[key];
}

function TaskRow(props: { file: VibeBossMemoryFile; onOpen: () => void }) {
  const gt = useGT();
  const time = useTimestamp();
  const { file } = props;
  const stale = staleTaskDays(file);
  const summary = file.progress?.summary ?? "";
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className="block w-full rounded-md py-1.5 ps-7.5 pe-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
    >
      <span className="flex items-baseline gap-x-2 @max-xs/memory:flex-wrap">
        <span
          dir="auto"
          className="min-w-0 flex-1 truncate font-medium @max-xs/memory:flex-auto @max-xs/memory:whitespace-normal @max-xs/memory:wrap-anywhere"
        >
          {file.title}
        </span>
        <span
          className={cn(
            "ms-auto shrink-0 text-xs tabular-nums",
            stale === null ? "text-muted-foreground" : "text-warning-foreground",
          )}
        >
          {stale === null ? time(file.modifiedAt) : gt`No update in ${{ count: stale }} days`}
        </span>
      </span>
      {summary === "" ? null : (
        <span dir="auto" className="line-clamp-2 text-muted-foreground wrap-anywhere">
          {summary}
        </span>
      )}
    </button>
  );
}

function TaskGroups(props: {
  files: ReadonlyArray<VibeBossMemoryFile>;
  closed: ReadonlySet<TaskGroupKey>;
  onToggle: (key: TaskGroupKey) => void;
  onOpen: (file: VibeBossMemoryFile) => void;
}) {
  const label = useTaskGroupLabel();
  const groups = groupTasks(props.files);
  if (groups.length === 0) {
    return (
      <p className="px-2 py-1 text-muted-foreground text-sm">
        <T>No tasks yet</T>
      </p>
    );
  }
  return groups.map(({ key, tasks }) => {
    const isOpen = !props.closed.has(key);
    const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon;
    return (
      <section key={key} className="not-first:mt-2">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => props.onToggle(key)}
          className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left font-medium text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
        >
          <Chevron aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {label(key)}
          <span className="font-normal text-muted-foreground text-xs tabular-nums">
            {tasks.length}
          </span>
        </button>
        {isOpen
          ? tasks.map((file) => (
              <TaskRow key={file.path} file={file} onOpen={() => props.onOpen(file)} />
            ))
          : null}
      </section>
    );
  });
}

/** `current.md` below the tasks: what belongs to no single task, edited in place. */
function OtherNotes(props: {
  target: MemoryTarget;
  memory: VibeBossMemoryState;
  /** False while the file list is read again, when a file just created is still missing from it. */
  listed: boolean;
  onChanged: () => void;
}) {
  const gt = useGT();
  const file = props.memory.files.find((candidate) => candidate.kind === "current") ?? null;
  const editor = useMemoryEditor({
    target: props.target,
    path: "current.md",
    file,
    onSaved: props.onChanged,
  });
  const { text, draft, setDraft, start, started, busy, save } = editor;
  const ready = !busy && editor.ready && (file !== null || props.listed);
  const body = text === null ? null : currentBody(text);
  return (
    <section className="mt-4 border-t pt-3">
      <div className="flex h-8 items-center ps-2">
        <h3 className="min-w-0 flex-1 font-medium text-sm">
          <T context="project notes that belong to no single task">Other notes</T>
        </h3>
        {draft === null ? (
          <IconAction label={gt`Edit other notes`} disabled={!ready} onClick={start}>
            <PencilIcon aria-hidden />
          </IconAction>
        ) : null}
      </div>
      <div className="px-2 py-1">
        {draft === null ? editor.readError : null}
        {draft !== null ? (
          <>
            <Textarea
              autoFocus={started}
              aria-label={gt({
                context: "project notes that belong to no single task",
              })`Other notes`}
              fill
              className="min-h-40"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <div className="mt-2 flex justify-end gap-2">
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                {gt`Cancel`}
              </Button>
              <Button size="xs" disabled={busy} onClick={() => void save()}>
                <T>Save</T>
              </Button>
            </div>
          </>
        ) : body === null ? null : body === "" ? (
          <p className="text-muted-foreground text-sm">
            <T>Nothing here yet</T>
          </p>
        ) : (
          <ChatMarkdown
            text={body}
            cwd={props.memory.folder}
            environmentId={props.target.environmentId}
          />
        )}
      </div>
    </section>
  );
}

function toggled<A>(set: ReadonlySet<A>, key: A): ReadonlySet<A> {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Spec files nested by folder: `spec/界面/文案.md` sits in the 界面 folder. */
interface SpecFolder {
  readonly folders: Map<string, SpecFolder>;
  readonly files: Array<VibeBossMemoryFile>;
}

function specTree(files: ReadonlyArray<VibeBossMemoryFile>): SpecFolder {
  const root: SpecFolder = { folders: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const part of file.path.split("/").slice(1, -1)) {
      let next = node.folders.get(part);
      if (next === undefined) {
        next = { folders: new Map(), files: [] };
        node.folders.set(part, next);
      }
      node = next;
    }
    node.files.push(file);
  }
  return root;
}

const ROW =
  "flex min-h-9 w-full items-center gap-2 rounded-md pe-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";

function FileRow(props: { file: VibeBossMemoryFile; depth: number; onOpen: () => void }) {
  const time = useTimestamp();
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className={cn(INDENT[Math.min(props.depth, INDENT.length - 1)], ROW)}
    >
      <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">
        {props.file.kind === "archive"
          ? props.file.path.replace(/^archive\//, "").replace(/\.md$/, "")
          : props.file.title}
      </span>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
        {time(props.file.modifiedAt)}
      </span>
    </button>
  );
}

function SpecRows(props: {
  folder: SpecFolder;
  depth: number;
  prefix: string;
  closed: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onOpen: (file: VibeBossMemoryFile) => void;
}) {
  return (
    <>
      {[...props.folder.folders].map(([name, child]) => {
        const key = `${props.prefix}${name}/`;
        const isOpen = !props.closed.has(key);
        const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon;
        return (
          <div key={key}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => props.onToggle(key)}
              className={cn(INDENT[Math.min(props.depth, INDENT.length - 1)], ROW)}
            >
              <Chevron aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
            </button>
            {isOpen ? (
              <SpecRows {...props} folder={child} depth={props.depth + 1} prefix={key} />
            ) : null}
          </div>
        );
      })}
      {props.folder.files.map((file) => (
        <FileRow
          key={file.path}
          file={file}
          depth={props.depth}
          onOpen={() => props.onOpen(file)}
        />
      ))}
    </>
  );
}

function NewFileInput(props: {
  placeholder: string;
  onCreate: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  // The file opens in place of this input, so anything typed after Enter would be lost.
  const [creating, setCreating] = useState(false);
  const submit = async () => {
    const trimmed = name.trim().replace(/^\/+|\/+$/g, "");
    if (trimmed === "") return;
    setCreating(true);
    await props.onCreate(trimmed);
    setCreating(false);
  };
  return (
    <div className="mb-2 flex items-center gap-2">
      <Input
        size="sm"
        autoFocus
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        readOnly={creating}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => (name.trim() === "" ? props.onCancel() : undefined)}
        onKeyDown={(event) => {
          if (creating || event.nativeEvent.isComposing) return;
          if (event.key === "Enter") void submit();
          if (event.key === "Escape") props.onCancel();
        }}
      />
    </div>
  );
}

function LogList(props: {
  target: MemoryTarget;
  onOpen: (entry: VibeBossMemoryLogEntry) => void;
  onUndone: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const log = useEnvironmentQuery(
    vibeBossEnvironment.memoryLog({
      environmentId: props.target.environmentId,
      input: { projectId: props.target.projectId },
    }),
  );
  const undo = useAtomCommand(vibeBossEnvironment.undoMemory);
  const [busy, setBusy] = useState(false);
  const days = new Map<string, Array<VibeBossMemoryLogEntry>>();
  for (const entry of log.data?.entries ?? []) {
    const day = new Date(entry.at).toLocaleDateString();
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  const author = (entry: VibeBossMemoryLogEntry) =>
    entry.author === "agent"
      ? gt({ context: "the lead agent that wrote project memory" })`Lead`
      : entry.author === "user"
        ? gt`You`
        : gt`VibeBoss`;
  if (log.data !== undefined && days.size === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <T>No updates yet</T>
      </p>
    );
  }
  return (
    <>
      {[...days].map(([day, entries]) => (
        <div key={day} className="@container/log mb-3">
          <div className="px-2 pb-1 text-muted-foreground text-xs">{day}</div>
          {entries.map((entry) => (
            <div
              key={entry.id}
              className="flex min-h-10 items-center gap-2 rounded-md px-2 @max-[13rem]/log:flex-wrap @max-[13rem]/log:gap-y-0 @max-[13rem]/log:py-1"
            >
              <span className="w-16 shrink-0 text-muted-foreground text-xs tabular-nums @max-[13rem]/log:me-auto @max-[13rem]/log:w-auto">
                {formatShortTimestamp(entry.at, timestampFormat)}
              </span>
              <button
                type="button"
                disabled={entry.paths.length === 0}
                onClick={() => props.onOpen(entry)}
                className="min-w-0 flex-1 py-1 text-left @max-[13rem]/log:order-last @max-[13rem]/log:basis-full @max-[13rem]/log:[&>span]:whitespace-normal @max-[13rem]/log:[&>span]:wrap-anywhere"
              >
                <span
                  className={cn(
                    "block truncate text-sm",
                    entry.undone ? "text-muted-foreground line-through" : "font-medium",
                  )}
                >
                  {entry.summary}
                </span>
                <span className="block truncate text-muted-foreground text-xs">
                  {entry.source === "" ? author(entry) : `${author(entry)} · ${entry.source}`}
                </span>
              </button>
              {entry.undone ? (
                <span className="shrink-0 text-muted-foreground text-xs">
                  <T>Undone</T>
                </span>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await undo({
                      environmentId: props.target.environmentId,
                      input: { projectId: props.target.projectId, logId: entry.id },
                    });
                    setBusy(false);
                    log.refresh();
                    props.onUndone();
                  }}
                >
                  <T>Undo</T>
                </Button>
              )}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

export function EmptyMemory(props: MemoryTarget & { legacy: boolean; onCreated: () => void }) {
  const gt = useGT();
  const create = useAtomCommand(vibeBossEnvironment.createMemory);
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <BrainIcon aria-hidden className="size-7 text-muted-foreground" />
      <p className="text-muted-foreground text-sm">
        {props.legacy ? gt`No memory yet. Codex memory found.` : gt`No memory yet`}
      </p>
      <Button
        size="sm"
        disabled={creating}
        onClick={async () => {
          setCreating(true);
          await create({
            environmentId: props.environmentId,
            input: { projectId: props.projectId },
          });
          setCreating(false);
          props.onCreated();
        }}
      >
        {creating
          ? props.legacy
            ? gt`Creating and importing…`
            : gt`Creating…`
          : props.legacy
            ? gt`Create memory and import`
            : gt`Create memory`}
      </Button>
    </div>
  );
}

/** A project's memory as a right panel tab: categories on the left, the chosen one beside them. */
export function ProjectMemoryPanel(
  props: MemoryTarget & { view: string | undefined; onViewChange: (view: string) => void },
) {
  const gt = useGT();
  const kindLabel = useKindLabel();
  const { environmentId, projectId } = props;
  const list = useEnvironmentQuery(
    vibeBossEnvironment.memory({ environmentId, input: { projectId } }),
  );
  const memory = list.data;
  const [closedFolders, setClosedFolders] = useState<ReadonlySet<string>>(new Set());
  const [closedGroups, setClosedGroups] = useState(CLOSED_TASK_GROUPS);
  const [adding, setAdding] = useState<"task" | "spec" | null>(null);
  const readLatest = useAtomQueryRunner(vibeBossEnvironment.memory, { refresh: true });
  const write = useAtomCommand(vibeBossEnvironment.writeMemory);
  const saved = useSaved();
  const registry = useContext(RegistryContext);
  const ownerWindow = useOwnerWindow();
  const { category, path } = parseMemoryView(props.view);
  const editing = useMemoryDrafts((drafts) =>
    path === null ? undefined : drafts[memoryDraftKey(props, path)]?.file,
  );
  const openPath =
    path ?? (category === "current" || category === "decisions" ? `${category}.md` : undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- agents and editors change the files while the window is in the background
  useEffect(() => {
    const onFocus = () =>
      refreshProjectMemory(registry, { environmentId, projectId, path: openPath });
    ownerWindow.addEventListener("focus", onFocus);
    return () => ownerWindow.removeEventListener("focus", onFocus);
  }, [registry, ownerWindow, environmentId, projectId, openPath]);
  const refresh = () =>
    refreshProjectMemory(registry, { environmentId, projectId, path: openPath });

  const listError = <ReadError error={list.error} onRetry={refresh} className="m-0 px-4 pt-3" />;
  if (memory == null) return listError;
  if (!memory.available) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-muted-foreground text-sm">
        <T>This project's folder is not reachable from here.</T>
      </div>
    );
  }
  if (!memory.exists) {
    return (
      <EmptyMemory
        environmentId={props.environmentId}
        projectId={props.projectId}
        legacy={memory.legacy}
        onCreated={refresh}
      />
    );
  }

  const show = (view: string) => {
    setAdding(null);
    props.onViewChange(view);
    refresh();
  };
  const byKind = (kind: VibeBossMemoryKind) => memory.files.filter((file) => file.kind === kind);
  const tools = (
    <MemoryTools
      environmentId={props.environmentId}
      projectId={props.projectId}
      folder={memory.folder}
      onTidied={refresh}
    />
  );
  const openFile = (file: VibeBossMemoryFile) =>
    show(LIST_KINDS.has(file.kind) ? `file:${file.path}` : file.kind);
  const createFile = async (filePath: string, content: string) => {
    // An older server ignores `createOnly` and would replace a file that is there by now.
    const latest = saved(await readLatest({ environmentId, input: { projectId } }));
    if (latest === null) return;
    const existing = findMemoryFile(latest.files, filePath);
    if (existing) return openFile(existing);
    const result = await write({
      environmentId: props.environmentId,
      input: {
        projectId: props.projectId,
        path: filePath,
        content,
        createOnly: true,
      },
    });
    if (saved(result) !== null) show(`file:${filePath}`);
  };

  const navItem = (view: MemoryView, label: string, Icon: typeof FileTextIcon, count?: number) => (
    <button
      key={view}
      type="button"
      aria-current={category === view ? "page" : undefined}
      onClick={() => show(view)}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent hover:text-foreground @max-md/merged-memory:w-auto @max-md/merged-memory:shrink-0",
        category === view ? "bg-accent font-medium text-foreground" : "text-muted-foreground",
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count === undefined ? null : (
        <span className="text-muted-foreground text-xs tabular-nums">{count}</span>
      )}
    </button>
  );

  const newFileInput = (
    <NewFileInput
      placeholder={adding === "spec" ? gt`Spec name, or folder/name` : gt`Task name`}
      onCancel={() => setAdding(null)}
      onCreate={(name) => {
        if (adding === "spec") return createFile(`spec/${name}.md`, "");
        const title = name.replaceAll("/", " ");
        return createFile(`tasks/${title}.md`, newTaskContent(title));
      }}
    />
  );

  let body: ReactNode;
  const openedFile =
    path !== null
      ? (findMemoryFile(memory.files, path) ?? editing ?? undefined)
      : category === "decisions"
        ? byKind(category)[0]
        : undefined;
  if (category === "log") {
    body = (
      <>
        <Header title={gt`Update history`}>{tools}</Header>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
          <LogList
            target={props}
            onUndone={refresh}
            onOpen={(entry) => {
              const file = memory.files.find((candidate) => entry.paths.includes(candidate.path));
              if (file) openFile(file);
            }}
          />
        </div>
      </>
    );
  } else if (openedFile !== undefined) {
    body = (
      <MemoryDocument
        key={openedFile.path}
        target={props}
        memory={memory}
        file={openedFile}
        title={LIST_KINDS.has(openedFile.kind) ? openedFile.title : kindLabel(openedFile.kind)}
        tools={tools}
        back={path !== null ? () => show(category) : undefined}
        onChanged={refresh}
        onArchived={() => show("current")}
        onDeleted={() => {
          setAdding(null);
          props.onViewChange("spec");
        }}
      />
    );
  } else if (category === "current") {
    body = (
      <>
        <Header title={kindLabel("current")}>
          <IconAction label={gt`New task`} onClick={() => setAdding("task")}>
            <PlusIcon aria-hidden />
          </IconAction>
          {tools}
        </Header>
        <div className="@container/memory min-h-0 flex-1 overflow-y-auto px-2 pb-6">
          {adding === "task" ? newFileInput : null}
          <TaskGroups
            files={memory.files}
            closed={closedGroups}
            onToggle={(key) => setClosedGroups((current) => toggled(current, key))}
            onOpen={openFile}
          />
          <OtherNotes
            target={props}
            memory={memory}
            listed={!list.isPending && list.error === null}
            onChanged={refresh}
          />
        </div>
      </>
    );
  } else {
    const kind = category as VibeBossMemoryKind;
    const files = byKind(kind);
    body = (
      <>
        <Header title={kindLabel(kind)}>
          {kind === "spec" ? (
            <IconAction label={gt`New spec`} onClick={() => setAdding("spec")}>
              <PlusIcon aria-hidden />
            </IconAction>
          ) : null}
          {tools}
        </Header>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
          {adding === kind ? newFileInput : null}
          {files.length === 0 && adding === null ? (
            <p className="px-2 text-muted-foreground text-sm">
              <T>Nothing here yet</T>
            </p>
          ) : kind === "spec" ? (
            <SpecRows
              folder={specTree(files)}
              depth={0}
              prefix=""
              closed={closedFolders}
              onToggle={(key) => setClosedFolders((current) => toggled(current, key))}
              onOpen={openFile}
            />
          ) : (
            files.map((file) => (
              <FileRow key={file.path} file={file} depth={0} onOpen={() => openFile(file)} />
            ))
          )}
        </div>
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 @max-md/merged-memory:flex-col">
      <nav className="flex w-36 shrink-0 flex-col gap-0.5 overflow-y-auto border-e p-2 @max-md/merged-memory:w-full @max-md/merged-memory:flex-row @max-md/merged-memory:flex-wrap @max-md/merged-memory:border-e-0 @max-md/merged-memory:border-b">
        {(["current", "decisions", "spec", "archive"] as const).map((kind) =>
          navItem(
            kind,
            kindLabel(kind),
            KIND_ICON[kind],
            kind === "decisions" ? undefined : byKind(kind === "current" ? "task" : kind).length,
          ),
        )}
        <span className="flex-1 @max-md/merged-memory:hidden" />
        {navItem("log", gt`Update history`, HistoryIcon)}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {listError}
        {body}
      </div>
    </div>
  );
}
