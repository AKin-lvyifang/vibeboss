import { mSource } from "gt-react";
import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import {
  deriveMessagesTimelineRows,
  timelineRowEntries,
  timelineTurnFoldRunIdsByEntryId,
} from "./MessagesTimeline.logic";
import {
  findUnreadDividerTarget,
  resolveUnreadDividerRowId,
  resolveUnreadDividerSnapshot,
  unreadDividerDismissedBySend,
} from "./vibebossUnreadDivider.logic";

const firstRun = RunId.make("run-1");
const secondRun = RunId.make("run-2");
const at = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, "0")}Z`;

function message(
  id: string,
  role: "user" | "assistant",
  runId: RunId,
  second: number,
  updatedSecond = second,
) {
  return {
    id: `${id}-entry`,
    kind: "message" as const,
    createdAt: at(second),
    message: {
      id: id as never,
      role,
      text: id,
      runId,
      createdAt: at(second),
      updatedAt: at(updatedSecond),
      streaming: false,
    },
  };
}

function work(id: string, runId: RunId, second: number) {
  return {
    id: `${id}-entry`,
    kind: "work" as const,
    createdAt: at(second),
    entry: {
      id,
      createdAt: at(second),
      runId,
      label: "Ran command",
      tone: "tool" as const,
      itemType: "command_execution" as const,
      toolLifecycleStatus: "completed" as const,
    },
  };
}

const timelineEntries: TimelineEntry[] = [
  message("ask-1", "user", firstRun, 0),
  work("work-1", firstRun, 1),
  message("answer-1", "assistant", firstRun, 5),
  message("ask-2", "user", secondRun, 20),
  work("work-2", secondRun, 22),
  message("answer-2", "assistant", secondRun, 25, 30),
];
const latestRun = {
  runId: secondRun,
  status: "completed" as const,
  startedAt: at(20),
  completedAt: at(31),
};

function dividerRowId(
  since: string,
  expandedRunIds: ReadonlySet<RunId> = new Set(),
  entries: TimelineEntry[] = timelineEntries,
) {
  const rowsInput = { timelineEntries: entries, latestRun, isWorking: false };
  const rows = deriveMessagesTimelineRows({
    ...rowsInput,
    expandedRunIds,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });
  const target = findUnreadDividerTarget({
    shownEntries: timelineRowEntries(rowsInput),
    since,
    until: latestRun.completedAt,
    foldRunIdByEntryId: (entryId) =>
      timelineTurnFoldRunIdsByEntryId(rowsInput, mSource).get(entryId) ?? null,
  });
  return target === null
    ? null
    : resolveUnreadDividerRowId({ rows, timelineEntries: entries, target });
}

describe("resolveUnreadDividerSnapshot", () => {
  type Shell = Parameters<typeof resolveUnreadDividerSnapshot>[1];
  const shell = { latestRun, runtime: null } as unknown as Shell;

  it("keeps the watermark when the thread opens with its unread dot", () => {
    expect(resolveUnreadDividerSnapshot("thread", shell, at(21)).since).toBe(at(21));
  });

  it("finds no place after mark unread, while running, or without the dot", () => {
    expect(
      resolveUnreadDividerSnapshot("thread", shell, "2026-01-01T00:00:30.999Z").since,
    ).toBeNull();
    expect(
      resolveUnreadDividerSnapshot(
        "thread",
        { ...shell, runtime: { status: "running" } } as unknown as Shell,
        at(21),
      ).since,
    ).toBeNull();
    expect(resolveUnreadDividerSnapshot("thread", shell, at(40)).since).toBeNull();
  });
});

describe("resolveUnreadDividerRowId", () => {
  it("sits above a collapsed fold that holds the first unseen work", () => {
    expect(dividerRowId(at(21))).toBe(`turn-fold:${secondRun}`);
  });

  it("sits above the first unseen row once the fold is open", () => {
    expect(dividerRowId(at(21), new Set([secondRun]))).toBe("work-2-entry");
  });

  it("counts a message the user typed as seen, though the watermark lags", () => {
    expect(dividerRowId(at(10))).toBe(`turn-fold:${secondRun}`);
  });

  it("sits above a scheduled message that started the unseen turn", () => {
    const scheduled = timelineEntries.map((entry) =>
      entry.id === "ask-2-entry" && entry.kind === "message"
        ? { ...entry, message: { ...entry.message, scheduledTaskId: "task" as never } }
        : entry,
    );
    expect(dividerRowId(at(10), new Set(), scheduled)).toBe("ask-2-entry");
  });

  it("counts a reply still being written at the watermark as unseen", () => {
    expect(dividerRowId(at(27))).toBe("answer-2-entry");
  });
});

describe("unreadDividerDismissedBySend", () => {
  it("dismisses once the user sends after the unseen run", () => {
    expect(unreadDividerDismissedBySend(timelineEntries, at(31))).toBe(false);
    expect(
      unreadDividerDismissedBySend(
        [...timelineEntries, message("ask-3", "user", RunId.make("run-3"), 40)],
        at(31),
      ),
    ).toBe(true);
  });

  it("keeps the divider when a message arrives from MCP, a schedule or another thread", () => {
    const delivered = message("ask-3", "user", RunId.make("run-3"), 40);
    for (const source of [
      { creationSource: "mcp" as const },
      { scheduledTaskId: "task" as never },
      { senderThreadId: "other" as never },
    ]) {
      const entry = { ...delivered, message: { ...delivered.message, ...source } };
      expect(unreadDividerDismissedBySend([...timelineEntries, entry], at(31))).toBe(false);
    }
  });
});
