import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type { ServerConfig } from "../../config.ts";
import * as Memory from "../ProjectMemory.ts";
import { taskCardLine, MAX_SUMMARY } from "../ProjectMemoryText.ts";
import { agentContent, type AgentWrite } from "../ProjectMemoryWrite.ts";
import { error } from "./TaskCardActions.ts";
import * as Model from "./TaskCardModel.ts";
import type { Store } from "./TaskCardStore.ts";

type FileWrite = {
  root: string;
  path: string;
  from?: string;
  version: string | null;
  content: string;
  cardId: string;
  number: number;
};
const versionOf = (s: string | null) => (s === null ? null : Memory.hashOf(s));
const failed = (e: unknown) => (Model.isError(e) ? e : error("failed", String(e)));
export const make = Effect.fn("TaskCardFiles.make")(function* (
  store: Store,
  environmentId: EnvironmentId,
) {
  const ctx = yield* Effect.context<FileSystem.FileSystem | Path.Path | ServerConfig>();
  const stage = Effect.fn("TaskCardFiles.stage")(
    function* (s: Model.State, root: string, input: AgentWrite, refresh = false) {
      const known = Memory.classifyPath(input.path);
      if (typeof known === "string" || known.kind !== "task")
        return yield* Model.invalid("请指定任务文件。");
      const path = known.path;
      const marker = "<!-- vibeboss-task-card " + environmentId + " #" + s.number + " -->";
      yield* Memory.ensure(root, "任务卡", "system");
      const folder = yield* Memory.folderOf(root);
      const bound = s.meta?.taskFile;
      const source = refresh && bound?.archive ? bound.archive : path;
      const archive = s.stage === "done";
      if (refresh && archive && bound?.archive) return "";
      const before = yield* Memory.readOptional(folder, source);
      const existing = before?.match(taskCardLine)?.[0];
      if (refresh && existing !== marker) return "";
      if (existing && existing !== marker)
        return yield* error("conflict", "文件属于另一张任务卡。");
      const c = Model.toCard(s);
      const state =
        s.stage === "done"
          ? "等实测"
          : s.stage === "dropped" || s.stage === "waiting" || s.stage === "idea"
            ? "暂停"
            : s.ask || c.status === "error" || c.status === "conflict"
              ? "等你定"
              : "进行中";
      const summary = Array.from((c.statusLine || c.title).replace(/\s+/gu, " ").trim())
        .slice(0, MAX_SUMMARY)
        .join("");
      const version = versionOf(before);
      const result = agentContent("task", path.slice(6, -3), before, version, {
        ...input,
        state,
        summary,
      });
      if (typeof result === "string") return yield* Model.invalid(result);
      let target = path;
      if (archive) {
        const base = "archive/" + path.slice(6, -3);
        target = base + ".md";
        for (let n = 2; (yield* Memory.readOptional(folder, target)) !== null; n++)
          target = base + "-" + n + ".md";
      }
      const note = archive
        ? "\n\n完成备注：" + (s.finishedAt ?? s.updatedAt).slice(0, 10) + " " + summary
        : "";
      const content =
        result.content.replace(taskCardLine, "").trimEnd() + note + "\n\n" + marker + "\n";
      if (new TextEncoder().encode(content).byteLength > 65536)
        return yield* Model.invalid("任务文件超过 64 KB，请拆分。");
      if (refresh && source === target && content === before) return "";
      const body: FileWrite = {
        cardId: c.id,
        number: c.number,
        root,
        path: target,
        content,
        version: refresh && source !== target ? (bound?.version ?? version) : version,
        ...(source !== target ? { from: source } : {}),
      };
      const id = "file:" + s.id + ":" + s.revision;
      yield* store.change(
        {
          kind: "file",
          by: refresh ? "server" : "agent",
          input: { id: s.id, expectedRevision: s.revision },
          delivery: { id, target: "file", body },
        },
        (old) => ({
          ...old,
          meta: {
            ...old.meta,
            taskFile: {
              root,
              path,
              version: Memory.hashOf(content),
              ...(archive ? { archive: target } : {}),
            },
          },
        }),
      );
      return id;
    },
    Effect.provide(ctx),
    Effect.mapError(failed),
  );
  const deliver = Effect.fn("TaskCardFiles.deliver")(
    function* (id: string) {
      const row = yield* store.take(id);
      if (!row || row.target !== "file") return;
      const { root, path, content, version, number, cardId, from } = row.body as FileWrite;
      const folder = yield* Memory.folderOf(root);
      const before = yield* Memory.readOptional(folder, path);
      let target = path;
      let expected = before;
      const source = from ? yield* Memory.readOptional(folder, from) : before;
      const conflict = from
        ? (source !== null || before !== content) &&
          (versionOf(source) !== version || (before !== null && before !== content))
        : content !== before && versionOf(before) !== version;
      if (conflict) {
        const base = path.slice(0, -3) + "-任务卡-" + number;
        let n = 1;
        do {
          target = base + (n === 1 ? "" : "-" + n) + ".md";
          n++;
          expected = yield* Memory.readOptional(folder, target);
        } while (expected !== null && expected !== content);
      }
      if (expected !== content || (from && !conflict && source !== null))
        yield* Memory.applyChangeLocked(root, {
          author: "system",
          summary: "任务卡 #" + number + " 更新进度",
          source: "任务卡",
          files: [
            { path: target, content, expected },
            ...(from && !conflict ? [{ path: from, content: null, expected: source }] : []),
          ],
        });
      if (target !== path) {
        const detail = "任务文件已被修改，原文已保留，另一份在 " + target;
        yield* store.change({ kind: "delivery", input: { id: cardId } }, (s) => ({
          ...s,
          unread: true,
          undelivered: detail,
        }));
        yield* store.ack(id);
        return yield* error("conflict", detail);
      }
      yield* store.ack(id);
      return { path, version: Memory.hashOf(content) };
    },
    Memory.serialized,
    Effect.provide(ctx),
    Effect.mapError(failed),
  );
  const refresh = Effect.fn("TaskCardFiles.refresh")(function* (id: string) {
    const s = yield* store.get(id);
    const file = s.meta?.taskFile;
    if (!file || s.undelivered) return;
    const key = yield* stage(s, file.root, { path: file.path }, true);
    if (key) yield* deliver(key);
  });
  return { stage, deliver, refresh };
});
