import type { TaskCardStats } from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { mergeTaskCardStats } from "./vibebossTaskCardStats.ts";

const OFFSET = 480;
/** Minutes since 1970 of a time in China. */
const minute = (time: string) => Date.parse(`${time}+08:00`) / 60_000;
const stats = (over: Partial<TaskCardStats> = {}): TaskCardStats => ({
  days: 7,
  computedAt: DateTime.formatIso(DateTime.makeUnsafe("2027-01-01T04:00:00.000Z")),
  finished: [],
  finishedBefore: 0,
  touches: 0,
  mergedPullRequests: [],
  agentSpans: [],
  messages: [],
  roles: [],
  models: [],
  trail: [],
  ...over,
});
const merge = (...parts: ReadonlyArray<TaskCardStats>) => mergeTaskCardStats(parts, OFFSET)!;
const day = (date: string, messages: number) => ({
  date,
  messages,
  assigned: 1,
  agentMinutes: 10,
});

describe("mergeTaskCardStats", () => {
  it("has nothing to say without a computer", () => {
    expect(mergeTaskCardStats([], OFFSET)).toBeNull();
  });

  it("shows every day when nothing is finished", () => {
    const merged = merge(stats());
    expect(merged.finished.map(({ date }) => date)).toEqual([
      "2026-12-26",
      "2026-12-27",
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
    ]);
    expect(merged.finishedTotal).toBe(0);
    expect(merged.touchesPerTask).toBeNull();
    expect(merged.trail).toEqual([]);
    expect(merged.streak).toBe(0);
  });

  it("adds finished tasks by day and counts a pull request two computers saw once", () => {
    const counts = { bug: 1, improve: 0, feature: 2, doc: 0, research: 0 };
    const merged = merge(
      stats({
        finished: [{ date: "2027-01-01", counts }],
        finishedBefore: 2,
        touches: 4,
        mergedPullRequests: ["github.com/a/b#1", "github.com/a/b#2"],
      }),
      stats({
        finished: [{ date: "2027-01-01", counts }],
        finishedBefore: 1,
        touches: 5,
        mergedPullRequests: ["github.com/a/b#2"],
      }),
    );
    expect(merged.finished.at(-1)?.total).toBe(6);
    expect(merged.finishedCounts).toEqual({ bug: 2, improve: 0, feature: 4, doc: 0, research: 0 });
    expect(merged.finishedBefore).toBe(3);
    expect(merged.touchesPerTask).toBe(1.5);
    expect(merged.mergedPullRequests).toBe(2);
  });

  it("finds the busiest moment across computers, not the sum of theirs", () => {
    const span = (from: string, to: string) =>
      [minute(`2027-01-01T${from}`), minute(`2027-01-01T${to}`)] as [number, number];
    const merged = merge(
      stats({ agentSpans: [span("09:00", "10:00"), span("09:30", "10:30")] }),
      stats({ agentSpans: [span("10:00", "11:00"), span("14:00", "15:00")] }),
    );
    expect(merged.peak).toBe(2);
    expect(merged.agentMinutes).toBe(240);
  });

  it("counts agent work half an hour away from anything said on any computer", () => {
    const merged = merge(
      stats({ agentSpans: [[minute("2027-01-01T09:00"), minute("2027-01-01T12:00")]] }),
      stats({ messages: [minute("2027-01-01T09:10"), minute("2027-01-01T09:50")] }),
    );
    // Present from 8:40 to 10:20.
    expect(merged.minutesAlone).toBe(100);
  });

  it("spreads work over the hours of the reader's own day, past midnight too", () => {
    const merged = merge(
      stats({
        agentSpans: [[minute("2026-12-31T23:30"), minute("2027-01-01T01:15")]],
        messages: [minute("2026-12-31T23:59"), minute("2027-01-01T00:00")],
      }),
    );
    expect(merged.agentMinutesPerHour[23]).toBe(30);
    expect(merged.agentMinutesPerHour[0]).toBe(60);
    expect(merged.agentMinutesPerHour[1]).toBe(15);
    expect(merged.messagesPerHour[23]).toBe(1);
    expect(merged.messagesPerHour[0]).toBe(1);
  });

  it("joins roles by name, keeps the rest apart and says nothing about few threads", () => {
    const role = (name: string, assigned: number, threads: number, reworked: number) => ({
      name,
      driver: "codex",
      assigned,
      threads,
      reworked,
    });
    const { roles } = merge(
      stats({ roles: [role("QA", 6, 4, 1), role("other", 90, 9, 0)] }),
      stats({ roles: [role("QA", 5, 4, 1), role("writer", 9, 4, 4)] }),
    );
    expect(roles.named).toEqual([
      { name: "QA", driver: "codex", assigned: 11, reworked: 25 },
      { name: "writer", driver: "codex", assigned: 9, reworked: null },
    ]);
    expect(roles.other?.assigned).toBe(90);
  });

  it("fills quiet days and does not end a streak before the day is over", () => {
    const merged = merge(
      stats({ trail: [day("2026-12-28", 3), day("2026-12-31", 4), day("2027-01-01", 0)] }),
      stats({ trail: [day("2026-12-30", 2), day("2026-12-31", 1)] }),
    );
    expect(merged.trail.map((one) => one.messages)).toEqual([3, 0, 2, 5, 0]);
    expect(merged.trail[3]).toMatchObject({ assigned: 2, agentMinutes: 20 });
    expect(merged.daysUsed).toBe(3);
    expect(merged.streak).toBe(2);
  });
});
