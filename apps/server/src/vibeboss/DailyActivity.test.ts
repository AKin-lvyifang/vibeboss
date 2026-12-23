import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http";
import * as TestClock from "effect/testing/TestClock";
import { makeDailyActivity } from "./DailyActivity.ts";
import { makeMobileIngress } from "./MobileIngress.ts";

it.effect("counts client sends and initial messages, excluding automatic work and retries", () =>
  Effect.gen(function* () {
    const activity = makeDailyActivity();
    const message = {
      type: "message.dispatch",
      commandId: CommandId.make("command"),
      messageId: MessageId.make("message"),
      threadId: ThreadId.make("thread"),
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
      attachments: [],
      text: "",
    } satisfies OrchestrationV2Command;
    yield* activity.launch(false, false, "web");
    yield* activity.launch(true, true, "web");
    yield* activity.launch(true, false, "mcp");
    yield* activity.dispatch(message, true);
    for (const marker of [
      { scheduledTaskId: ScheduledTaskId.make("task") },
      { createdBy: "agent" },
      { senderThreadId: ThreadId.make("sender") },
      { delegatedCompletion: { parentRunId: RunId.make("parent"), generation: 1, taskIds: [] } },
      { notification: { source: { kind: "subagent" }, outcome: "completed", summary: "done" } },
      { idleCompaction: "onReturn" },
    ] as const) {
      yield* activity.dispatch({ ...message, ...marker }, false);
    }
    assert.isFalse((yield* activity.take).used);
    yield* activity.dispatch(
      {
        ...message,
        get text(): string {
          throw new Error("activity must not inspect the message");
        },
      },
      false,
    );
    assert.isTrue((yield* activity.take).used);
    assert.isFalse((yield* activity.take).used);
    yield* activity.dispatch(message, false);
    assert.isTrue((yield* activity.take).used);
    yield* TestClock.adjust("1 day");
    assert.isFalse((yield* activity.take).used);
    yield* activity.launch(true, false, "mobile");
    assert.isTrue((yield* activity.take).used);
  }),
);

it.effect("carries only live managed phone connections across Beijing midnight", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-23T15:59:59Z"));
    const activity = makeDailyActivity();
    const route = makeMobileIngress();
    const domain = "vb-" + "a".repeat(32) + ".vibeboss.io";
    const connect = (host: string, agent = "iPhone Mobile") =>
      activity.connect(
        HttpServerRequest.fromWeb(
          new Request("https://" + host + "/ws", {
            headers: { host, "user-agent": agent, "x-forwarded-proto": "https" },
          }),
        ),
        route,
      );
    route.update(1, "phone.example.org", false);
    yield* connect("phone.example.org");
    route.update(2, domain, true);
    yield* connect("192.168.1.2");
    yield* connect("100.100.1.2");
    yield* connect(domain, "Mozilla/5.0 (Macintosh)");
    assert.isFalse((yield* activity.take).phone);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* connect(domain);
        yield* activity.launch(true, false, "web");
        assert.deepEqual(yield* activity.take, { day: "2026-12-23", used: true, phone: true });
        assert.deepEqual(yield* activity.take, {
          day: "2026-12-23",
          used: false,
          phone: false,
        });
        yield* connect(domain);
        assert.isTrue((yield* activity.take).phone);
        yield* TestClock.adjust("1 second");
        assert.deepEqual(yield* activity.take, { day: "2026-12-24", used: false, phone: true });
      }),
    );
    yield* TestClock.adjust("1 day");
    assert.deepEqual(yield* activity.take, { day: "2026-12-25", used: false, phone: false });
  }).pipe(Effect.scoped),
);
