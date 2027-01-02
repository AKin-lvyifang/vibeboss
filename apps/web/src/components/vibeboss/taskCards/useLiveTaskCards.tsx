import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isUnknownRequestTag } from "@t3tools/client-runtime/state/server";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  mergeTaskCards,
  type TaskCardEntry,
  taskPlanFile,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import { type TaskCard, TaskCardError } from "@t3tools/contracts/vibebossTaskCards";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { BotIcon, FolderIcon, SquareDashedIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { AgentIcon, providerModelLabel } from "~/components/chat/VibeBossThreadTeam";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { showDemosBeside } from "~/components/vibeboss/VibeBossDemoPanelState";
import { useComposerHandleContext } from "~/composerHandleContext";
import { readRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { useClientSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProject, useProjects } from "~/state/entities";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatUpcomingTimestamp } from "~/timestampFormat";

import { LiveTaskStats } from "./LiveTaskStats";
import type { TaskCardAgent, TaskCardCommand } from "./taskCardHost";
import type { TaskCardSource } from "./TaskCards";
import { useTaskCardStore } from "./taskCardStore";

const atoms = vibeBossEnvironment.taskCards;
const QUIET = { reportFailure: false } as const;

const feedsAtom = environmentAtomList("web-task-card-feeds", (environmentId) =>
  atoms.feed({ environmentId, input: null }),
);
const operatesAtom = environmentAtomList("web-task-cards-operate", (environmentId) =>
  atoms.answer.permissionAtom(environmentId),
);
const writesCodeAtom = environmentAtomList("web-task-cards-write-code", (environmentId) =>
  atoms.pullRequest.permissionAtom(environmentId),
);

/** Full cards by `[environment, id, revision]`. Only what is open is read. */
const detailsAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    (JSON.parse(key) as ReadonlyArray<[EnvironmentId, string, number]>).map(
      ([environmentId, id, revision]) =>
        AsyncResult.getOrElse(
          get(atoms.detail({ environmentId, input: { id, revision } })),
          () => null,
        ),
    ),
  ).pipe(Atom.withLabel("web-task-card-details")),
);

/** A card keeps the last version that was read while a newer one loads. */
export function useTaskCardDetails(
  entries: ReadonlyArray<TaskCardEntry>,
): ReadonlyMap<string, TaskCard> {
  const loaded = useAtomValue(
    detailsAtom(
      JSON.stringify(
        entries.map(({ environmentId, card }) => [environmentId, card.id, card.revision]),
      ),
    ),
  );
  const [held, setHeld] = useState<ReadonlyMap<string, TaskCard>>(new Map());
  const fresh = entries.flatMap(({ key }, index) => {
    const card = loaded[index];
    return card && held.get(key) !== card ? [[key, card] as const] : [];
  });
  if (fresh.length === 0) return held;
  const next = new Map([...held, ...fresh]);
  setHeld(next);
  return next;
}

function LiveProjectIcon(props: { readonly entry: TaskCardEntry; readonly className: string }) {
  const { environmentId, card } = props.entry;
  const project = useProject(
    card.projectId === null ? null : scopeProjectRef(environmentId, card.projectId),
  );
  const None = card.projectId === null ? SquareDashedIcon : FolderIcon;
  return project === null ? (
    <None aria-hidden className={props.className} />
  ) : (
    <ProjectFavicon project={project} className={props.className} />
  );
}

/** The value of a command, or an error the cards can word. */
function valueOf<A>(result: AtomCommandResult<A, unknown>): A {
  if (result._tag === "Success") return result.value;
  if (isUnknownRequestTag(result.cause)) {
    throw new TaskCardError({ code: "unavailable", detail: "This computer has no task cards" });
  }
  throw squashAtomCommandFailure(result);
}

