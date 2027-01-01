import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type { ServerConfig } from "../../config.ts";
import * as Memory from "../ProjectMemory.ts";
import { taskCardLine, taskProgress, taskProgressLine, MAX_SUMMARY } from "../ProjectMemoryText.ts";
import { agentContent, type AgentWrite } from "../ProjectMemoryWrite.ts";
import { error, type Result } from "./TaskCardActions.ts";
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
const isMemoryError = Schema.is(VibeBossError);
const failed = (e: unknown) =>
  Model.isError(e) ? e : error("failed", isMemoryError(e) ? e.detail : String(e));
export const make = Effect.fn("TaskCardFiles.make")(function* (
  store: Store,
  environmentId: EnvironmentId,
) {
  const ctx = yield* Effect.context<FileSystem.FileSystem | Path.Path | ServerConfig>();
  const markerOf = (number: number) =>
    "<!-- vibeboss-task-card " + environmentId + " #" + number + " -->";
  const stage = Effect.fn("TaskCardFiles.stage")(
    function* (
      s: Model.State,
      root: string,
      input: AgentWrite,
      refresh = false,
      previousMarker?: string,
    ) {
      const known = Memory.classifyPath(input.path);
      if (typeof known === "string" || known.kind !== "task")
        return yield* Model.invalid("请指定任务文件。");
      const path = known.path;
      const marker = markerOf(s.number);
      yield* Memory.ensure(root, "任务卡", "system");
      const folder = yield* Memory.folderOf(root);
      const bound = s.meta?.taskFile;
      const source = refresh && bound?.archive ? bound.archive : path;
      const archive = s.stage === "done";
      if (refresh && archive && bound?.archive) return "";
      const before = yield* Memory.readOptional(folder, source);
      const existing = before?.match(taskCardLine)?.[0];
      if (refresh && existing !== marker) return "";
      if (refresh && !archive && bound?.progressLine !== taskProgressLine(before ?? "")) return "";
      if (existing && existing !== marker && existing !== previousMarker)
        return yield* error("conflict", "文件属于另一张任务卡。");
      const progress = input.summary?.trim();
      const pause = input.state === "暂停" && s.stage === "active";
      const resume = input.state === "进行中" && Model.canContinue(s);
      const c = Model.toCard(s);
      const state =
        s.stage === "done"
          ? "等实测"
          : pause ||
              s.stage === "dropped" ||
              (s.stage === "waiting" && !resume) ||
              s.stage === "idea"
            ? "暂停"
            : s.ask || c.status === "error" || c.status === "conflict"
              ? "等你定"
              : "进行中";
      const summary =
        progress ||
        Array.from((c.statusLine || c.title).replace(/\s+/gu, " ").trim())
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
      const bodyText = result.content.replace(taskCardLine, "").trimEnd();
      const content = bodyText + (bodyText.endsWith(note) ? "" : note) + "\n\n" + marker + "\n";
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
          ...(progress ? { reason: progress } : {}),
          ...(pause
            ? {
                stage: "waiting",
                waiting: {
                  reason: "paused",
                  autoStart: false,
                  ...(progress ? { note: progress } : {}),
                },
              }
            : resume
              ? { stage: "active", waiting: null }
              : old.waiting && progress
                ? { waiting: { ...old.waiting, note: progress } }
                : {}),
          meta: {
            ...old.meta,
            taskFile: {
              root,
              path,
              version: Memory.hashOf(content),
              progressLine: taskProgressLine(content),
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
  const write = Effect.fn("TaskCardFiles.write")(
    function* (
      by: Memory.MemoryWriter & { root: string; threadId: ThreadId },
      input: AgentWrite,
      automatic: () => Result<Model.State | void>,
    ) {
      const { root, threadId } = by;
      const before = yield* Memory.readOptional(yield* Memory.folderOf(root), input.path);
      const marker = before?.match(taskCardLine)?.[0];
      const cards = (yield* store.list(threadId)).filter((c) => c.leadThreadId === threadId);
      const active = cards.filter((c) => c.stage === "active" || c.stage === "waiting");
      const selected = cards.find((c) => c.number === input.card || c.id === input.card);
      if (input.card !== undefined && !selected)
        return yield* Model.invalid("请指定本会话的任务卡。");
      const linked = active.find((c) =>
        marker ? marker === markerOf(c.number) : c.meta?.taskFile?.path === input.path,
      );
      const only =
        active.length === 1 &&
        !active[0]?.meta?.taskFile &&
        (!input.state || input.state === "进行中")
          ? active[0]
          : undefined;
      const candidate = selected ?? linked ?? only;
      const number = Number(marker?.match(/#(\d+) -->$/u)?.[1]);
      const sameOwner = candidate && marker === markerOf(candidate.number);
      const previous =
        !sameOwner && marker === markerOf(number) ? yield* store.byNumber(number) : undefined;
      const canBind =
        !marker || sameOwner || previous?.stage === "done" || previous?.stage === "dropped";
      if (canBind && candidate && active.includes(candidate)) {
        const result = yield* deliver(yield* stage(candidate, root, input, false, marker));
        if (!result) return yield* error("failed", "请重新读取任务文件。");
        yield* Memory.markWritten(root, threadId).pipe(Effect.catchCause(Effect.logWarning));
        return result;
      }
      const progress = marker && before ? taskProgress(before) : undefined;
      const written = yield* Memory.writeFile(
        root,
        progress
          ? {
              ...input,
              state: input.state ?? progress.state ?? "进行中",
              summary: input.summary ?? progress.summary,
            }
          : input,
        by,
      );
      if (!canBind || selected || active.length || input.state !== "进行中") return written;
      // Registration is best effort. The original, version-checked write is already durable.
      return yield* Effect.gen(function* () {
        const c = yield* automatic();
        if (!c) return written;
        const key = yield* stage(
          c,
          root,
          { path: written.path, ...(input.summary ? { summary: input.summary } : {}) },
          false,
          marker,
        );
        return (yield* deliver(key)) ?? written;
      }).pipe(Effect.catchCause((cause) => Effect.logWarning(cause).pipe(Effect.as(written))));
    },
    Effect.provide(ctx),
    Effect.mapError(failed),
  );
  return { stage, deliver, refresh, write };
});
