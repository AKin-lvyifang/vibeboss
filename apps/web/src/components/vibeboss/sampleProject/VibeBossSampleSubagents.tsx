import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react";

import { AgentElapsed } from "../../chat/AgentElapsed";
import { SubagentPaneHeader } from "../../chat/SideThreadPane";
import { SubagentRowLayout, SubagentRowTrailing } from "../../chat/ThreadSubagentsPanel";
import { toSubagentElapsedInput } from "../../chat/threadSubagentsPanel.logic";
import { EnvironmentSubagentAvatar } from "../../chat/V2LifecycleRow";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/empty";
import { SAMPLE_TURN_ITEM_SOURCE } from "./sampleProjectData";
import { SampleReadOnlyTimeline } from "./VibeBossSampleTimeline";

type SampleSubagent = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

// Matches the read-only timeline's: no environment answers to it.
const NO_ENVIRONMENT_ID = EnvironmentId.make("guest");

export const sampleSubagents = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.filter((item): item is SampleSubagent => item.type === "subagent");

const timing = (item: SampleSubagent) =>
  toSubagentElapsedInput({
    status: item.status,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
  });

function SubagentAvatar(props: { readonly item: SampleSubagent }) {
  return (
    <EnvironmentSubagentAvatar
      environmentId={NO_ENVIRONMENT_ID}
      providerInstanceId={props.item.providerInstanceId}
      driver={props.item.driver}
      status={props.item.status}
    />
  );
}

/** The sample thread's subagents, as the panel's Subagents tab lists a thread's. */
export function SampleSubagentsPanel(props: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly childThreads: ReadonlyArray<OrchestrationV2ThreadProjection>;
  readonly openThreadId: ThreadId | null;
  readonly onOpen: (threadId: ThreadId | null) => void;
}) {
  const gt = useGT();
  const items = sampleSubagents(props.projection);
  const open =
    props.openThreadId === null
      ? null
      : (items.find((item) => item.childThreadId === props.openThreadId) ?? null);
  const child =
    open === null
      ? null
      : (props.childThreads.find((candidate) => candidate.thread.id === open.childThreadId) ??
        null);
  if (open !== null && child !== null) {
    return (
      <div
        data-chat-canvas
        className="flex h-full min-h-0 flex-col [--chat-lane-inset-end:0px] [--chat-lane-inset-start:0px] [--chat-timeline-gutter:0px]"
      >
        <SubagentPaneHeader
          title={open.title ?? child.thread.title}
          leading={<SubagentAvatar item={open} />}
          trailing={
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              <AgentElapsed environmentId={NO_ENVIRONMENT_ID} agent={timing(open)} compact />
            </span>
          }
          onBackToSubagents={() => props.onOpen(null)}
        />
        <SampleReadOnlyTimeline
          threadKey={`sample-child-${child.thread.id}`}
          projection={child}
          turnItemSource={SAMPLE_TURN_ITEM_SOURCE}
        />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`No subagents in this thread`}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-0.5 p-1.5">
      {items.map((item) => (
        <SubagentRowLayout
          key={item.id}
          rowId={item.id}
          depth={0}
          avatar={<SubagentAvatar item={item} />}
          title={item.title ?? ""}
          trailing={
            <SubagentRowTrailing
              environmentId={NO_ENVIRONMENT_ID}
              status={item.status}
              active={false}
              timing={timing(item)}
            />
          }
          meta={
            item.progress ? (
              <span className="min-w-0 flex-1 truncate text-muted-foreground/85">
                {item.progress}
              </span>
            ) : null
          }
          triggerProps={
            item.childThreadId === null
              ? null
              : { onClick: () => props.onOpen(item.childThreadId), "aria-label": item.title }
          }
        />
      ))}
    </div>
  );
}
