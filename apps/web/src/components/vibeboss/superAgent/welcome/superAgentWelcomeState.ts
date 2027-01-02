import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SuperAgentSetup, SuperAgentState } from "@t3tools/contracts/vibebossSuperAgent";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { sortScopedProjectsForSidebar } from "~/components/Sidebar.logic";
import { toastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";
import { focusSnapShotComposer } from "~/lib/desktopSnapShot";
import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { useProjects, useServerConfigs, useVisibleThreadShells } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "~/timestampFormat";

import { type SuperAgentComputer, useSuperAgentFailure } from "../superAgentState";

/** As long as the fade in superAgentWelcome.module.css. */
const LEAVE_MS = 320;

/** What the guide shows, and for a moment longer while it fades out. Null once it is gone. */
export function useShownSetup(computer: SuperAgentComputer | undefined) {
  const setup = computer?.status === "online" ? computer.state?.setup : undefined;
  const due = setup !== undefined && !setup.entered ? setup : null;
  const [shown, setShown] = useState(due);
  if (due !== null && due !== shown) setShown(due);
  const leaving = due === null && shown !== null;
  const entered = setup?.entered === true;
  const environmentId = computer?.environmentId;
  const threadId = computer?.state?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the guide leaves the page when its fade ends, and only then can the composer under it take the cursor
  useEffect(() => {
    if (!leaving) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(
      () => {
        flushSync(() => setShown(null));
        if (entered && environmentId && threadId)
          focusSnapShotComposer({ environmentId, threadId });
      },
      still ? 0 : LEAVE_MS,
    );
    return () => clearTimeout(timer);
  }, [leaving, entered, environmentId, threadId]);
  return { setup: due ?? shown, leaving };
}

/** Starts or goes on with the first memory, or goes in. One request at a time. */
export function useSetupAction(environmentId: EnvironmentId, setup: SuperAgentSetup) {
  const gt = useGT();
  const failureText = useSuperAgentFailure();
  const send = useAtomCommand(vibeBossEnvironment.superAgent.setup, { reportFailure: false });
  const [askedAt, setAskedAt] = useState<SuperAgentSetup | null>(null);
  // A second click can come before the first one is drawn.
  const askedAtRef = useRef<SuperAgentSetup | null>(null);
  // The answer can come before the new state does, so the button stays off until then.
  const busy = askedAt === setup;
  const run = async (action: "start" | "enter") => {
    if (askedAtRef.current === setup) return;
    askedAtRef.current = setup;
    setAskedAt(setup);
    const result = await send({ environmentId, input: { action } });
    if (result._tag === "Success") return;
    askedAtRef.current = null;
    setAskedAt(null);
    const description = failureText(result);
    if (description === undefined) return;
    toastManager.add({
      type: "error",
      title: action === "start" ? gt`The first memory did not start` : gt`The page did not open`,
      description,
    });
  };
  return { busy, run };
}

/** Why the first memory stopped, in one line. */
export function useSetupFailureText() {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return ({ reason, provider, resetsAt }: NonNullable<SuperAgentSetup["failure"]>): string => {
    if (reason === "unavailable") return gt`No agent is available`;
    if (reason === "interrupted") return gt`VibeBoss restarted in the middle of it`;
    if (reason === "failed") return gt`It did not work this time`;
    const time =
      resetsAt === undefined
        ? ""
        : formatUpcomingTimestamp(resetsAt, timestampFormat, undefined, undefined, m);
    if (provider === undefined) {
      return time === "" ? gt`The quota is used up` : gt`The quota is used up, back at ${{ time }}`;
    }
    return time === ""
      ? gt`The ${{ provider }} quota is used up`
      : gt`The ${{ provider }} quota is used up, back at ${{ time }}`;
  };
}

/** The user's own projects on this computer, latest first. They stay put once they are known. */
export function useRecentProjects(
  environmentId: EnvironmentId,
  superAgentProjectId: SuperAgentState["projectId"],
): ReadonlyArray<EnvironmentProject> {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const scratchRoot = useServerConfigs().get(environmentId)?.scratchWorkspaceRoot;
  const [picked, setPicked] = useState<ReadonlyArray<EnvironmentProject>>([]);
  if (picked.length > 0) return picked;
  const own = projects.filter(
    (project) =>
      project.environmentId === environmentId &&
      project.id !== superAgentProjectId &&
      project.archivedAt == null &&
      !isScratchProject(project, scratchRoot),
  );
  if (own.length === 0) return picked;
  const latest = sortScopedProjectsForSidebar(own, threads, "updated_at").slice(0, 3);
  setPicked(latest);
  return latest;
}
