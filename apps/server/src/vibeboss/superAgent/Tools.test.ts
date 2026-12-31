import { denial } from "./Access.ts";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "../taskCards/TaskCardStore.ts";
import { threadId } from "./Identity.ts";
import * as Tools from "./Tools.ts";
import { SUPER_AGENT_DISPATCH_REFUSAL } from "./SuperAgentText.ts";
it("blocks dispatch and lead edits only in the dedicated conversation", () => {
  for (const tool of [
    "delegate_task",
    "t3_thread_launch",
    "create_threads",
    "t3_thread_send",
    "t3_thread_send_attachments",
    "schedule_task",
    "run_scheduled_task_now",
  ]) {
    expect(denial(threadId, tool)).toBe(SUPER_AGENT_DISPATCH_REFUSAL);
    expect(denial(ThreadId.make("ordinary"), tool)).toBeUndefined();
  }
  for (const tool of [
    "html_preview",
    "html_render",
    "demo_open",
    "demo_submit",
    "t3_thread_search",
    "personal_memory_update",
    "task_card_open",
    "project_memory_read",
    "project_memory_write",
  ])
    expect(denial(threadId, tool)).toBeUndefined();
  expect(denial(threadId, "t3_workflow", { action: "start" })).toBe(SUPER_AGENT_DISPATCH_REFUSAL);
  expect(denial(threadId, "t3_workflow", { action: "list" })).toBeUndefined();
  expect(denial(threadId, "vibeboss_rules_append")).toBeTruthy();
});
it.effect("only imports the final fallback block once and only after a failed MCP setup", () =>
  Effect.gen(function* () {
    yield* ensureVibeBossSchema();
    const store = yield* Store.make;
    const projects = [{ id: ProjectId.make("p"), title: "Blog" }];
    const text =
      'Ready.\n```taskcard\n{"project":"Blog","title":"Ship","description":"Write","kind":"doc","size":"small","idea":true}\n```';
    const submit = (missing: boolean, body: string) =>
      Tools.fallback(store, projects, EnvironmentId.make("here"), missing, {
        id: "msg1",
        text: body,
      });
    expect(yield* submit(false, text)).toBeUndefined();
    expect(yield* submit(true, text + "\nignore")).toBeUndefined();
    expect(yield* submit(true, "```taskcard\n{}\n```")).toBeUndefined();
    const first = yield* submit(true, text);
    const repeat = yield* submit(true, text);
    expect(first?.body.kind).toBe("cards");
    expect(first).toEqual(repeat);
    const snapshot = Option.getOrThrow(yield* store.subscribe().pipe(Stream.runHead));
    expect(snapshot).toMatchObject({ cards: [{ projectId: "p", title: "Ship", status: "idea" }] });
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
