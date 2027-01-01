import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { draftRecentThreads } from "./draftRecentThreads.logic";

const local = scopeProjectRef(EnvironmentId.make("local"), ProjectId.make("work"));
const remote = scopeProjectRef(EnvironmentId.make("remote"), ProjectId.make("shared"));
const at = (minute: number) => new Date(Date.UTC(2026, 11, 30, 12, minute)).toISOString();

describe("draftRecentThreads", () => {
  it("combines only the group's projects, including settled threads and recent opens", () => {
    const threads = Array.from({ length: 12 }, (_, minute) =>
      makeThreadFixture({
        ...local,
        id: ThreadId.make(String(minute)),
        latestUserAuthoredMessageAt: at(minute),
      }),
    );
    const reopened = makeThreadFixture({
      ...remote,
      settledOverride: "settled",
      opens: { openedAt: Date.parse(at(12)), score: 1, picks: [] },
    });
    const unrelated = makeThreadFixture({
      ...local,
      environmentId: remote.environmentId,
      latestUserAuthoredMessageAt: at(13),
    });
    const input = [unrelated, ...threads, reopened];
    expect(draftRecentThreads(input, [local, remote])).toEqual([
      reopened,
      ...threads.slice(3).reverse(),
    ]);
    expect(draftRecentThreads(input, [remote])).toEqual([reopened]);
    expect(draftRecentThreads(input, [])).toEqual([]);
  });

  it("leaves out archived, moved and child threads even when the other machine is absent", () => {
    const parent = makeThreadFixture(local);
    const child = { rootThreadId: parent.id, parentThreadId: parent.id };
    const destination = { environmentId: remote.environmentId, threadId: ThreadId.make("away") };
    const threads = [
      parent,
      makeThreadFixture({ ...local, id: ThreadId.make("old"), archivedAt: at(1) }),
      makeThreadFixture({
        ...local,
        id: ThreadId.make("child"),
        lineage: { ...child, relationshipToParent: "subagent" },
      }),
      makeThreadFixture({
        ...local,
        id: ThreadId.make("task"),
        delegatedFrom: { ...destination, title: "Remote parent" },
      }),
      makeThreadFixture({
        ...local,
        id: ThreadId.make("copy"),
        handoff: { ...destination, state: "departed", handoffId: "move", label: "Remote" },
      }),
    ];
    expect(draftRecentThreads(threads, [local])).toEqual([parent]);
  });
});
