import { describe, expect, it } from "vite-plus/test";
import type { RunId } from "@t3tools/contracts";
import type {
  ThreadStructureRuntime,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";

import type { RightPanelSurface } from "~/rightPanelStore";
import {
  commandMentionsFilePath,
  deriveActiveEditingSurfaceIds,
  extractFileChangePaths,
  isTrustworthyFileChangePath,
} from "./activeFileEdits";

const RUN_ID = "run-1" as RunId;

const ACTIVE_RUNTIME = {
  status: "running",
  activeRunId: RUN_ID,
  providerInstanceId: "codex-1",
  providerName: "Codex",
  lastError: null,
} as unknown as ThreadStructureRuntime;

function makeFileSurface(id: `file:${string}`, relativePath: string): RightPanelSurface {
  return {
    id,
    kind: "file",
    relativePath,
    revealLine: null,
    revealRequestId: 0,
  };
}

function makeFileChangeRow(input: {
  id: string;
  runId?: RunId;
  status: "running" | "waiting" | "completed" | "failed" | "cancelled" | "interrupted";
  fileName: string;
  changes?: ReadonlyArray<{ operation: string; path: string; oldPath?: string }>;
}): ThreadStructureVisibleTurnItem {
  return {
    item: {
      id: input.id,
      runId: input.runId ?? RUN_ID,
      type: "file_change",
      status: input.status,
      fileName: input.fileName,
      ...(input.changes ? { changes: input.changes } : {}),
    },
  } as unknown as ThreadStructureVisibleTurnItem;
}

function makeCommandRow(input: {
  id: string;
  runId?: RunId;
  status: "running" | "waiting" | "completed" | "failed";
  command: string;
}): ThreadStructureVisibleTurnItem {
  return {
    item: {
      id: input.id,
      runId: input.runId ?? RUN_ID,
      type: "command_execution",
      status: input.status,
      input: input.command,
    },
  } as unknown as ThreadStructureVisibleTurnItem;
}

describe("activeFileEdits", () => {
  it("rejects tool titles and placeholders as trustworthy file names", () => {
    expect(isTrustworthyFileChangePath("Edit file")).toBe(false);
    expect(isTrustworthyFileChangePath("apply_patch")).toBe(false);
    expect(isTrustworthyFileChangePath("3 files")).toBe(false);
    expect(isTrustworthyFileChangePath("pricing/hotel-quotes.xlsx")).toBe(true);
    expect(isTrustworthyFileChangePath("my notes.pdf")).toBe(true);
  });

  it("extracts all change paths including moved oldPath and falls back to trustworthy fileName", () => {
    expect(
      extractFileChangePaths(
        {
          fileName: "Edit file",
          changes: [{ operation: "move", oldPath: "docs/old.pdf", path: "docs/new.pdf" }],
        },
        "/workspace/project",
      ),
    ).toEqual(["/workspace/project/docs/new.pdf", "/workspace/project/docs/old.pdf"]);

    expect(
      extractFileChangePaths({ fileName: "pricing/hotel-quotes.xlsx" }, "/workspace/project"),
    ).toEqual(["/workspace/project/pricing/hotel-quotes.xlsx"]);

    expect(extractFileChangePaths({ fileName: "apply_patch" }, "/workspace/project")).toEqual([]);
  });

  it("lights up on running file_change and stays dark on waiting, completed, or settled turns", () => {
    const surfaces = [
      makeFileSurface("file:pricing/hotel-quotes.xlsx", "pricing/hotel-quotes.xlsx"),
      makeFileSurface("file:docs/itinerary.pdf", "docs/itinerary.pdf"),
    ];

    const running = deriveActiveEditingSurfaceIds({
      activeRunId: RUN_ID,
      runtime: ACTIVE_RUNTIME,
      turnItems: [
        makeFileChangeRow({
          id: "fc-1",
          status: "running",
          fileName: "pricing/hotel-quotes.xlsx",
          changes: [{ operation: "edit", path: "pricing/hotel-quotes.xlsx" }],
        }),
      ],
      workspaceRoot: "/workspace/project",
      surfaces,
    });
    expect(Array.from(running)).toEqual(["file:pricing/hotel-quotes.xlsx"]);

    const waiting = deriveActiveEditingSurfaceIds({
      activeRunId: RUN_ID,
      runtime: ACTIVE_RUNTIME,
      turnItems: [
        makeFileChangeRow({
          id: "fc-1",
          status: "waiting",
          fileName: "pricing/hotel-quotes.xlsx",
          changes: [{ operation: "edit", path: "pricing/hotel-quotes.xlsx" }],
        }),
      ],
      workspaceRoot: "/workspace/project",
      surfaces,
    });
    expect(waiting.size).toBe(0);

    const settled = deriveActiveEditingSurfaceIds({
      activeRunId: RUN_ID,
      runtime: { ...ACTIVE_RUNTIME, status: "idle" } as ThreadStructureRuntime,
      turnItems: [
        makeFileChangeRow({
          id: "fc-1",
          status: "running",
          fileName: "pricing/hotel-quotes.xlsx",
          changes: [{ operation: "edit", path: "pricing/hotel-quotes.xlsx" }],
        }),
      ],
      workspaceRoot: "/workspace/project",
      surfaces,
    });
    expect(settled.size).toBe(0);
  });

  it("matches Rule B commands by exact absolute or relative path without basename collisions", () => {
    const nestedTarget = {
      absolutePath: "/workspace/project/pricing/hotel-quotes.xlsx",
      relativePath: "pricing/hotel-quotes.xlsx",
    };
    const otherDirTarget = {
      absolutePath: "/workspace/project/archive/hotel-quotes.xlsx",
      relativePath: "archive/hotel-quotes.xlsx",
    };
    const rootTarget = {
      absolutePath: "/workspace/project/hotel-quotes.xlsx",
      relativePath: "hotel-quotes.xlsx",
    };

    const pythonRelCmd = `python3 -c "import openpyxl; wb=openpyxl.load_workbook('pricing/hotel-quotes.xlsx'); wb.save('pricing/hotel-quotes.xlsx')"`;
    expect(commandMentionsFilePath(pythonRelCmd, nestedTarget)).toBe(true);
    expect(commandMentionsFilePath(pythonRelCmd, otherDirTarget)).toBe(false);
    expect(commandMentionsFilePath(pythonRelCmd, rootTarget)).toBe(false);

    const pythonDotSlashCmd = `python3 script.py ./pricing/hotel-quotes.xlsx`;
    expect(commandMentionsFilePath(pythonDotSlashCmd, nestedTarget)).toBe(true);
    expect(commandMentionsFilePath(pythonDotSlashCmd, otherDirTarget)).toBe(false);

    const pythonAbsCmd = `python3 script.py "/workspace/project/pricing/hotel-quotes.xlsx"`;
    expect(commandMentionsFilePath(pythonAbsCmd, nestedTarget)).toBe(true);
    expect(commandMentionsFilePath(pythonAbsCmd, otherDirTarget)).toBe(false);

    const cjkTarget = { absolutePath: "/workspace/project/报价.xlsx", relativePath: "报价.xlsx" };
    expect(commandMentionsFilePath(`python3 edit.py "报价.xlsx"`, cjkTarget)).toBe(true);
    expect(commandMentionsFilePath(`python3 edit.py "新报价.xlsx"`, cjkTarget)).toBe(false);
    expect(commandMentionsFilePath(`python3 edit.py "报价.xlsx备份"`, cjkTarget)).toBe(false);

    const rootOnlyCmd = `python3 script.py hotel-quotes.xlsx`;
    expect(commandMentionsFilePath(rootOnlyCmd, rootTarget)).toBe(true);
    expect(commandMentionsFilePath(rootOnlyCmd, nestedTarget)).toBe(false);
    expect(commandMentionsFilePath(rootOnlyCmd, otherDirTarget)).toBe(false);

    const suffixCollisionCmd = `python3 script.py pricing/hotel-quotes.xlsx.bak`;
    expect(commandMentionsFilePath(suffixCollisionCmd, nestedTarget)).toBe(false);
  });

  it("keeps file lit while any concurrent write is still running and clears when the last finishes", () => {
    const surfaces = [
      makeFileSurface("file:pricing/hotel-quotes.xlsx", "pricing/hotel-quotes.xlsx"),
    ];

    const oneStillRunning = deriveActiveEditingSurfaceIds({
      activeRunId: RUN_ID,
      runtime: ACTIVE_RUNTIME,
      turnItems: [
        makeFileChangeRow({
          id: "fc-1",
          status: "completed",
          fileName: "pricing/hotel-quotes.xlsx",
          changes: [{ operation: "edit", path: "pricing/hotel-quotes.xlsx" }],
        }),
        makeCommandRow({
          id: "cmd-2",
          status: "running",
          command: `python3 fix.py pricing/hotel-quotes.xlsx`,
        }),
      ],
      workspaceRoot: "/workspace/project",
      surfaces,
    });
    expect(Array.from(oneStillRunning)).toEqual(["file:pricing/hotel-quotes.xlsx"]);

    const allCompleted = deriveActiveEditingSurfaceIds({
      activeRunId: RUN_ID,
      runtime: ACTIVE_RUNTIME,
      turnItems: [
        makeFileChangeRow({
          id: "fc-1",
          status: "completed",
          fileName: "pricing/hotel-quotes.xlsx",
          changes: [{ operation: "edit", path: "pricing/hotel-quotes.xlsx" }],
        }),
        makeCommandRow({
          id: "cmd-2",
          status: "completed",
          command: `python3 fix.py pricing/hotel-quotes.xlsx`,
        }),
      ],
      workspaceRoot: "/workspace/project",
      surfaces,
    });
    expect(allCompleted.size).toBe(0);
  });
});
