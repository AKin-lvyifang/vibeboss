import { describe, expect, it } from "vite-plus/test";

import type { SidebarThreadSummary } from "./types";
import { sortFolderThreadsByLiveActivity } from "./vibebossSidebarSort";

type Runtime = NonNullable<SidebarThreadSummary["runtime"]>;

function thread(
  id: string,
  options: {
    at?: string;
    authoredAt?: string | null;
    runtime?: Runtime["status"];
    blockedOnThreadWait?: boolean;
    approval?: boolean;
    input?: boolean;
  } = {},
): SidebarThreadSummary {
  return {
    id,
    environmentId: "env",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    latestUserMessageAt: options.at ?? null,
    ...(options.authoredAt === undefined
      ? {}
      : { latestUserAuthoredMessageAt: options.authoredAt }),
    latestRun: null,
    hasPendingApprovals: options.approval ?? false,
    hasPendingUserInput: options.input ?? false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    blockedOnThreadWait: options.blockedOnThreadWait ?? false,
    remoteWorking: false,
    runtime:
      options.runtime === undefined
        ? null
        : { status: options.runtime, activeRunId: null, lastError: null },
  } as unknown as SidebarThreadSummary;
}

const ids = (threads: readonly SidebarThreadSummary[]) => threads.map((t) => t.id);

describe("sortFolderThreadsByLiveActivity", () => {
  it("puts working, waiting and needs-you threads first, each part newest first", () => {
    const sorted = sortFolderThreadsByLiveActivity([
      thread("old-done", { at: "2026-12-01T01:00:00.000Z" }),
      thread("new-done", { at: "2026-12-01T09:00:00.000Z" }),
      thread("working", { at: "2026-12-01T02:00:00.000Z", runtime: "running" }),
      thread("idle", { at: "2026-12-01T05:00:00.000Z", runtime: "idle" }),
      thread("child-wait", {
        at: "2026-12-01T03:00:00.000Z",
        runtime: "running",
        blockedOnThreadWait: true,
      }),
      thread("approval", { at: "2026-12-01T04:00:00.000Z", approval: true }),
      thread("input", { at: "2026-12-01T00:30:00.000Z", input: true }),
      thread("preparing", { at: "2026-12-01T00:10:00.000Z", runtime: "preparing" }),
      thread("failed", { at: "2026-12-01T08:00:00.000Z", runtime: "failed" }),
    ]);
    expect(ids(sorted)).toEqual([
      "idle",
      "approval",
      "child-wait",
      "working",
      "input",
      "preparing",
      "new-done",
      "failed",
      "old-done",
    ]);
  });

  it("dates a thread by its latest run as well as its latest message", () => {
    const ranLater = {
      ...thread("ran-later", { at: "2026-12-01T01:00:00.000Z" }),
      latestRun: {
        requestedAt: "2026-12-01T06:00:00.000Z",
        startedAt: "2026-12-01T06:00:00.000Z",
        completedAt: "2026-12-01T07:00:00.000Z",
      },
    } as unknown as SidebarThreadSummary;
    const sentLater = thread("sent-later", { at: "2026-12-01T05:00:00.000Z" });
    expect(ids(sortFolderThreadsByLiveActivity([sentLater, ranLater]))).toEqual([
      "ran-later",
      "sent-later",
    ]);
  });

  it("returns a thread to its time slot once it stops running", () => {
    const earlier = thread("earlier", { at: "2026-12-01T01:00:00.000Z" });
    const later = thread("later", { at: "2026-12-01T02:00:00.000Z" });
    expect(
      ids(
        sortFolderThreadsByLiveActivity([
          later,
          { ...earlier, runtime: { status: "running" } } as SidebarThreadSummary,
        ]),
      ),
    ).toEqual(["earlier", "later"]);
    expect(ids(sortFolderThreadsByLiveActivity([later, earlier]))).toEqual(["later", "earlier"]);
  });

  it("ignores agent notices that only bump latestUserMessageAt", () => {
    const a = thread("a", {
      authoredAt: "2026-12-02T10:00:00.000Z",
      at: "2026-12-02T13:00:00.000Z",
    });
    const b = thread("b", {
      authoredAt: "2026-12-02T12:00:00.000Z",
      at: "2026-12-02T12:00:00.000Z",
    });
    expect(ids(sortFolderThreadsByLiveActivity([a, b]))).toEqual(["b", "a"]);
  });
});