function useTaskCardCommands() {
  const dispatch = useAtomCommand(atoms.dispatch, QUIET);
  const answer = useAtomCommand(atoms.answer, QUIET);
  const rework = useAtomCommand(atoms.rework, QUIET);
  const move = useAtomCommand(atoms.move, QUIET);
  const settle = useAtomCommand(atoms.settle, QUIET);
  const setAsk = useAtomCommand(atoms.setAsk, QUIET);
  const pullRequest = useAtomCommand(atoms.pullRequest, QUIET);
  const follow = useAtomCommand(atoms.follow, QUIET);
  const markRead = useAtomCommand(atoms.markRead, QUIET);
  const undo = useAtomCommand(atoms.undo, QUIET);
  const saveIdea = useAtomCommand(atoms.saveIdea, QUIET);
  const removeIdea = useAtomCommand(atoms.removeIdea, QUIET);
  const restoreIdea = useAtomCommand(atoms.restoreIdea, QUIET);

  const settleIn = async (environmentId: EnvironmentId, ids: Array<string>, settled: boolean) =>
    valueOf(await settle({ environmentId, input: { ids, settled } }));

  const change = async (
    { environmentId, card }: TaskCardEntry,
    command: Exclude<TaskCardCommand, { kind: "settle" }>,
  ): Promise<TaskCard> => {
    const at = {
      id: card.id,
      expectedRevision: card.revision,
      clientRequestId: randomUUID(),
    };
    switch (command.kind) {
      case "dispatch":
        return valueOf(await dispatch({ environmentId, input: at }));
      case "answer": {
        const { askId, optionId } = command;
        const picked = card.ask?.demoVersions?.some(({ versionId }) => versionId === optionId);
        return valueOf(
          await answer({
            environmentId,
            // A design is no option of the question: the server turns down both at once.
            input: { ...at, askId, ...(picked ? { versionId: optionId } : { optionId }) },
          }),
        );
      }
      case "rework":
        return valueOf(await rework({ environmentId, input: { ...at, text: command.text } }));
      case "move":
        return valueOf(await move({ environmentId, input: { ...at, to: command.to } }));
      case "saveIdea":
        return valueOf(await saveIdea({ environmentId, input: { ...at, ...command.change } }));
      case "removeIdea":
        return valueOf(await removeIdea({ environmentId, input: at }));
      case "setAsk": {
        const { target, ask } = command;
        return valueOf(await setAsk({ environmentId, input: { ...at, target, ask } }));
      }
      case "follow":
        return valueOf(
          await follow({ environmentId, input: { ...at, followed: command.followed } }),
        );
      case "pullRequest": {
        const { host, repository, number, headSha } = command.pullRequest;
        return valueOf(
          await pullRequest({
            environmentId,
            input: {
              ...at,
              pullRequest: { host, repository, number },
              action: command.action,
              ...(headSha !== null && { expectedHeadSha: headSha }),
            },
          }),
        );
      }
    }
  };

  const send: TaskCardSource["send"] = async (entry, command) => {
    const { environmentId } = entry;
    if (command.kind === "settle") {
      const { settled } = command;
      await settleIn(environmentId, [entry.card.id], settled);
      return () => settleIn(environmentId, [entry.card.id], !settled);
    }
    const { id, revision, undoableUntil } = await change(entry, command);
    const back =
      command.kind === "removeIdea" ? restoreIdea : undoableUntil === undefined ? null : undo;
    if (back === null) return null;
    return async () =>
      valueOf(
        await back({
          environmentId,
          input: { id, expectedRevision: revision, clientRequestId: randomUUID() },
        }),
      );
  };

  const settleAll: TaskCardSource["settleAll"] = async (entries) => {
    const perMachine = Map.groupBy(entries, ({ environmentId }) => environmentId);
    const all = (settled: boolean) =>
      Promise.all(
        [...perMachine].map(([environmentId, those]) =>
          settleIn(
            environmentId,
            those.map(({ card }) => card.id),
            settled,
          ),
        ),
      );
    await all(true);
    return () => all(false);
  };

  return {
    send,
    settleAll,
    markRead: ({ environmentId, card }: TaskCardEntry) =>
      void markRead({ environmentId, input: { id: card.id } }),
  };
}

