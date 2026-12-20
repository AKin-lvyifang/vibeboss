import type { RunId } from "@t3tools/contracts";
import type {
  ThreadStructureRuntime,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { isWindowsAbsolutePath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { useEffect, useState } from "react";

import { resolveFilePreviewPath } from "~/components/files/filePreviewMode";
import type { RightPanelSurface } from "~/rightPanelStore";

const UNTRUSTWORTHY_FILE_CHANGE_NAMES = new Set([
  "edit",
  "edit file",
  "edit_file",
  "write",
  "write file",
  "write_file",
  "write_to_file",
  "patch",
  "apply patch",
  "apply_patch",
  "file",
  "files",
  "file change",
  "file changes",
  "file_change",
  "multiple files",
  "create file",
  "create_file",
  "delete file",
  "delete_file",
  "update file",
  "update_file",
  "replace_file_content",
  "multi_replace_file_content",
  "str_replace",
  "notebook_edit",
  "unknown",
]);

const PLACEHOLDER_COUNT_PATTERN = /^\d+\s+files?$/i;

function collapseDotSegments(slashPath: string): string {
  const driveMatch = /^[a-zA-Z]:\//.exec(slashPath);
  const uncPrefix = slashPath.startsWith("//") ? "//" : "";
  const rootPrefix = driveMatch
    ? driveMatch[0].toLowerCase()
    : uncPrefix || (slashPath.startsWith("/") ? "/" : "");
  const body = slashPath.slice(rootPrefix.length);
  const parts = body.split("/");
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== "..") {
        resolved.pop();
      } else if (!rootPrefix) {
        resolved.push("..");
      }
      continue;
    }
    resolved.push(part);
  }
  const joined = `${rootPrefix}${resolved.join("/")}`;
  return driveMatch || uncPrefix ? joined.toLowerCase() : joined;
}

export function normalizeComparableFilePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const slashed = trimmed.replaceAll("\\", "/");
  return collapseDotSegments(slashed);
}

/** Rejects tool titles and generic placeholders that adapters sometimes emit as `fileName`. */
export function isTrustworthyFileChangePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lowered = trimmed.toLowerCase();
  if (UNTRUSTWORTHY_FILE_CHANGE_NAMES.has(lowered)) return false;
  if (PLACEHOLDER_COUNT_PATTERN.test(trimmed)) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return true;
  if (/\s/.test(trimmed)) {
    return /\.[A-Za-z0-9]{1,10}$/.test(trimmed);
  }
  if (/\.[A-Za-z0-9]{1,10}$/.test(trimmed)) return true;
  return /^[A-Za-z0-9._-]+$/.test(trimmed) && !lowered.includes("_");
}

function resolveCandidateAbsolutePath(rawPath: string, workspaceRoot: string | undefined): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const resolved = workspaceRoot ? resolvePathLinkTarget(trimmed, workspaceRoot) : trimmed;
  return normalizeComparableFilePath(resolved);
}

type FileChangeTurnItem = Extract<
  ThreadStructureVisibleTurnItem["item"],
  { readonly type: "file_change" }
>;

export function extractFileChangePaths(
  item: Pick<FileChangeTurnItem, "changes" | "fileName">,
  workspaceRoot: string | undefined,
): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string | undefined) => {
    if (!candidate) return;
    const resolved = resolveCandidateAbsolutePath(candidate, workspaceRoot);
    if (!resolved || seen.has(resolved)) return;
    seen.add(resolved);
    paths.push(resolved);
  };

  const changes = item.changes ?? [];
  for (const change of changes) {
    add(change.path);
    if (change.oldPath) add(change.oldPath);
  }

  if (paths.length === 0 && isTrustworthyFileChangePath(item.fileName)) {
    add(item.fileName);
  }

  return paths;
}

