import { taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import { ThreadRouteView } from "~/components/ThreadRouteView";
import { SidebarInset } from "~/components/ui/sidebar";
import { TaskCardScope } from "~/components/vibeboss/taskCards/TaskCards";
import { useTaskCardStore } from "~/components/vibeboss/taskCards/taskCardStore";
import { useLiveTaskCards } from "~/components/vibeboss/taskCards/useLiveTaskCards";

import { SuperAgentProfile } from "../profile/SuperAgentProfile";
import { type SuperAgentComputer, useSuperAgentComputers } from "../superAgentState";
import { SuperAgentWelcome } from "../welcome/SuperAgentWelcome";
import { useShownSetup } from "../welcome/superAgentWelcomeState";
import { SuperAgentNotOpen } from "./SuperAgentNotOpen";
import { useOpenSuperAgent } from "./superAgentOpen";

function ProfilePage({ computer }: { readonly computer: SuperAgentComputer }) {
  const source = useLiveTaskCards(null);
  return (
    <TaskCardScope source={source}>
      <div className="flex min-h-0 flex-1 flex-col">
        <SuperAgentProfile
          environmentId={computer.environmentId}
          live={computer.state}
          onOpenTask={({ environmentId, id }) =>
            useTaskCardStore.setState({
              details: { key: taskCardKey(environmentId, id), report: false },
            })
          }
        />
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
