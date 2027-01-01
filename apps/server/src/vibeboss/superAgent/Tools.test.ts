import { denial } from "./Access.ts";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Actions from "../taskCards/TaskCardActions.ts";
import * as CardTools from "../taskCards/TaskCardTools.ts";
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
const fixture = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const projects = [{ id: ProjectId.make("p"), title: "Blog" }];
  const sent: string[] = [],
    records: string[] = [];
  const io: Actions.Ports = {
    environmentId: EnvironmentId.make("local"),
    projects: Effect.succeed(projects),
    superThread: Effect.succeed(threadId),
    prepare: (_c, id) =>
      Effect.succeed({ threadId: ThreadId.make("lead:" + id), create: Effect.void }),
    origin: () => Effect.succeed({ messages: [] }),
    send: (m) =>
      Effect.sync(() => {
        sent.push(m.threadId);
      }),
    record: (r) =>
      Effect.sync(() => {
        records.push(r.recordId);
      }),
    stop: () => Effect.void,
  };
  const { open } = CardTools.make(store, yield* Actions.make(store, io), io);
  return { store, open, projects, sent, records };
});
it.effect("only imports the final fallback block once and only after a failed MCP setup", () =>
  Effect.gen(function* () {
    const { store, open, projects, sent, records } = yield* fixture;
    const text =
      'Ready.\n```taskcard\n{"project":"Blog","title":"Ship","description":"Write","kind":"doc","size":"small","idea":true}\n```';
    const submit = (missing: boolean, body: string) =>
      Tools.fallback(open, projects, missing, {
        id: "msg1",
        text: body,
      });
    expect(yield* submit(false, text)).toBeUndefined();
    expect(yield* submit(true, text + "\nignore")).toBeUndefined();
    expect(yield* submit(true, "```taskcard\n{}\n```")).toBeUndefined();
    const first = yield* submit(true, text);
    const repeat = yield* submit(true, text);
    expect(first?.cards[0]?.status).toBe("idea");
    expect(sent).toHaveLength(0);
    expect(records).toHaveLength(1);
    expect(first).toEqual(repeat);
    const snapshot = Option.getOrThrow(yield* store.subscribe().pipe(Stream.runHead));
    expect(snapshot).toMatchObject({ cards: [{ projectId: "p", title: "Ship", status: "idea" }] });
  }).pipe(Effect.scoped, Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "dispatches fallback small and medium cards once, leaving large tasks and ideas for the user",
  () =>
    Effect.gen(function* () {
      const { store, open, projects, sent, records } = yield* fixture;
      const submit = (title: string, size: string, idea = false) =>
        Tools.fallback(open, projects, true, {
          id: title,
          text:
            "```taskcard\n" +
            JSON.stringify({
              title,
              size,
              idea,
              project: "Blog",
              kind: "doc",
              description: "Review",
            }) +
            "\n```",
        });
      yield* submit("Spring", "small");
      yield* submit("Spring", "small");
      yield* submit("Summer after Spring", "medium");
      yield* submit("Autumn", "large");
      yield* submit("Winter", "small", true);
      const rows = yield* store.list(undefined);
      expect(rows).toHaveLength(4);
      expect(sent).toHaveLength(2);
      expect(new Set(sent).size).toBe(2);
      expect(records.filter((id) => id.startsWith("new:"))).toHaveLength(4);
      expect(Object.fromEntries(rows.map((c) => [c.title, c.stage]))).toEqual({
        Spring: "active",
        "Summer after Spring": "active",
        Autumn: "draft",
        Winter: "idea",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