// Any character that can sit inside a file name (including CJK) continues the path, so
// `新报价.xlsx` never matches an open `报价.xlsx`; only shell delimiters end it.
function isPathWordChar(ch: string): boolean {
  return !/[\s"'`=(),;:<>|&{}[\]]/.test(ch);
}

function hasPathOccurrence(
  haystack: string,
  needle: string,
  allowDotSlashPrefix: boolean,
): boolean {
  if (!needle) return false;
  let searchFrom = 0;
  while (searchFrom <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, searchFrom);
    if (index < 0) return false;
    searchFrom = index + 1;

    const afterIndex = index + needle.length;
    const afterChar = haystack[afterIndex];
    if (afterChar !== undefined && isPathWordChar(afterChar)) {
      continue;
    }

    let leftBoundaryIndex = index - 1;
    if (
      allowDotSlashPrefix &&
      leftBoundaryIndex >= 1 &&
      haystack[leftBoundaryIndex] === "/" &&
      haystack[leftBoundaryIndex - 1] === "."
    ) {
      leftBoundaryIndex -= 2;
    }

    const beforeChar = haystack[leftBoundaryIndex];
    if (beforeChar !== undefined && isPathWordChar(beforeChar)) {
      continue;
    }

    return true;
  }
  return false;
}

/**
 * Matches a running command against an open workspace file by absolute path or
 * workspace-relative path (quoted or unquoted, with optional `./`). Never matches
 * bare basenames for nested files, so same-named files in other directories do not glow.
 */
export function commandMentionsFilePath(
  command: string,
  target: {
    readonly absolutePath: string;
    readonly relativePath: string | null;
  },
): boolean {
  if (!command.trim()) return false;
  const caseInsensitive = isWindowsAbsolutePath(target.absolutePath);
  const normalizedCommand = command.replaceAll("\\ ", " ").replaceAll("\\", "/");
  const haystack = caseInsensitive ? normalizedCommand.toLowerCase() : normalizedCommand;

  const absNeedle = normalizeComparableFilePath(target.absolutePath);
  if (
    absNeedle &&
    hasPathOccurrence(haystack, caseInsensitive ? absNeedle.toLowerCase() : absNeedle, false)
  ) {
    return true;
  }

  if (target.relativePath) {
    const relNeedle = target.relativePath
      .trim()
      .replaceAll("\\", "/")
      .replace(/^(?:\.\/)+/, "")
      .replace(/\/+$/, "");
    if (
      relNeedle &&
      relNeedle !== "." &&
      hasPathOccurrence(haystack, caseInsensitive ? relNeedle.toLowerCase() : relNeedle, true)
    ) {
      return true;
    }
  }

  return false;
}

interface OpenWorkspaceFileTarget {
  readonly surfaceId: string;
  readonly absolutePath: string;
  readonly relativePath: string | null;
}

function collectOpenWorkspaceFileTargets(
  surfaces: ReadonlyArray<RightPanelSurface>,
  workspaceRoot: string | undefined,
): OpenWorkspaceFileTarget[] {
  const targets: OpenWorkspaceFileTarget[] = [];
  for (const surface of surfaces) {
    if (surface.kind !== "file" || surface.attachment !== undefined) continue;
    const previewPath = workspaceRoot
      ? resolveFilePreviewPath(surface.relativePath, workspaceRoot)
      : surface.relativePath;
    if (!previewPath) continue;
    const absoluteRaw = workspaceRoot
      ? resolvePathLinkTarget(previewPath, workspaceRoot)
      : previewPath;
    const absolutePath = normalizeComparableFilePath(absoluteRaw);
    if (!absolutePath) continue;
    const rel = workspaceRoot ? workspaceRelativeFilePath(absoluteRaw, workspaceRoot) : undefined;
    const relativePath =
      rel && rel !== "." && !rel.startsWith("../") && !rel.startsWith("..\\")
        ? rel.replaceAll("\\", "/")
        : null;
    targets.push({ surfaceId: surface.id, absolutePath, relativePath });
  }
  return targets;
}

export function deriveActiveEditingSurfaceIds(input: {
  readonly activeRunId: RunId | null;
  readonly runtime: ThreadStructureRuntime | null | undefined;
  readonly runCompleted?: boolean | undefined;
  readonly turnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  readonly workspaceRoot: string | undefined;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
}): ReadonlySet<string> {
  const { activeRunId, runtime, runCompleted, turnItems, workspaceRoot, surfaces } = input;
  if (!activeRunId || runCompleted === true || !threadRuntimeIsActive(runtime)) {
    return new Set();
  }

  return matchEditedSurfaceIds(activeRunId, "running", turnItems, workspaceRoot, surfaces);
}

