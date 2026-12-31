// VibeBoss: the thread details card's "Team" section (delegated child threads grouped by team
// member) and "Deliverables" section (files a person opens, grouped by who made them).
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { extractInlineCodeSpans, extractMarkdownLinkHrefs } from "@t3tools/shared/markdownLinks";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { textDirection } from "@t3tools/shared/textDirection";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { part, plural, useGT } from "gt-react";
import {
  AppWindowIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  CircleMinusIcon,
  FileTextIcon,
  FilmIcon,
  ImageIcon,
  PackageIcon,
  XIcon,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { useAtom, useAtomValue } from "@effect/atom-react";
import { FILESYSTEM_METADATA_BATCH_LIMIT } from "@t3tools/contracts/filesystem";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { resolveInlineCodeFileLinkMeta, resolveMarkdownFileLinkMeta } from "../../markdown-links";
import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadProjection, useThreadHistory } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { threadSubagentRecords } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  type DelegatedChild,
  type DeliverableKind,
  type TeamMember,
  delegatedChildren,
  delegationState,
  deliverableKind,
  hiddenFileCount,
  isDeliverable,
  memberForDelegation,
  roundNote,
  roundNoteIsMissing,
  withLoadedRounds,
} from "../../vibebossDeliverables";
import { Spinner } from "../ui/spinner";
import { useThreadTask } from "../vibeboss/superAgent/chat/chatTaskCards";
import { useMemberStoppedText } from "../vibeboss/superAgent/chat/TaskThread";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsControl, ThreadDetailsMoreButton } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS } from "./threadDetailsPanelStyles";

const CREATED_OPERATIONS = new Set(["add", "create", "write"]);

interface Delegation extends DelegatedChild<OrchestrationV2Subagent> {
  readonly title: string;
}

interface Group<T> {
  readonly key: string;
  readonly name: string;
  readonly driver: ProviderDriverKind | null;
  readonly instanceId: ProviderInstanceId | null;
  readonly items: ReadonlyArray<T>;
}

interface Agent {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
}

interface DeliverableFile {
  readonly path: string;
  readonly name: string;
  readonly kind: DeliverableKind;
}

interface MadeFile extends DeliverableFile {
  readonly maker: Agent | null;
}

function useTeamMembers(environmentId: EnvironmentId): ReadonlyArray<TeamMember> {
  const state = useEnvironmentQuery(vibeBossEnvironment.state({ environmentId, input: {} }));
  return state.data?.config.members ?? [];
}

// What the user opened or closed, per thread. A new round must not undo it, nor must the card
// closing; a reload starts over.
const openRowsAtom = Atom.family((threadKey: string) =>
  Atom.make<Readonly<Record<string, boolean>>>({}).pipe(
    Atom.keepAlive,
    Atom.withLabel(`vibeboss:thread-team-open-rows:${threadKey}`),
  ),
);

function useOpenRows(threadRef: ScopedThreadRef) {
  const [rows, setRows] = useAtom(openRowsAtom(scopedThreadKey(threadRef)));
  return {
    isOpen: (row: string, initially = false) => rows[row] ?? initially,
    setOpen: (row: string, open: boolean) => setRows((current) => ({ ...current, [row]: open })),
  };
}

const roundsRow = (childThreadId: ThreadId) => `rounds:${childThreadId}`;

/** Everything this thread delegated, one entry per child thread. */
function useDelegatedChildren(
  threadRef: ScopedThreadRef,
): ReadonlyArray<DelegatedChild<OrchestrationV2Subagent>> {
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const history = useThreadHistory(threadRef);
  const { isOpen } = useOpenRows(threadRef);
  const live = projection?.subagents ?? [];
  const missesRounds =
    projection !== null &&
    (history.hasMoreHistory || history.historyCursor !== null || history.gaps !== undefined);
  const missesNotes = live.some(
    (record) =>
      record.childThreadId !== null &&
      isOpen(roundsRow(record.childThreadId)) &&
      roundNoteIsMissing(record),
  );
  const loaded = useEnvironmentQuery(
    missesRounds || missesNotes
      ? threadSubagentRecords({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, fields: ["subagents"] },
        })
      : null,
  );
  return delegatedChildren(
    withLoadedRounds(live, loaded.data?.subagents ?? []).filter(
      (record) => record.origin === "app_owned",
    ),
  );
}

