// VibeBoss: the thread details card's "Team" section (delegated child threads grouped by team
// member) and "Deliverables" section (files a person opens, grouped by who made them).
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  OrchestrationV2Subagent,
  ProviderDriverKind,
  ProviderInstanceId,
  ScopedThreadRef,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { extractInlineCodeSpans, extractMarkdownLinkHrefs } from "@t3tools/shared/markdownLinks";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  AppWindowIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  FileTextIcon,
  FilmIcon,
  ImageIcon,
  PackageIcon,
  XIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";

import { resolveInlineCodeFileLinkMeta, resolveMarkdownFileLinkMeta } from "../../markdown-links";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useQuietThreadProjection } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { buildThreadRouteParams } from "../../threadRoutes";
import { FILESYSTEM_METADATA_BATCH_LIMIT } from "@t3tools/contracts";
import {
  type DeliverableKind,
  type TeamMember,
  deliverableKind,
  isDeliverable,
  memberForDelegation,
} from "../../vibebossDeliverables";
import { useAtomValue } from "@effect/atom-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { Spinner } from "../ui/spinner";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS } from "./threadDetailsPanelStyles";

const RUNNING_STATUSES: ReadonlySet<OrchestrationV2Subagent["status"]> = new Set([
  "pending",
  "running",
  "waiting",
]);
const CREATED_OPERATIONS = new Set(["add", "create", "write"]);

