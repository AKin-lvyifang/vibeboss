import type { VibeBossMemoryFile } from "@t3tools/contracts/vibebossMemory";
import { describe, expect, it } from "vite-plus/test";

import {
  currentBody,
  findMemoryFile,
  groupTasks,
  parseMemoryView,
  staleTaskDays,
  taskBody,
  wroteProjectMemory,
} from "./projectMemory.logic";

const task = (
  title: string,
  progress?: VibeBossMemoryFile["progress"],
  modifiedAt = "2026-12-20T04:00:00.000Z",
): VibeBossMemoryFile => ({
  path: `tasks/${title}.md`,
  kind: "task",
  title,
  modifiedAt,
  size: 1,
  ...(progress === undefined ? {} : { progress }),
});

describe("project memory page", () => {
  it("opens saved task views and links under the current page", () => {
    expect(parseMemoryView("task")).toEqual({ category: "current", path: null });
    expect(parseMemoryView("file:tasks/a.md")).toEqual({ category: "current", path: "tasks/a.md" });
    expect(parseMemoryView("file:archive/a.md").category).toBe("archive");
    expect(parseMemoryView("file:current.md")).toEqual({ category: "current", path: null });
  });

  it("groups tasks in order, keeping ones without a state or from an older server", () => {
    const groups = groupTasks([
      task("old-server"),
      task("paused", { state: "暂停", summary: "x" }),
      task("excerpt", { state: null, summary: "" }, "2026-12-21T04:00:00.000Z"),
      task("waiting", { state: "等你定", summary: "x" }),
    ]);
    expect(groups.map((group) => [group.key, group.tasks.map((file) => file.title)])).toEqual([
      ["等你定", ["waiting"]],
      ["暂停", ["paused"]],
      ["none", ["excerpt", "old-server"]],
    ]);
  });

  it("marks a task stale after seven days unless it is paused", () => {
    const at = (day: number) => new Date(2026, 11, day, 12);
    const file = task("a", { state: "进行中", summary: "x" }, at(10).toISOString());
    expect(staleTaskDays(file, at(17))).toBeNull();
    expect(staleTaskDays(file, at(18))).toBe(8);
    expect(
      staleTaskDays({ ...file, progress: { state: "暂停", summary: "x" } }, at(30)),
    ).toBeNull();
  });

  it("hides only what the page already shows from the text", () => {
    const text = "# a\n\n进度：进行中｜x\n\n正文\n\n进度：进行中｜例子\n";
    expect(taskBody(task("a", { state: "进行中", summary: "x" }), text)).toBe(
      "\n\n\n\n正文\n\n进度：进行中｜例子\n",
    );
    const long = `进度：暂停｜${"长".repeat(81)}`;
    expect(
      taskBody(task("a", { state: "暂停", summary: `${"长".repeat(79)}…` }), `# a\n${long}`),
    ).toBe(`\n${long}`);
    const ellipsis = `进度：暂停｜${"长".repeat(80)}…`;
    expect(
      taskBody(task("a", { state: "暂停", summary: `${"长".repeat(79)}…` }), `# a\n${ellipsis}`),
    ).toBe(`\n${ellipsis}`);
    expect(taskBody(task("a", { state: "等实测", summary: "" }), "# a\n进度: 等实测\n正文")).toBe(
      "\n\n正文",
    );
    expect(taskBody(task("a", { state: null, summary: "" }), "# a（12-20 开始）\n\n正文")).toBe(
      "\n\n正文",
    );
    expect(taskBody(task("a"), "# 另一个标题\n\n正文")).toBe("# 另一个标题\n\n正文");
    expect(taskBody({ ...task("a"), kind: "spec" }, "# a\n\n正文")).toBe("# a\n\n正文");
    expect(currentBody("# 现状\n\n- 一\n# 二\n")).toBe("- 一\n# 二");
    expect(currentBody("## 下一步\n- 一")).toBe("## 下一步\n- 一");
  });

  it("opens the existing file when the disk ignores case", () => {
    const files = [task("Demo")];
    expect(findMemoryFile(files, "tasks/demo.md")?.title).toBe("Demo");
    expect(findMemoryFile(files, "tasks/other.md")).toBeUndefined();
  });

  it("links only to writes that went through", () => {
    const call = {
      toolName: "mcp__t3-code__project_memory_write",
      status: "completed",
      output: {},
    };
    const refused = { _tag: "OrchestratorMcpFailure", code: "invalid_request", message: "x" };
    expect(wroteProjectMemory(call)).toBe(true);
    expect(wroteProjectMemory({ ...call, toolName: "t3-code.project_memory_archive" })).toBe(true);
    expect(wroteProjectMemory({ ...call, toolName: "mcp__t3-code__project_memory_read" })).toBe(
      false,
    );
    expect(wroteProjectMemory({ ...call, status: "failed" })).toBe(false);
    expect(wroteProjectMemory({ ...call, status: "inProgress" })).toBe(false);
    expect(wroteProjectMemory({ ...call, output: refused })).toBe(false);
    expect(
      wroteProjectMemory({
        ...call,
        output: [{ type: "text", text: JSON.stringify(refused) }],
      }),
    ).toBe(false);
  });
});