/** Children of one member share a group; a child no member claims is grouped by its agent. */
function groupDelegations(
  children: ReadonlyArray<DelegatedChild<OrchestrationV2Subagent>>,
  members: ReadonlyArray<TeamMember>,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<Group<Delegation>> {
  const groups = new Map<
    string,
    {
      name: string;
      driver: ProviderDriverKind;
      instanceId: ProviderInstanceId;
      items: Delegation[];
    }
  >();
  for (const child of children) {
    const subagent = child.latest;
    const { member, title } = memberForDelegation(
      {
        title: subagent.title,
        providerInstanceId: subagent.providerInstanceId,
        model: subagent.model,
      },
      members,
    );
    const key = member ? `member:${member.id}` : `agent:${subagent.providerInstanceId}`;
    const name =
      member?.name ??
      providers.find((provider) => provider.instanceId === subagent.providerInstanceId)
        ?.displayName ??
      subagent.providerInstanceId;
    const group = groups.get(key) ?? {
      name,
      driver: subagent.driver,
      instanceId: subagent.providerInstanceId,
      items: [],
    };
    group.items.push({ ...child, title });
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({ key, ...group }));
}

function modelLabel(
  providers: ReadonlyArray<ServerProvider>,
  subagent: OrchestrationV2Subagent,
): string | null {
  const slug = subagent.executedModel ?? subagent.model;
  return slug === null ? null : providerModelLabel(providers, subagent.providerInstanceId, slug);
}

export function providerModelLabel(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId | null,
  slug: string,
): string {
  const model = providers
    .find((provider) => provider.instanceId === instanceId)
    ?.models.find((candidate) => candidate.slug === slug);
  return model?.shortName ?? model?.name ?? slug;
}

/** The agent's own icon as Settings shows it, so ACP agents such as Doubao Work keep their logo. */
export function AgentIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId | null;
  readonly name: string;
}) {
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const derived = deriveProviderInstanceEntries(
    providers.filter((provider) => provider.instanceId === props.instanceId),
  );
  const entry = (settings ? brandProviderInstanceEntries(derived, settings) : derived)[0];
  return (
    <ProviderInstanceIcon
      driverKind={props.driver}
      displayName={props.name}
      acpRegistryAgentId={entry?.acpRegistryAgentId}
      acpRegistryIconUrl={entry?.acpRegistryIconUrl}
      size="compact"
    />
  );
}

function RowChevron({ open }: { readonly open: boolean }) {
  return (
    <ChevronDownIcon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground transition-transform",
        !open && "-rotate-90",
      )}
    />
  );
}

/** A member's row; it opens and closes what is listed under it. */
function GroupToggle(props: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind | null;
  readonly instanceId: ProviderInstanceId | null;
  readonly name: string;
  readonly meta: ReactNode;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <ThreadDetailsControl
      aria-expanded={props.open}
      onClick={props.onToggle}
      className="active:scale-100"
    >
      {props.driver ? (
        <AgentIcon
          environmentId={props.environmentId}
          driver={props.driver}
          instanceId={props.instanceId}
          name={props.name}
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{props.name}</span>
      <span className="shrink-0 text-xs font-normal text-muted-foreground">{props.meta}</span>
      <RowChevron open={props.open} />
    </ThreadDetailsControl>
  );
}

/** A section whose heading folds it; folded, the heading shows each agent family once. */
function FoldableSection(props: {
  readonly environmentId: EnvironmentId;
  readonly storageKey: string;
  readonly headingId: string;
  readonly title: string;
  readonly agents: ReadonlyArray<Agent>;
  readonly children: ReactNode;
  readonly "data-thread-team-panel"?: true;
  readonly "data-thread-deliverables-panel"?: true;
}) {
  const { environmentId, storageKey, headingId, title, agents, children, ...data } = props;
  const [folded, setFolded] = useLocalStorage(storageKey, false, Schema.Boolean);
  const families = new Map<ProviderInstanceId, Agent>();
  for (const agent of agents) {
    if (!families.has(agent.instanceId)) families.set(agent.instanceId, agent);
  }
  return (
    <ThreadDetailsSection headingId={headingId} title={title} showHeading={false} {...data}>
      <div className="flex flex-col">
        <h3 className="mb-1">
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => setFolded(!folded)}
            className="group/fold flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-left outline-none select-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="min-w-0 flex-1 truncate text-2xs font-medium text-muted-foreground">
              {title}
            </span>
            {folded ? (
              <span className="flex shrink-0 items-center gap-1.5">
                {[...families].map(([instanceId, agent]) => (
                  <AgentIcon
                    key={instanceId}
                    environmentId={environmentId}
                    driver={agent.driver}
                    instanceId={instanceId}
                    name={agent.name}
                  />
                ))}
              </span>
            ) : null}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground opacity-0 transition-[opacity,transform] group-hover/fold:opacity-100 group-focus-visible/fold:opacity-100",
                folded && "-rotate-90 opacity-100",
              )}
            />
          </button>
        </h3>
        {folded ? null : children}
      </div>
    </ThreadDetailsSection>
  );
}