interface Delegation {
  readonly subagent: OrchestrationV2Subagent;
  readonly childThreadId: ThreadId;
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

function delegationsOf(projection: ThreadStructure | null): ReadonlyArray<Delegation> {
  return (projection?.subagents ?? []).flatMap((subagent) =>
    subagent.origin === "app_owned" && subagent.childThreadId !== null
      ? [{ subagent, childThreadId: subagent.childThreadId, title: subagent.title ?? "" }]
      : [],
  );
}

/** Children of one member share a group; a child no member claims is grouped by its agent. */
function groupDelegations(
  delegations: ReadonlyArray<Delegation>,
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
  for (const delegation of delegations) {
    const { subagent } = delegation;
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
    group.items.push({ ...delegation, title });
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({ key, ...group }));
}

function modelLabel(
  providers: ReadonlyArray<ServerProvider>,
  subagent: OrchestrationV2Subagent,
): string | null {
  const slug = subagent.executedModel ?? subagent.model;
  if (slug === null) return null;
  const model = providers
    .find((provider) => provider.instanceId === subagent.providerInstanceId)
    ?.models.find((candidate) => candidate.slug === slug);
  return model?.shortName ?? model?.name ?? slug;
}

/** The agent's own icon as Settings shows it, so ACP agents such as Doubao Work keep their logo. */
function AgentIcon(props: {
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

function GroupHeading(props: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind | null;
  readonly instanceId: ProviderInstanceId | null;
  readonly name: string;
  readonly meta?: ReactNode;
}) {
  return (
    <div className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "flex items-center")}>
      {props.driver ? (
        <AgentIcon
          environmentId={props.environmentId}
          driver={props.driver}
          instanceId={props.instanceId}
          name={props.name}
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{props.name}</span>
      {props.meta ? (
        <span className="shrink-0 text-xs font-normal text-muted-foreground">{props.meta}</span>
      ) : null}
    </div>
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

function StatusIcon({ status }: { readonly status: OrchestrationV2Subagent["status"] }) {
  if (RUNNING_STATUSES.has(status)) return <Spinner aria-hidden size="sm" tone="muted" />;
  if (status === "completed")
    return <CheckIcon aria-hidden className="size-3.5 text-muted-foreground" />;
  if (status === "idle")
    return <CircleDotIcon aria-hidden className="size-3.5 text-muted-foreground" />;
  return <XIcon aria-hidden className="size-3.5 text-destructive" />;
}

/** Delegated child threads, grouped by the team member each one went to. */
export function ThreadTeamSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const projection =
    useQuietThreadProjection(scopeThreadRef(props.environmentId, props.threadId))?.projection ??
    null;
  const members = useTeamMembers(props.environmentId);
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const groups = groupDelegations(delegationsOf(projection), members, providers);
  if (groups.length === 0) return null;

  return (
    <FoldableSection
      environmentId={props.environmentId}
      storageKey="vibeboss:thread-details-team-folded"
      headingId="thread-details-team-heading"
      title={gt`Team`}
      agents={groups.flatMap((group) =>
        group.items.map((item) => ({
          driver: item.subagent.driver,
          instanceId: item.subagent.providerInstanceId,
          name: group.name,
        })),
      )}
      data-thread-team-panel
    >
      <div className="flex flex-col">
        {groups.map((group) => {
          const running = group.items.filter((item) =>
            RUNNING_STATUSES.has(item.subagent.status),
          ).length;
          return (
            <div key={group.key} className="flex flex-col">
              <GroupHeading
                environmentId={props.environmentId}
                driver={group.driver}
                instanceId={group.instanceId}
                name={group.name}
                meta={
                  running > 0
                    ? gt`${{ count: running }} running`
                    : gt({ context: "every delegated task finished" })`All done`
                }
              />
              {group.items.map((item) => {
                const model = modelLabel(providers, item.subagent);
                return (
                  <ThreadDetailsControl
                    key={item.subagent.id}
                    title={item.title}
                    onClick={() =>
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(
                          scopeThreadRef(props.environmentId, item.childThreadId),
                        ),
                      })
                    }
                  >
                    <span aria-hidden className="w-4 shrink-0" />
                    <StatusIcon status={item.subagent.status} />
                    <span className="min-w-0 flex-1 truncate font-normal">
                      {item.title || gt`Subagent`}
                    </span>
                    {model ? (
                      <span className="shrink-0 text-xs text-muted-foreground">{model}</span>
                    ) : null}
                  </ThreadDetailsControl>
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
  for (const message of projection.messages) {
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
  const delegationGroups = groupDelegations(delegationsOf(projection), members, providers);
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
        const leadName = gt({
          context: "the agent the user talks to in a KevinHarness team",
        })`Lead`;
        const leadMaker = lead
          ? { driver: lead.driver, instanceId: lead.instanceId, name: leadName }
          : null;
        const groups: ReadonlyArray<Group<MadeFile>> = [
          {
            key: "lead",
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
              group.items.toReversed().flatMap((item) =>
                filesOf(item.childThreadId).map((file) => ({
                  ...file,
                  maker: {
                    driver: item.subagent.driver,
                    instanceId: item.subagent.providerInstanceId,
                    name: group.name,
                  },
                })),
              ),
            ),
          })),
        ].filter((group) => group.items.length > 0);
        if (groups.length === 0) return null;
        return (
          <DeliverableGroups environmentId={props.environmentId} groups={groups} open={open} />
        );
      }}
    </CollectThreadFiles>
  );
}

function uniqueByPath(files: ReadonlyArray<MadeFile>): ReadonlyArray<MadeFile> {
  const seen = new Set<string>();
  return files.filter((file) => !seen.has(file.path) && seen.add(file.path));
}

/** Drops files that were moved or deleted since the agent made them. */
function DeliverableGroups(props: {
  readonly environmentId: EnvironmentId;
  readonly groups: ReadonlyArray<Group<MadeFile>>;
  readonly open: (file: DeliverableFile) => void;
}) {
  const gt = useGT();
  const paths = [
    ...new Set(props.groups.flatMap((group) => group.items.map((file) => file.path))),
  ].slice(0, FILESYSTEM_METADATA_BATCH_LIMIT);
  const metadata = useEnvironmentQuery(
    filesystemEnvironment.getMetadata({ environmentId: props.environmentId, input: { paths } }),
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
      environmentId={props.environmentId}
      storageKey="vibeboss:thread-details-deliverables-folded"
      headingId="thread-details-deliverables-heading"
      title={gt`Deliverables`}
      agents={groups.flatMap((group) => group.items.flatMap((file) => file.maker ?? []))}
      data-thread-deliverables-panel
    >
      <div className="flex flex-col">
        {groups.map((group) => (
          <div key={group.key} className="flex flex-col">
            <GroupHeading
              environmentId={props.environmentId}
              driver={group.driver}
              instanceId={group.instanceId}
              name={group.name}
            />
            {group.items.map((file) => {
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
            })}
          </div>
        ))}
      </div>
    </FoldableSection>
  );
}
