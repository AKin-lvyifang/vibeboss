import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";

type Resume = (
  threadId: ThreadId,
  server: string,
  attempt: string,
) => Effect.Effect<"busy" | "resumed" | "unavailable">;
export const ResumeThread = Context.Reference<Resume>("vibeboss/plugins/ResumeThread", {
  defaultValue: () => () => Effect.succeed("unavailable"),
});

// An idle session reopens with the new credentials on the next message. Never stop active work.
export const makeResume = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const sessions = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderSessionManager.ProviderSessionManagerV2),
  );
  const resume: Resume = Effect.fn("ServiceLogin.resume")(
    function* (threadId: ThreadId, server: string, attempt: string) {
      if (!sessions) return "unavailable" as const;
      const records = yield* threads.getThreadRecords(
        threadId,
        ["providerThreads", "runs", "runtimeRequests"],
        {
          runStatuses: ["running", "waiting", "starting", "preparing"],
          runtimeRequestStatuses: ["pending"],
        },
      );
      if (records.thread.deletedAt || records.thread.archivedAt) return "unavailable" as const;
      if (records.runs.length || records.runtimeRequests.length) return "busy" as const;
      for (const thread of records.providerThreads) {
        const providerSessionId = thread.providerSessionId;
        if (!providerSessionId || !(yield* sessions.isLive(providerSessionId))) continue;
        if (thread.pendingBackgroundTasks?.length) return "busy" as const;
        const released = yield* sessions.releaseUnlessBusy({
          providerSessionId,
          ownProviderThreadIds: [],
          throughRunOrdinal: 0,
          keepIf: sessions
            .otherWorkingThreads({ threadId, providerSessionId })
            .pipe(Effect.map((others) => others.length > 0)),
          reason: "manual_shutdown",
          detail: "Reopen with updated service credentials.",
        });
        if (!released) return "busy" as const;
      }
      yield* threads.sendToThread({
        threadId,
        projectId: records.thread.projectId,
        commandId: CommandId.make("service-login:" + attempt),
        messageId: MessageId.make("service-login:" + attempt),
        text:
          server +
          " 已重新登录，请继续刚才因登录失效而暂停的任务。先核对操作结果，不要重复执行已经完成的操作。",
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      });
      return "resumed" as const;
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => "unavailable" as const)),
  );
  return resume;
});