function StatusIcon({
  status,
  inTask,
}: {
  readonly status: OrchestrationV2Subagent["status"];
  readonly inTask: boolean;
}) {
  switch (delegationState(status)) {
    case "running":
      return <Spinner aria-hidden size="sm" tone="muted" />;
    case "done":
      return <CheckIcon aria-hidden className="size-3.5 text-muted-foreground" />;
    case "paused":
      return <CircleDotIcon aria-hidden className="size-3.5 text-muted-foreground" />;
    case "stopped":
      if (inTask && status !== "failed") {
        return <CircleMinusIcon aria-hidden className="size-3.5 text-muted-foreground" />;
      }
      return <XIcon aria-hidden className="size-3.5 text-destructive" />;
  }
}

function TeamGroupSummary({ items }: { readonly items: ReadonlyArray<Delegation> }) {
  const gt = useGT();
  const countOf = (state: ReturnType<typeof delegationState>) =>
    items.filter((item) => delegationState(item.current.status) === state).length;
  const running = countOf("running");
  const paused = countOf("paused");
  const stopped = countOf("stopped");
  // In a task, stopping someone is part of the plan and not an accident.
  const inTask = useThreadTask() !== null;
  if (inTask && stopped > 0 && running === 0 && paused === 0) {
    const failed = items.filter((item) => item.current.status === "failed").length;
    const count = items.length - stopped;
    const text = [
      count > 0
        ? gt({ context: "delegated tasks, some of which were stopped" })`${{ count }} done`
        : null,
      stopped > failed
        ? gt({ context: "delegated tasks" })`${{ count: stopped - failed }} stopped`
        : null,
      failed > 0 ? gt({ context: "delegated tasks" })`${{ count: failed }} not finished` : null,
    ];
    return text.filter((entry) => entry !== null).join(gt({ context: "between two counts" })`, `);
  }
  const parts = [
    running > 0 ? (
      <span key="running">{gt({ context: "delegated tasks" })`${{ count: running }} running`}</span>
    ) : null,
    paused > 0 ? (
      <span key="paused">{gt({ context: "delegated tasks" })`${{ count: paused }} paused`}</span>
    ) : null,
    stopped > 0 ? (
      <span key="stopped" className="text-destructive">
        {gt({ context: "delegated tasks" })`${{ count: stopped }} interrupted`}
      </span>
    ) : null,
  ].filter((entry) => entry !== null);
  if (parts.length === 0) {
    return gt({ context: "delegated tasks" })`${{ count: items.length }} done`;
  }
  return parts.map((entry, index) => (
    <Fragment key={entry.key}>
      {index > 0 ? " · " : null}
      {entry}
    </Fragment>
  ));
}

