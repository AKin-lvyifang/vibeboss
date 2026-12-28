import { t3ToolResultIndicatesFailure } from "@t3tools/client-runtime/t3ToolSummary";
import type { VibeBossMemoryFile, VibeBossTaskState } from "@t3tools/contracts/vibebossMemory";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

/** What the memory tab shows: a category, or one file as `file:<path>`. */
const MEMORY_VIEWS = ["current", "decisions", "spec", "archive", "log"] as const;
export type MemoryView = (typeof MEMORY_VIEWS)[number];

/** The category a `view` belongs to, and the file it opens if any. Tasks live under "current". */
export function parseMemoryView(view: string | undefined): {
  category: MemoryView;
  path: string | null;
} {
  if (view?.startsWith("file:")) {
    const path = view.slice(5);
    if (path.startsWith("spec/")) return { category: "spec", path };
    if (path.startsWith("archive/")) return { category: "archive", path };
    if (path.startsWith("tasks/")) return { category: "current", path };
    return { category: path === "decisions.md" ? "decisions" : "current", path: null };
  }
  return { category: MEMORY_VIEWS.find((entry) => entry === view) ?? "current", path: null };
}

/** The file at `path`. A disk that ignores case opens the one it has under another spelling. */
export function findMemoryFile(files: ReadonlyArray<VibeBossMemoryFile>, path: string) {
  const loose = (value: string) => value.normalize("NFC").toLowerCase();
  return (
    files.find((file) => file.path === path) ??
    files.find((file) => loose(file.path) === loose(path))
  );
}

export type TaskGroupKey = VibeBossTaskState | "none";
const GROUP_ORDER: ReadonlyArray<TaskGroupKey> = ["等你定", "进行中", "等实测", "暂停", "none"];
export const CLOSED_TASK_GROUPS: ReadonlySet<TaskGroupKey> = new Set(["等实测", "暂停"]);

/** Tasks by state, newest first in each. An older server sends no progress. */
export function groupTasks(files: ReadonlyArray<VibeBossMemoryFile>) {
  const tasks = files
    .filter((file) => file.kind === "task")
    .toSorted((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return GROUP_ORDER.map((key) => ({
    key,
    tasks: tasks.filter((file) => (file.progress?.state ?? "none") === key),
  })).filter((group) => group.tasks.length > 0);
}

const STALE_AFTER_DAYS = 7;

/** Calendar days since a task last changed, once that is over a week. Paused tasks never count. */
export function staleTaskDays(file: VibeBossMemoryFile, now: Date = new Date()): number | null {
  if (file.progress?.state === "暂停") return null;
  const day = (date: Date) =>
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  const days = day(now) - day(new Date(file.modifiedAt));
  return days > STALE_AFTER_DAYS ? days : null;
}

/** The task's text without what the page shows above it: its name and its progress line. */
export function taskBody(file: VibeBossMemoryFile, text: string): string {
  if (file.kind !== "task") return text;
  const plain = (value: string) => value.replace(/\s+/gu, "");
  // A heading that says more than the file name stays.
  const body = text.replace(/^\s*#[ \t]+([^\r\n]*)/u, (line, heading: string) =>
    plain(heading).startsWith(plain(file.title)) ? "" : line,
  );
  const { state, summary = "" } = file.progress ?? {};
  // A progress line too long for the card above stays here in full.
  return state
    ? body.replace(/^(?:>\s*)?进度[：:](.*)$/mu, (line, rest: string) =>
        rest
          .replace(state, "")
          .replace(/^\s*[｜|]/u, "")
          .trim() === summary
          ? ""
          : line,
      )
    : body;
}

/** `current.md` under the page's own heading: its first title would say the same again. */
export function currentBody(text: string): string {
  return text.replace(/^\s*#[ \t]+[^\r\n]*/u, "").trim();
}

export const newTaskContent = (name: string) =>
  `# ${name}\n\n进度：进行中｜写一句做到哪、下一步是什么\n\n## 目标\n\n## 范围\n\n## 待确认\n`;

/** Whether a tool call changed project memory. A refused write changed nothing. */
export function wroteProjectMemory(call: {
  readonly toolName: string | null | undefined;
  readonly status: string | undefined;
  readonly output: unknown;
}): boolean {
  const tool = resolveT3McpToolId(call.toolName);
  return (
    (tool === "project_memory_write" || tool === "project_memory_archive") &&
    call.status === "completed" &&
    !t3ToolResultIndicatesFailure(call.output)
  );
}
