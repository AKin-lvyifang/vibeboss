import { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  delegatedChildren,
  delegationState,
  deliverableKind,
  hiddenFileCount,
  isDeliverable,
  memberForDelegation,
  roundNote,
  withLoadedRounds,
} from "./vibebossDeliverables";

describe("deliverables", () => {
  it("keeps files a person opens and drops code, rules and code-folder assets", () => {
    expect(deliverableKind("docs/方案.html")).toBe("page");
    expect(deliverableKind("release/VibeBoss.dmg")).toBe("package");
    expect(deliverableKind("src/pages/Pricing.tsx")).toBeNull();
    expect(isDeliverable("docs/claude建议/定价页.html", "created")).toBe(true);
    expect(isDeliverable("apps/web/public/icon.png", "created")).toBe(false);
    expect(isDeliverable("apps/web/public/icon.png", "mentioned")).toBe(true);
    expect(isDeliverable("AGENTS.md", "mentioned")).toBe(false);
    expect(isDeliverable(".codex-memory/current.md", "created")).toBe(false);
    expect(isDeliverable("scripts/build.sh", "mentioned")).toBe(false);
  });
});

describe("memberForDelegation", () => {
  const members = [
    { id: "r", name: "reviewer", providerInstanceId: "antigravity", model: "gemini-4-neon" },
    { id: "f", name: "frontend", providerInstanceId: "codex", model: "gpt-6.2-sol" },
    { id: "b", name: "backend", providerInstanceId: "codex", model: "gpt-6.2-astra" },
  ];

  it("reads the member from the @name prefix and strips it from the title", () => {
    expect(
      memberForDelegation(
        { title: "@backend：年付价格接口", providerInstanceId: "codex", model: null },
        members,
      ),
    ).toEqual({ member: members[2], title: "年付价格接口" });
  });

  it("falls back to agent and model, then to the only member on that agent", () => {
    expect(
      memberForDelegation(
        { title: "定价页前端", providerInstanceId: "codex", model: "gpt-6.2-sol" },
        members,
      ).member,
    ).toBe(members[1]);
    expect(
      memberForDelegation(
        { title: "review", providerInstanceId: "antigravity", model: null },
        members,
      ).member,
    ).toBe(members[0]);
    expect(
      memberForDelegation({ title: "x", providerInstanceId: "codex", model: null }, members).member,
    ).toBeNull();
  });
});

describe("delegated rounds", () => {
  const child = ThreadId.make("child");
  const round = (
    minute: number,
    status: OrchestrationV2Subagent["status"],
    task: { readonly prompt?: string; readonly brief?: string; readonly promptOmitted?: true } = {},
  ) => ({
    id: NodeId.make(`round-${minute}`),
    childThreadId: child,
    status,
    startedAt: DateTime.makeUnsafe(minute * 60_000),
    // An old round can be touched last, so its update time must not order it.
    updatedAt: DateTime.makeUnsafe((100 - minute) * 60_000),
    prompt: "",
    ...task,
  });

  it.each([
    ["all finished", ["completed", "completed", "completed"], 3, "done"],
    [
      "one runs while the next waits in the queue",
      ["completed", "running", "pending"],
      2,
      "running",
    ],
    [
      "a queued round is followed by a cancelled one",
      ["completed", "pending", "cancelled"],
      2,
      "running",
    ],
    [
      "a paused round is followed by a cancelled one",
      ["completed", "idle", "cancelled"],
      2,
      "paused",
    ],
    ["interrupted, then done again", ["interrupted", "completed"], 2, "done"],
    ["the last round was interrupted", ["completed", "interrupted"], 2, "stopped"],
  ] as const)("shows one row when %s", (_name, statuses, current, state) => {
    const rounds = statuses.map((status, index) => round(index + 1, status));
    const rows = delegatedChildren(rounds.toReversed());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.rounds.map((entry) => entry.id)).toEqual(rounds.map((entry) => entry.id));
    expect(rows[0]?.current.id).toBe(`round-${current}`);
    expect(rows[0]?.latest.id).toBe(`round-${rounds.length}`);
    expect(delegationState(rows[0]!.current.status)).toBe(state);
  });

  it("adds unloaded rounds and dropped task text without undoing the live state", () => {
    const merged = withLoadedRounds(
      [round(2, "completed", { promptOmitted: true })],
      [round(1, "completed", { prompt: "先评审" }), round(2, "running", { prompt: "写代码" })],
    );
    expect(merged.map((entry) => [entry.id, entry.status, roundNote(entry)])).toEqual([
      ["round-1", "completed", "先评审"],
      ["round-2", "completed", "写代码"],
    ]);
  });

  it("describes a round by its note, else the first thing its task says", () => {
    const role = "Act as the implementation sub-agent for this task.\n\n";
    expect(roundNote({ prompt: `${role}写代码。`, brief: "处理审查意见" })).toBe("处理审查意见");
    expect(roundNote({ prompt: `${role}写代码。然后测试。`, brief: "  " })).toBe("写代码");
    expect(roundNote({ prompt: `${role}你是 @QA。请复查返工。` })).toBe("请复查返工");
    expect(roundNote({ prompt: "你是 @前端。请改面板。" })).toBe("请改面板");
    expect(roundNote({ prompt: "## 背景\n\n1. 推送 0.1.93 并**建 PR**\n2. 等检查" })).toBe(
      "推送 0.1.93 并建 PR",
    );
    expect(roundNote({ prompt: role })).toBeNull();
    expect(roundNote({ prompt: "" })).toBeNull();
  });

  it("never hides a single file", () => {
    expect([3, 4, 5, 9].map(hiddenFileCount)).toEqual([0, 0, 2, 6]);
  });
});