function DelegationRow(props: {
  readonly item: Delegation;
  readonly model: string | null;
  readonly roundsOpen: boolean;
  readonly onToggleRounds: () => void;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { item } = props;
  const title = item.title || gt`Subagent`;
  const status = item.current.status;
  const stoppedText = useMemberStoppedText();
  const state = delegationState(status);
  const now =
    state === "running"
      ? roundNote(item.current)
      : state === "stopped" && status !== "failed"
        ? stoppedText
        : null;
  const count = item.rounds.length;
  return (
    <div className="flex flex-col">
      <div className={cn(THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS, "items-start")}>
        <ThreadDetailsControl
          part="wrapPrimary"
          title={props.model ? `${title} · ${props.model}` : title}
          onClick={props.onOpen}
        >
          <span aria-hidden className="w-4 shrink-0" />
          <span className="flex h-5 shrink-0 items-center">
            <StatusIcon status={status} inTask={stoppedText !== null} />
          </span>
          <span className="min-w-0 flex-1 font-normal wrap-anywhere">
            <span className="block leading-5" dir={textDirection(title)}>
              {title}
            </span>
            {now ? (
              <span
                className="line-clamp-2 text-xs leading-4.5 text-muted-foreground"
                dir={textDirection(now)}
              >
                {now}
              </span>
            ) : null}
          </span>
        </ThreadDetailsControl>
        {count > 1 ? (
          <ThreadDetailsControl
            part="meta"
            aria-expanded={props.roundsOpen}
            onClick={props.onToggleRounds}
            className="my-1 me-1 active:scale-100"
          >
            <span className="font-normal">{gt({
              context: "how many times a delegated task was sent on",
            })`${{ count }} rounds`}</span>
            <RowChevron open={props.roundsOpen} />
          </ThreadDetailsControl>
        ) : null}
      </div>
      {count > 1 && props.roundsOpen ? (
        <ol className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 pe-2.5 pb-1.5 ps-15 text-xs leading-5.5 text-muted-foreground">
          {item.rounds.map((round, index) => {
            const note =
              roundNote(round) ??
              gt({ context: "one of the times a delegated task was sent on" })`Round ${{
                number: index + 1,
              }}`;
            return (
              <li key={round.id} className="col-span-2 grid grid-cols-subgrid">
                <span className="min-w-3 tabular-nums">{index + 1}</span>
                <span className="line-clamp-2 wrap-anywhere" dir={textDirection(note)}>
                  {note}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

/** Delegated child threads, grouped by the team member each one went to. */
export function ThreadTeamSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const children = useDelegatedChildren(threadRef);
  const { isOpen, setOpen } = useOpenRows(threadRef);
  const members = useTeamMembers(props.environmentId);
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const groups = groupDelegations(children, members, providers);
  if (groups.length === 0) return null;

  return (
    <FoldableSection
      environmentId={props.environmentId}
      storageKey="vibeboss:thread-details-team-folded"
      headingId="thread-details-team-heading"
      title={gt`Team`}
      agents={groups.flatMap((group) =>
        group.items.map((item) => ({
          driver: item.latest.driver,
          instanceId: item.latest.providerInstanceId,
          name: group.name,
        })),
      )}
      data-thread-team-panel
    >
      <div className="flex flex-col">
        {groups.map((group) => {
          const row = `team:${group.key}`;
          const open = isOpen(row);
          const shown = open
            ? group.items
            : group.items.filter((item) => delegationState(item.current.status) !== "done");
          return (
            <div key={group.key} className="flex flex-col">
              <GroupToggle
                environmentId={props.environmentId}
                driver={group.driver}
                instanceId={group.instanceId}
                name={group.name}
                meta={<TeamGroupSummary items={group.items} />}
                open={open}
                onToggle={() => setOpen(row, !open)}
              />
              {shown.map((item) => {
                const rounds = roundsRow(item.childThreadId);
                return (
                  <DelegationRow
                    key={item.childThreadId}
                    item={item}
                    model={modelLabel(providers, item.latest)}
                    roundsOpen={isOpen(rounds)}
                    onToggleRounds={() => setOpen(rounds, !isOpen(rounds))}
                    onOpen={() =>
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(
                          scopeThreadRef(props.environmentId, item.childThreadId),
                        ),
                      })
                    }
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    </FoldableSection>
  );
}

function deliverablesOf(
  projection: ThreadStructure | null,
  fallbackCwd: string | null,
): ReadonlyArray<DeliverableFile> {
  if (projection === null) return [];
  const cwd = projection.thread.worktreePath ?? fallbackCwd ?? undefined;
  const files = new Map<string, DeliverableFile>();
  const add = (
    meta: ReturnType<typeof resolveMarkdownFileLinkMeta>,
    source: "mentioned" | "created",
  ) => {
    if (meta === null) return;
    const relative = meta.workspaceRelativePath ?? meta.targetPath;
    const kind = deliverableKind(meta.targetPath);
    if (kind === null || !isDeliverable(relative, source)) return;
    // The latest mention or edit wins, so repeated work on one file stays one row.
    files.delete(meta.targetPath);
    files.set(meta.targetPath, {
      path: meta.targetPath,
      name: meta.basename,
      kind,
    });
  };
  for (const item of projection.turnItems) {
    if (item.type !== "file_change" || item.status !== "completed") continue;
    for (const change of item.changes ?? []) {
      if (CREATED_OPERATIONS.has(change.operation.toLowerCase())) {
        add(resolveMarkdownFileLinkMeta(change.path, cwd), "created");
      }
    }
  }
  // Loading older history can leave earlier messages after later ones.
  const messages = projection.messages.toSorted(
    (left, right) => left.createdAt.epochMilliseconds - right.createdAt.epochMilliseconds,
  );
  for (const message of messages) {
    if (message.role !== "assistant" || message.streaming) continue;
    for (const href of extractMarkdownLinkHrefs(message.text)) {
      add(resolveMarkdownFileLinkMeta(href, cwd), "mentioned");
    }
    for (const span of extractInlineCodeSpans(message.text)) {
      add(resolveInlineCodeFileLinkMeta(span, cwd), "mentioned");
    }
  }
  return [...files.values()].reverse();
}

const KIND_ICON = {
  page: AppWindowIcon,
  document: FileTextIcon,
  image: ImageIcon,
  media: FilmIcon,
  package: PackageIcon,
} satisfies Record<DeliverableKind, unknown>;

const LEAD_GROUP = "lead";

interface ThreadFiles {
  readonly threadId: ThreadId;
  readonly files: ReadonlyArray<DeliverableFile>;
}

/** Reads each thread's projection in turn; hooks cannot run in a loop over a changing list. */
function CollectThreadFiles(props: {
  readonly environmentId: EnvironmentId;
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly cwd: string | null;
  readonly collected: ReadonlyArray<ThreadFiles>;
  readonly children: (collected: ReadonlyArray<ThreadFiles>) => ReactNode;
}) {
  const [threadId, ...rest] = props.threadIds;
  if (threadId === undefined) return props.children(props.collected);
  return <CollectOneThread {...props} threadId={threadId} rest={rest} />;
}

function CollectOneThread(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly rest: ReadonlyArray<ThreadId>;
  readonly cwd: string | null;
  readonly collected: ReadonlyArray<ThreadFiles>;
  readonly children: (collected: ReadonlyArray<ThreadFiles>) => ReactNode;
}) {
  const projection =
    useQuietThreadProjection(scopeThreadRef(props.environmentId, props.threadId))?.projection ??
    null;
  const files = deliverablesOf(projection, props.cwd);
  return (
    <CollectThreadFiles
      environmentId={props.environmentId}
      threadIds={props.rest}
      cwd={props.cwd}
      collected={[...props.collected, { threadId: props.threadId, files }]}
    >
      {props.children}
    </CollectThreadFiles>
  );
}

/** Pages, documents, images, media and packages this thread and its delegated children made. */
export function ThreadDeliverablesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd: string | null;
}) {
  const gt = useGT();
  const threadRef: ScopedThreadRef = scopeThreadRef(props.environmentId, props.threadId);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const members = useTeamMembers(props.environmentId);
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const reveal = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const delegationGroups = groupDelegations(useDelegatedChildren(threadRef), members, providers);
  const lead = providers.find(
    (provider) => provider.instanceId === projection?.thread.providerInstanceId,
  );
  const threadIds = [
    props.threadId,
    ...delegationGroups.flatMap((group) => group.items.map((item) => item.childThreadId)),
  ];

  const open = (file: DeliverableFile) => {
    if (file.kind === "package") {
      void reveal({
        environmentId: props.environmentId,
        input: { cwd: file.path, editor: "file-manager", reveal: true },
      });
      return;
    }
    // Inside the lead's folder the panel keys tabs by relative path, as chat links do; a child's
    // worktree or a folder outside the project only opens by absolute path.
    const relative = workspaceRelativeFilePath(
      file.path,
      projection?.thread.worktreePath ?? props.cwd,
    );
    useRightPanelStore.getState().openFile(threadRef, relative ?? file.path);
  };

  return (
    <CollectThreadFiles
      environmentId={props.environmentId}
      threadIds={threadIds}
      cwd={props.cwd}
      collected={[]}
    >
      {(collected) => {
        const filesOf = (threadId: ThreadId) =>
          collected.find((entry) => entry.threadId === threadId)?.files ?? [];
        // A file a child made stays with that child, even when the lead repeats it in its reply.
        const childPaths = new Set(
          collected
            .filter((entry) => entry.threadId !== props.threadId)
            .flatMap((entry) => entry.files.map((file) => file.path)),
        );
        const leadName = gt({ context: "the agent the user talks to in a VibeBoss team" })`Lead`;
        const leadMaker = lead
          ? { driver: lead.driver, instanceId: lead.instanceId, name: leadName }
          : null;
        const groups: ReadonlyArray<Group<MadeFile>> = [
          {
            key: LEAD_GROUP,
            name: leadName,
            driver: lead?.driver ?? null,
            instanceId: lead?.instanceId ?? null,
            items: filesOf(props.threadId)
              .filter((file) => !childPaths.has(file.path))
              .map((file) => ({ ...file, maker: leadMaker })),
          },
          ...delegationGroups.map((group) => ({
            key: group.key,
            name: group.name,
            driver: group.driver,
            instanceId: group.instanceId,
            // Newest delegation first, so a file several of them touched keeps its latest row.
            // A member can switch agents between tasks, so each file keeps the one that made it.
            items: uniqueByPath(
              group.items
                .toSorted((left, right) => right.latestSentAt - left.latestSentAt)
                .flatMap((item) =>
                  filesOf(item.childThreadId).map((file) => ({
                    ...file,
                    maker: {
                      driver: item.latest.driver,
                      instanceId: item.latest.providerInstanceId,
                      name: group.name,
                    },
                  })),
                ),
            ),
          })),
        ].filter((group) => group.items.length > 0);
        if (groups.length === 0) return null;
        return <DeliverableGroups threadRef={threadRef} groups={groups} open={open} />;
      }}
    </CollectThreadFiles>
  );
}

function uniqueByPath(files: ReadonlyArray<MadeFile>): ReadonlyArray<MadeFile> {
  const seen = new Set<string>();
  return files.filter((file) => !seen.has(file.path) && seen.add(file.path));
}

const ALL_LEAD_FILES = "files:lead:all";

/** Drops files that were moved or deleted since the agent made them. */
function DeliverableGroups(props: {
  readonly threadRef: ScopedThreadRef;
  readonly groups: ReadonlyArray<Group<MadeFile>>;
  readonly open: (file: DeliverableFile) => void;
}) {
  const gt = useGT();
  const { environmentId } = props.threadRef;
  const { isOpen, setOpen } = useOpenRows(props.threadRef);
  const paths = [
    ...new Set(props.groups.flatMap((group) => group.items.map((file) => file.path))),
  ].slice(0, FILESYSTEM_METADATA_BATCH_LIMIT);
  const metadata = useEnvironmentQuery(
    filesystemEnvironment.getMetadata({ environmentId, input: { paths } }),
  );
  if (metadata.isPending && metadata.data === null) return null;
  // A failed refresh keeps the last result; show everything rather than hide by stale data.
  const entries = metadata.error === null ? metadata.data?.entries : undefined;
  const exists = (file: DeliverableFile) => {
    if (entries === undefined) return true;
    const index = paths.indexOf(file.path);
    return index === -1 || entries[index] != null;
  };
  const groups = props.groups
    .map((group) => ({ ...group, items: group.items.filter(exists) }))
    .filter((group) => group.items.length > 0);
  if (groups.length === 0) return null;
  return (
    <FoldableSection
      environmentId={environmentId}
      storageKey="vibeboss:thread-details-deliverables-folded"
      headingId="thread-details-deliverables-heading"
      title={gt`Deliverables`}
      agents={groups.flatMap((group) => group.items.flatMap((file) => file.maker ?? []))}
      data-thread-deliverables-panel
    >
      <div className="flex flex-col">
        {groups.map((group) => {
          const isLead = group.key === LEAD_GROUP;
          const row = `files:${group.key}`;
          const open = isOpen(row, isLead);
          const hidden = isLead ? hiddenFileCount(group.items.length) : 0;
          const showsAll = isOpen(ALL_LEAD_FILES);
          const shown = showsAll ? group.items : group.items.slice(0, group.items.length - hidden);
          return (
            <div key={group.key} className="flex flex-col">
              <GroupToggle
                environmentId={environmentId}
                driver={group.driver}
                instanceId={group.instanceId}
                name={group.name}
                meta={gt({ context: "files a team member made" })`${plural(
                  { count: group.items.length },
                  {
                    one: part`${{ count: group.items.length }} file`,
                    other: part`${{ count: group.items.length }} files`,
                  },
                )}`}
                open={open}
                onToggle={() => setOpen(row, !open)}
              />
              {open
                ? shown.map((file) => {
                    const Icon = KIND_ICON[file.kind];
                    return (
                      <ThreadDetailsControl
                        key={file.path}
                        title={file.path}
                        onClick={() => props.open(file)}
                      >
                        <span aria-hidden className="w-4 shrink-0" />
                        <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate font-normal">{file.name}</span>
                      </ThreadDetailsControl>
                    );
                  })
                : null}
              {open && hidden > 0 ? (
                <div className="ps-6.5">
                  <ThreadDetailsMoreButton
                    expanded={showsAll}
                    remaining={hidden}
                    onToggle={() => setOpen(ALL_LEAD_FILES, !showsAll)}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </FoldableSection>
  );
}
