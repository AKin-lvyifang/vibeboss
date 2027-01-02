import { type TaskCardEntry, taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TaskCardRef } from "@t3tools/contracts/vibebossTaskCards";
import { useState } from "react";

import { ThreadRouteView } from "~/components/ThreadRouteView";
import { SidebarInset } from "~/components/ui/sidebar";
import { TaskCardNoticeBar, TaskCardScope } from "~/components/vibeboss/taskCards/TaskCards";
import { useTaskCardStore } from "~/components/vibeboss/taskCards/taskCardStore";
import { useLiveTaskCards } from "~/components/vibeboss/taskCards/useLiveTaskCards";

import { SuperAgentProfile } from "../profile/SuperAgentProfile";
import { useTaskArchive } from "../profile/useTaskArchive";
import { type SuperAgentComputer, useSuperAgentComputers } from "../superAgentState";
import { SuperAgentWelcome } from "../welcome/SuperAgentWelcome";
import { useShownSetup } from "../welcome/superAgentWelcomeState";
import { SuperAgentNotOpen } from "./SuperAgentNotOpen";
import { useOpenSuperAgent } from "./superAgentOpen";

function ProfilePage({ computer }: { readonly computer: SuperAgentComputer }) {
  const source = useLiveTaskCards(null);
  const [asked, setAsked] = useState<TaskCardRef | null>(null);
  const { state } = computer;
  const archive = useTaskArchive(
    state?.firstOpenedAt ?? state?.host?.claimedAt ?? null,
    asked,
    source.entries,
  );
  // The input is in the card's row, and a card another chapter points at may have none.
  const writeToLead = (entry: TaskCardEntry) => {
    const { leadThreadId } = entry.card;
    const inRow = [...archive.working, ...archive.cards].some(({ key }) => key === entry.key);
    if (inRow || leadThreadId === null) return false;
    source.openThread(entry, leadThreadId);
    return true;
  };
  return (
    <TaskCardScope source={{ ...source, writeToLead }} archive={archive}>
      <div className="flex min-h-0 flex-1 flex-col">
        <SuperAgentProfile
          environmentId={computer.environmentId}
          live={state}
          archive={archive}
          onOpenTask={(ref) => {
            setAsked(ref);
            useTaskCardStore.setState({
              details: { key: taskCardKey(ref.environmentId, ref.id), report: false },
            });
          }}
        />
        <TaskCardNoticeBar />
      </div>
    </TaskCardScope>
  );
}

/** The conversation, under the guide on the first visit. */
function ConversationPage(props: {
  readonly computer: SuperAgentComputer;
  readonly threadId: ThreadId;
}) {
  const { environmentId, state } = props.computer;
  const { setup, leaving } = useShownSetup(props.computer);
  return (
    <ThreadRouteView
      target={{ kind: "server", threadRef: { environmentId, threadId: props.threadId } }}
      cover={
        setup === null || state === null ? null : (
          <SuperAgentWelcome
            environmentId={environmentId}
            state={state}
            setup={setup}
            leaving={leaving}
          />
        )
      }
    />
  );
}

/** The conversation or the profile of the Super Agent, on whichever computer runs it. */
export function SuperAgentRoute({ page }: { readonly page: "conversation" | "profile" }) {
  const { settingsComputer: computer } = useSuperAgentComputers();
  const { failure, retry } = useOpenSuperAgent(computer);
  const threadId = computer?.state?.threadId;
  if (page === "conversation" && computer !== undefined && threadId != null) {
    return <ConversationPage computer={computer} threadId={threadId} />;
  }
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      {page === "profile" && computer !== undefined && <ProfilePage computer={computer} />}
      {page === "conversation" && computer !== undefined && failure !== null && (
        <SuperAgentNotOpen
          environmentId={computer.environmentId}
          failure={failure}
          onRetry={retry}
        />
      )}
    </SidebarInset>
  );
}
