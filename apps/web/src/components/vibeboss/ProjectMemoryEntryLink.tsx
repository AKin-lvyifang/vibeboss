import { RegistryContext } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { T } from "gt-react";
import { type KeyboardEvent, type MouseEvent, useContext } from "react";
import { useRightPanelStore } from "../../rightPanelStore";
import { useThreadShell } from "../../state/entities";
import { refreshProjectMemory } from "./refreshProjectMemory";

/** "View" beside a project memory update in the chat: opens the written file in the memory tab. */
export function ProjectMemoryEntryLink(props: {
  threadRef: ScopedThreadRef;
  toolName: string;
  input: unknown;
}) {
  const registry = useContext(RegistryContext);
  const shell = useThreadShell(props.threadRef);
  const projectId = shell?.projectId;
  if (projectId == null) return null;
  const path =
    typeof props.input === "object" && props.input !== null && "path" in props.input
      ? props.input.path
      : undefined;
  const view =
    resolveT3McpToolId(props.toolName) === "project_memory_archive"
      ? "archive"
      : typeof path === "string"
        ? `file:${path}`
        : "log";
  const open = (event: MouseEvent | KeyboardEvent) => {
    event.stopPropagation();
    useRightPanelStore.getState().openMemory(props.threadRef, {
      environmentId: props.threadRef.environmentId,
      projectId,
      view,
    });
    // The tab may already be open on this file, showing it as it was before the write.
    refreshProjectMemory(registry, {
      environmentId: props.threadRef.environmentId,
      projectId,
      path: typeof path === "string" ? path : undefined,
    });
  };
  return (
    <button
      type="button"
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") open(event);
      }}
      className="shrink-0 rounded-sm text-muted-foreground text-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
    >
      <T>View</T>
    </button>
  );
}