/** Says so when a computer with tasks on it is reachable again. */
function useReconnectNotice(machines: TaskCardSource["machines"], withCards: ReadonlySet<string>) {
  const gt = useGT();
  const away = useRef(new Set<string>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A connection comes back on its own, with no event of the user's to act on.
  useEffect(() => {
    for (const { environmentId, label, online } of machines) {
      if (!online) {
        if (withCards.has(environmentId)) away.current.add(environmentId);
      } else if (away.current.delete(environmentId)) {
        useTaskCardStore.getState().notify(gt`${{ computer: label }} is connected again`);
      }
    }
  });
}

/**
 * Tasks of every computer this client is connected to. `threadRef` is the conversation they are
 * shown beside: pull requests open next to it.
 */
export function useLiveTaskCards(threadRef: ScopedThreadRef | null): TaskCardSource {
  const m = useMessages();
  const navigate = useNavigate();
  const composer = useComposerHandleContext();
  const { environments, isReady } = useEnvironments();
  const providers = useEnvironmentProviders();
  const projects = useProjects();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const commands = useTaskCardCommands();
  const known = environments.filter(({ entry }) => entry.enabled);
  const ids = known.map(({ environmentId }) => environmentId);
  const idsKey = environmentIdsKey(ids);
  const feeds = useAtomValue(feedsAtom(idsKey));
  const operates = useAtomValue(operatesAtom(idsKey));
  const writesCode = useAtomValue(writesCodeAtom(idsKey));

  const machines = known.map(({ environmentId, label, serverConfig, connection }) => ({
    environmentId,
    label,
    kind: resolveEnvironmentMachineKind(serverConfig),
    online: connection.phase === "connected",
  }));
  const reports = machines.map(({ environmentId, online }, index) => ({
    environmentId,
    online,
    feed: AsyncResult.getOrElse(feeds[index] ?? AsyncResult.initial(), () => null),
  }));
  const entries = mergeTaskCards(reports);
  const openKeys = useTaskCardStore((state) => state.details?.key);
  const levels = useTaskCardStore((state) => state.view.levels);
  const details = useTaskCardDetails(
    entries.filter(({ key }) => levels[key] === 2 || key === openKeys),
  );
  useReconnectNotice(machines, new Set(entries.map(({ environmentId }) => environmentId)));

  const machine = (environmentId: EnvironmentId) =>
    machines.find((one) => one.environmentId === environmentId) ?? {
      label: "",
      kind: "server" as const,
      online: false,
    };
  const providersOf = ({ environmentId }: TaskCardEntry) => providers.get(environmentId) ?? [];
  const isHere = ({ environmentId, card }: TaskCardEntry) =>
    composer !== null &&
    threadRef !== null &&
    !isSuperAgent(threadRef) &&
    environmentId === threadRef.environmentId &&
    card.leadThreadId === threadRef.threadId;
  const openThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    // The details are kept outside the page, so they would stay on top of the conversation.
    useTaskCardStore.setState({ details: null });
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  return {
    entries,
    // Questions that belong to no task have no source yet.
    questions: [],
    machines,
    details,
    status: reports.some(({ feed }) => feed !== null)
      ? "ready"
      : !isReady ||
          known.some(
            ({ connection: { phase } }, index) =>
              phase === "connecting" || (phase === "connected" && feeds[index]?._tag !== "Failure"),
          )
        ? "loading"
        : "failed",
    retry: () => {
      for (const environmentId of ids) {
        appAtomRegistry.refresh(atoms.feed({ environmentId, input: null }));
      }
    },
    machine,
    projectIcon: (entry, className) => <LiveProjectIcon entry={entry} className={className} />,
    projectsOf: ({ environmentId }) =>
      projects.filter((project) => project.environmentId === environmentId && !project.archivedAt),
    agentIcon: (entry, agent) => agentIconOf(entry, agent, providersOf(entry)),
    modelName: (entry, { providerInstanceId, model }) =>
      model === undefined
        ? null
        : providerModelLabel(providersOf(entry), providerInstanceId ?? null, model),
    formatWhen: (iso) => formatUpcomingTimestamp(iso, timestampFormat, undefined, undefined, m),
    may: ({ environmentId }, kind) =>
      (kind === "pullRequest" ? writesCode : operates)[ids.indexOf(environmentId)] === true,
    isHere,
    writeToLead: (entry) => {
      if (!isHere(entry)) return false;
      // The details give the focus back as they close.
      requestAnimationFrame(() => composer?.current?.focusAtEnd());
      return true;
    },
    openThread: ({ environmentId }, threadId) => openThread(environmentId, threadId),
    openPullRequest: ({ environmentId, card }, { host, repository, number, url }) => {
      const { projectId } = card;
      const beside =
        threadRef ??
        (card.leadThreadId === null ? null : scopeThreadRef(environmentId, card.leadThreadId));
      if (projectId === null || beside === null) {
        window.open(url, "_blank", "noopener");
        return;
      }
      useRightPanelStore
        .getState()
        .openPullRequest(beside, { environmentId, projectId, host, repository, number, url });
      if (threadRef === null) openThread(beside.environmentId, beside.threadId);
    },
    // Designs and plans live in the thread that made them.
    openView: ({ environmentId, card }, target) => {
      const versions = card.ask?.demoVersions;
      const threadId = versions?.[0]?.threadId ?? card.leadThreadId;
      if (threadId === null) return;
      // The Super Agent's own panel shows designs of other threads, so the user stays with it.
      if (target === "demo" && threadRef !== null && isSuperAgent(threadRef)) {
        showDemosBeside(threadRef, {
          ref: scopeThreadRef(environmentId, threadId),
          versionIds: versions?.map(({ versionId }) => versionId) ?? null,
        });
        useTaskCardStore.setState({ details: null });
        useRightPanelStore.getState().open(threadRef, "demo");
        return;
      }
      const planFile = target === "plan" ? taskPlanFile(card) : null;
      if (planFile !== null) {
        useRightPanelStore.getState().openFile(scopeThreadRef(environmentId, threadId), planFile);
      } else if (target === "demo") {
        useRightPanelStore.getState().open(scopeThreadRef(environmentId, threadId), "demo");
      }
      openThread(environmentId, threadId);
    },
    ...commands,
    Statistics: LiveTaskStats,
    onIdeaStarted: () => {
      if (threadRef !== null && readRightPanelSheetLayout(window)) {
        useRightPanelStore.getState().close(threadRef);
      }
    },
    // Never asked, as `questions` is empty.
    answerQuestion: () => Promise.resolve(),
  };
}

function agentIconOf(
  { environmentId }: TaskCardEntry,
  { driver, providerInstanceId }: TaskCardAgent,
  providers: ReadonlyArray<{ readonly instanceId: string; readonly driver: ProviderDriverKind }>,
): ReactNode {
  const kind =
    providers.find(({ instanceId }) => instanceId === providerInstanceId)?.driver ??
    (driver === undefined ? null : ProviderDriverKind.make(driver));
  return kind === null ? (
    <BotIcon aria-hidden />
  ) : (
    <AgentIcon
      environmentId={environmentId}
      driver={kind}
      instanceId={providerInstanceId ?? null}
      name=""
    />
  );
}