/** Open file tabs whose edit in this run finished normally (not stopped or failed). */
export function deriveCompletedEditSurfaceIds(input: {
  readonly runId: RunId | null;
  readonly turnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  readonly workspaceRoot: string | undefined;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
}): ReadonlySet<string> {
  if (!input.runId) return new Set();
  return matchEditedSurfaceIds(
    input.runId,
    "completed",
    input.turnItems,
    input.workspaceRoot,
    input.surfaces,
  );
}

function matchEditedSurfaceIds(
  runId: RunId,
  status: "running" | "completed",
  turnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>,
  workspaceRoot: string | undefined,
  surfaces: ReadonlyArray<RightPanelSurface>,
): ReadonlySet<string> {
  const openTargets = collectOpenWorkspaceFileTargets(surfaces, workspaceRoot);
  if (openTargets.length === 0) return new Set();

  const editingPaths = new Set<string>();
  const runningCommands: string[] = [];

  for (const row of turnItems) {
    const { item } = row;
    if (item.runId !== runId || item.status !== status) continue;
    if (item.type === "file_change") {
      for (const path of extractFileChangePaths(item, workspaceRoot)) {
        editingPaths.add(path);
      }
    } else if (item.type === "command_execution") {
      if (item.input.trim()) runningCommands.push(item.input);
    }
  }

  if (editingPaths.size === 0 && runningCommands.length === 0) {
    return new Set();
  }

  const matched = new Set<string>();
  for (const target of openTargets) {
    if (editingPaths.has(target.absolutePath)) {
      matched.add(target.surfaceId);
      continue;
    }
    if (runningCommands.some((command) => commandMentionsFilePath(command, target))) {
      matched.add(target.surfaceId);
    }
  }
  return matched;
}

const EMPTY_SURFACE_IDS: ReadonlySet<string> = new Set();

function serializeSurfaceIds(ids: ReadonlySet<string>): string {
  if (ids.size === 0) return "";
  return Array.from(ids).toSorted().join("\u0000");
}

/**
 * Delays showing the editing glow so a brief running->waiting approval transition
 * (~8ms on Codex) never flashes, while extinguishing immediately on completion or switch.
 */
export function useDelayedEditingSurfaceIds(
  rawIds: ReadonlySet<string>,
  scopeKey: string,
  delayMs = 150,
): ReadonlySet<string> {
  const [shown, setShown] = useState<{
    readonly scopeKey: string;
    readonly ids: ReadonlySet<string>;
  }>({
    scopeKey,
    ids: EMPTY_SURFACE_IDS,
  });
  const rawKey = serializeSurfaceIds(rawIds);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Schedule the 150ms entry delay timer so brief running->waiting transitions do not flash the glow.
  useEffect(() => {
    if (rawKey === "") return;
    const currentIds = new Set(rawKey.split("\u0000"));
    const timer = setTimeout(() => {
      setShown({ scopeKey, ids: currentIds });
    }, delayMs);

    return () => {
      clearTimeout(timer);
    };
  }, [rawKey, scopeKey, delayMs]);

  if (shown.scopeKey !== scopeKey || rawIds.size === 0) {
    return EMPTY_SURFACE_IDS;
  }

  let allPresent = true;
  for (const id of shown.ids) {
    if (!rawIds.has(id)) {
      allPresent = false;
      break;
    }
  }
  if (allPresent) return shown.ids;

  const filtered = new Set<string>();
  for (const id of shown.ids) {
    if (rawIds.has(id)) filtered.add(id);
  }
  return filtered;
}

/** Pending annotation counts keyed by the open file tab that shows each annotated file. */
export function draftAnnotationCountsBySurface(
  surfaces: ReadonlyArray<RightPanelSurface>,
  workspaceRoot: string | undefined,
  countsByPath: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  if (countsByPath.size === 0) return result;
  for (const surface of surfaces) {
    if (surface.kind !== "file" || surface.attachment !== undefined) continue;
    const resolved = workspaceRoot
      ? resolveFilePreviewPath(surface.relativePath, workspaceRoot)
      : surface.relativePath;
    const count =
      countsByPath.get(surface.relativePath) ?? (resolved ? countsByPath.get(resolved) : undefined);
    if (count) result.set(surface.id, count);
  }
  return result;
}
