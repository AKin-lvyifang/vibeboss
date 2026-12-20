import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AgentSessionSource,
  AuthOrchestrationOperateScope,
  CommandId,
  ProviderDriverKind,
  withProviderUsageAccess,
  type AgentSessionProjectCandidate,
  type EnvironmentId,
  type ProjectId,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { ChevronRightIcon, FolderSearchIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { cn, newProjectId } from "../../lib/utils";
import { agentSessionImport, agentSessionScan } from "../../state/agentSessions";
import { readProjects, useProjects } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { formatEnvironmentQueryError } from "../../state/query";
import { projectEnvironment } from "../../state/projects";
import { environmentProvidersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTime } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  groupOnboardingProjects,
  isNewOnboardingProject,
  onboardingProjectKey,
  partitionOnboardingProjects,
  resolveOnboardingProjectId,
  splitOnboardingProjectPath,
  type OnboardingProjectGroup,
} from "./VibeBossProjectImport.logic";

const SCAN_LIMIT_MESSAGE = msg(
  "Scan limit reached. Some projects or conversations may be missing.",
);
const IMPORT_PERMISSION_MESSAGE = msg("This connection cannot import projects or thread history.");

type ImportCandidate = AgentSessionProjectCandidate & {
  readonly environmentId: EnvironmentId;
  readonly key: string;
};

/**
 * Settings › Projects: finds the folders an agent worked in from its session history, then
 * creates those projects and imports their threads. Moved here from the old first-run page.
 */
export function VibeBossProjectImportButton({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!importing) setOpen(next);
      }}
    >
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <FolderSearchIcon />
        <T context="verb, opens the project importer">Import</T>
      </Button>
      {open ? (
        <ProjectImportDialog
          environmentId={environmentId}
          importing={importing}
          setImporting={setImporting}
          onDone={() => setOpen(false)}
        />
      ) : null}
    </Dialog>
  );
}

function ProjectImportDialog({
  environmentId,
  importing,
  setImporting,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly importing: boolean;
  readonly setImporting: (value: boolean) => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { label: sourcesLabel, count: sourceCount } = useImportSourcesLabel(environmentId);
  const [scanRequested, setScanRequested] = useState(false);
  const scan = useProjectScan(scanRequested ? environmentId : null);
  const projectImport = useProjectImport({
    environmentId,
    scan,
    setImporting,
    onDone,
  });
  const { candidates, selected, canWrite, visibleImportError } = projectImport;
  const newCount = selected.filter(projectImport.isNew).length;

  return (
    <DialogPopup className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          <T>Import projects and their threads</T>
        </DialogTitle>
        <DialogDescription>
          {sourceCount === 0 ? (
            <T>Turn on Claude Code or Codex first. KevinHarness reads their session history.</T>
          ) : (
            <T>
              KevinHarness can read your <Var>{sourcesLabel}</Var> session history to find the
              folders you worked in, and their git remotes.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {!scanRequested ? (
          <FindProjects
            environmentId={environmentId}
            disabled={sourceCount === 0}
            onFind={() => setScanRequested(true)}
          />
        ) : scan.isPending && candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            <T>
              Looking for projects in your <Var>{sourcesLabel}</Var> history…
            </T>
          </p>
        ) : scan.error !== null && candidates.length === 0 ? (
          <div role="alert" className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">
              {gt`Could not check projects. ${{ error: scan.error }}`}
            </span>
            <Button variant="ghost" size="sm" onClick={scan.refresh}>
              <T>Retry</T>
            </Button>
          </div>
        ) : candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            {scan.data?.truncated ? m(SCAN_LIMIT_MESSAGE) : gt`No projects found in your history.`}
          </p>
        ) : (
          <CandidatePicker projectImport={projectImport} disabled={importing || !canWrite} />
        )}
        {scan.data?.truncated && candidates.length > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground" role="status">
            {m(SCAN_LIMIT_MESSAGE)}
          </p>
        ) : null}
        {visibleImportError ? (
          <p className="mt-2 text-sm text-destructive">{m(visibleImportError)}</p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button
          disabled={!scanRequested || importing || selected.length === 0 || !canWrite}
          onClick={() => void projectImport.runImport(selected)}
        >
          {importing
            ? gt`Importing…`
            : newCount > 0
              ? gt`${plural(
                  { count: newCount },
                  {
                    one: part`Import ${{ count: newCount }} project`,
                    other: part`Import ${{ count: newCount }} projects`,
                  },
                )}`
              : gt`Import threads`}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

const isImportSource = (driver: string): driver is AgentSessionSource =>
  (AgentSessionSource.literals as ReadonlyArray<string>).includes(driver);

function FindProjects({
  environmentId,
  disabled,
  onFind,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onFind: () => void;
}) {
  const gt = useGT();
  const providers = useAtomValue(environmentProvidersIgnoringCheckedAtAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [includeUsage, setIncludeUsage] = useState(true);
  const usageCheckboxId = `import-usage-access-${environmentId}`;
  const find = async () => {
    onFind();
    if (!includeUsage || !serverConfig) return;
    const results: ReadonlyArray<AtomCommandResult<unknown, unknown>> = await Promise.all(
      (providers ?? []).flatMap((provider) => {
        if (!provider.enabled || !isImportSource(provider.driver)) return [];
        const instance = serverConfig.settings.providerInstances[provider.instanceId];
        if (instance?.usageAccess !== undefined) return [];
        return [
          persistProviderInstance({
            operation: "upsert",
            instanceId: provider.instanceId,
            instance: withProviderUsageAccess(instance, provider.driver, "allowed"),
          }),
        ];
      }),
    );
    // Discovery goes ahead either way; Usage asks again for any agent that did not save.
    if (results.some((result) => result._tag === "Failure" && !isAtomCommandInterrupted(result))) {
      toastManager.add({ type: "error", title: gt`Could not save usage access` });
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <label htmlFor={usageCheckboxId} className="flex items-center gap-3 text-xs">
        <Checkbox
          id={usageCheckboxId}
          checked={includeUsage}
          disabled={disabled}
          onCheckedChange={(checked) => setIncludeUsage(Boolean(checked))}
        />
        <span className="text-muted-foreground">
          <T>
            Also show my usage stats from these agents, which can read their sign-in to check limits
          </T>
        </span>
      </label>
      <div>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => void find()}>
          <FolderSearchIcon />
          <T>Find my projects</T>
        </Button>
      </div>
    </div>
  );
}

const scanAtom = (environmentId: EnvironmentId) => agentSessionScan({ environmentId, input: {} });
const projectScansAtom = environmentAtomList("web-project-scans", scanAtom);

// Agent history is read only once the user asks, so a null computer reads nothing.
function useProjectScan(environmentId: EnvironmentId | null) {
  const resolve = useMessages();
  const registry = useContext(RegistryContext);
  const ids = environmentId === null ? [] : [environmentId];
  const result = useAtomValue(projectScansAtom(environmentIdsKey(ids)))[0];
  return {
    data: result === undefined ? null : AsyncResult.getOrElse(result, () => null),
    error: result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause, resolve) : null,
    isPending: result !== undefined && (result.waiting || result._tag === "Initial"),
    refresh: () => {
      if (environmentId !== null) registry.refresh(scanAtom(environmentId));
    },
  };
}

type ProjectScan = ReturnType<typeof useProjectScan>;

interface ImportSelection {
  // Projects listed when the selection changed; projects found later get the defaults.
  readonly knownKeys: ReadonlyArray<string>;
  readonly keys: ReadonlyArray<string>;
  // Unchecking everything also leaves out projects found later, until something is checked again.
  readonly optedOut: boolean;
}

// Creates the selected projects, then imports each one's agent history. Keeps retry state so a
// second Import resumes instead of recreating projects.
function useProjectImport({
  environmentId,
  scan,
  setImporting,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly scan: ProjectScan;
  readonly setImporting: (value: boolean) => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const canWrite = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importThreads = useAtomCommand(agentSessionImport, { reportFailure: false });
  const [selection, setSelection] = useState<ImportSelection | null>(null);
  const importedThreadsRef = useRef(new Map<string, number>());
  const importedProjectsRef = useRef(new Map<string, ScopedProjectRef>());
  const projectAttemptsRef = useRef(
    new Map<string, { readonly projectId: ProjectId; readonly commandId: CommandId }>(),
  );
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks unmount so an import still running drops its results
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const { available: candidates, recent: recentActive } = partitionOnboardingProjects(
    (scan.data?.candidates ?? []).map((candidate) => ({
      ...candidate,
      environmentId,
      key: onboardingProjectKey(environmentId, candidate.path),
    })),
  );
  // Projects already in VibeBoss stay listed, but their history is imported again only if picked.
  const isNewProject = isNewOnboardingProject(useProjects());
  const isNew = (candidate: ImportCandidate) => isNewProject(candidate.environmentId, candidate);
  const recent = recentActive.filter(isNew);
  const recentKeys = new Set(recent.map((candidate) => candidate.key));
  const knownKeys = new Set(selection?.knownKeys);
  const pickedKeys = new Set(selection?.keys);
  const selected = selection?.optedOut
    ? []
    : candidates.filter((candidate) =>
        knownKeys.has(candidate.key)
          ? pickedKeys.has(candidate.key)
          : recentKeys.has(candidate.key),
      );
  const selectedKeys = new Set(selected.map((candidate) => candidate.key));
  const setSelectedKeys = (keys: ReadonlySet<string>, { optedOut = false } = {}) =>
    setSelection({
      knownKeys: candidates.map((candidate) => candidate.key),
      keys: [...keys],
      optedOut,
    });
  const visibleImportError = canWrite ? null : IMPORT_PERMISSION_MESSAGE;

  const runImport = async (picked: ReadonlyArray<ImportCandidate>) => {
    const hasAccess = () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
    if (!hasAccess() || picked.length === 0) return;
    setImporting(true);
    let skippedThreadCount = 0;
    let finishedCount = 0;
    let refresh = false;
    for (const candidate of picked) {
      if (!mountedRef.current || !hasAccess()) break;
      if (importedProjectsRef.current.has(candidate.key)) {
        finishedCount += 1;
        continue;
      }
      let projectId = resolveOnboardingProjectId(readProjects(), environmentId, candidate);
      if (projectId === null) {
        let attempt = projectAttemptsRef.current.get(candidate.key);
        if (attempt === undefined) {
          const nextProjectId = newProjectId();
          attempt = {
            projectId: nextProjectId,
            commandId: CommandId.make(`onboarding:project:create:${nextProjectId}`),
          };
          projectAttemptsRef.current.set(candidate.key, attempt);
        }
        projectId = attempt.projectId;
        const created = await createProject({
          environmentId,
          input: {
            projectId,
            commandId: attempt.commandId,
            title: candidate.title,
            workspaceRoot: candidate.path,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (created._tag !== "Success") {
          if (!isAtomCommandInterrupted(created)) {
            projectAttemptsRef.current.delete(candidate.key);
            refresh = true;
          }
          continue;
        }
      }
      const imported = await importThreads({
        environmentId,
        input: { projectId, expectedWorkspaceRoot: candidate.path },
      });
      if (imported._tag === "Success") {
        importedThreadsRef.current.set(
          candidate.key,
          (importedThreadsRef.current.get(candidate.key) ?? 0) + imported.value.importedCount,
        );
        skippedThreadCount += imported.value.skippedCount;
        if (imported.value.skippedCount === 0) {
          finishedCount += 1;
          importedProjectsRef.current.set(candidate.key, scopeProjectRef(environmentId, projectId));
        }
      } else if (!isAtomCommandInterrupted(imported)) {
        projectAttemptsRef.current.delete(candidate.key);
        refresh = true;
      }
    }
    if (!mountedRef.current) return;
    setImporting(false);
    if (refresh) scan.refresh();
    const importedThreadCount = picked.reduce(
      (total, candidate) => total + (importedThreadsRef.current.get(candidate.key) ?? 0),
      0,
    );
    if (finishedCount < picked.length) {
      toastManager.add({
        type: "warning",
        title: gt`Some history was not imported`,
        description:
          skippedThreadCount > 0
            ? gt`${plural(
                { count: skippedThreadCount },
                {
                  one: part`${{ count: skippedThreadCount }} thread could not be imported.`,
                  other: part`${{ count: skippedThreadCount }} threads could not be imported.`,
                },
              )}`
            : gt`Could not import thread history.`,
        timeout: 0,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`${plural(
        { count: importedThreadCount },
        {
          one: part`Imported ${{ count: importedThreadCount }} thread`,
          other: part`Imported ${{ count: importedThreadCount }} threads`,
        },
      )}`,
    });
    onDone();
  };

  return {
    canWrite,
    candidates,
    isNew,
    recent,
    selected,
    selectedKeys,
    setSelectedKeys,
    visibleImportError,
    runImport,
  };
}

function CandidatePicker({
  projectImport,
  disabled,
}: {
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const { candidates, selected, selectedKeys, setSelectedKeys } = projectImport;
  const allKeys = candidates.map((candidate) => candidate.key);
  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span role="status">
          {gt`${plural(
            { selected: selected.length },
            {
              one: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
              other: part`${{ selected: selected.length }} of ${{ total: candidates.length }} selected`,
            },
          )}`}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            disabled={selected.length === candidates.length}
            onClick={() => setSelectedKeys(new Set(allKeys))}
          >
            <T>Select all</T>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={selected.length === 0}
            onClick={() => setSelectedKeys(new Set(), { optedOut: true })}
          >
            <T>Select none</T>
          </Button>
        </div>
      </div>
      <div className="-mx-1.5 mt-1 space-y-0.5">
        <ImportCandidateList
          candidates={candidates}
          selectedKeys={selectedKeys}
          onSelectionChange={setSelectedKeys}
        />
      </div>
    </fieldset>
  );
}

function ImportCandidateList({
  candidates,
  selectedKeys,
  onSelectionChange,
}: {
  readonly candidates: ReadonlyArray<ImportCandidate>;
  readonly selectedKeys: ReadonlySet<string>;
  readonly onSelectionChange: (next: ReadonlySet<string>) => void;
}) {
  const gt = useGT();
  const { repositories, other } = groupOnboardingProjects(candidates);
  const setKeys = (keys: ReadonlyArray<string>, checked: boolean) => {
    const next = new Set(selectedKeys);
    for (const key of keys) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    onSelectionChange(next);
  };
  const otherSelected = other.filter((candidate) => selectedKeys.has(candidate.key)).length;
  return (
    <>
      {repositories.map((group) => (
        <ImportRepositoryGroup
          key={group.key}
          group={group}
          selectedKeys={selectedKeys}
          onToggle={setKeys}
        />
      ))}
      {other.length > 0 ? (
        <Collapsible>
          <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
            <Checkbox
              checked={otherSelected === other.length}
              indeterminate={otherSelected > 0 && otherSelected < other.length}
              onCheckedChange={(checked) =>
                setKeys(
                  other.map((candidate) => candidate.key),
                  checked === true,
                )
              }
            />
            <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left">
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
              <span className="truncate text-sm text-muted-foreground">
                <T>Other folders</T>
              </span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                {gt`${plural(
                  { count: other.length },
                  {
                    one: part`${{ count: other.length }} folder`,
                    other: part`${{ count: other.length }} folders`,
                  },
                )}`}
              </span>
            </CollapsibleTrigger>
          </div>
          <CollapsiblePanel>
            {other.map((candidate) => (
              <ImportCandidateRow
                key={candidate.key}
                candidate={candidate}
                path={candidate.path}
                nested
                checked={selectedKeys.has(candidate.key)}
                onCheckedChange={(checked) => setKeys([candidate.key], checked)}
              />
            ))}
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </>
  );
}

function ImportRepositoryGroup({
  group,
  selectedKeys,
  onToggle,
}: {
  readonly group: OnboardingProjectGroup<ImportCandidate>;
  readonly selectedKeys: ReadonlySet<string>;
  readonly onToggle: (keys: ReadonlyArray<string>, checked: boolean) => void;
}) {
  const keys = group.candidates.map((candidate) => candidate.key);
  const selectedCount = keys.filter((key) => selectedKeys.has(key)).length;
  const only = group.candidates[0];
  if (group.candidates.length === 1 && only !== undefined) {
    return (
      <ImportCandidateRow
        candidate={only}
        label={group.label}
        path={only.path}
        checked={selectedKeys.has(only.key)}
        onCheckedChange={(checked) => onToggle([only.key], checked)}
      />
    );
  }
  return (
    <Collapsible defaultOpen>
      <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40">
        <Checkbox
          checked={selectedCount === keys.length}
          indeterminate={selectedCount > 0 && selectedCount < keys.length}
          onCheckedChange={(checked) => onToggle(keys, checked === true)}
        />
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
          <span className="truncate text-sm font-medium">{group.label}</span>
          <ImportRowMeta
            sources={[...new Set(group.candidates.flatMap((candidate) => candidate.sources))]}
            threadCount={group.threadCount}
            lastActiveAt={group.lastActiveAt}
          />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        {group.candidates.map((candidate) => (
          <ImportCandidateRow
            key={candidate.key}
            candidate={candidate}
            path={candidate.path}
            nested
            checked={selectedKeys.has(candidate.key)}
            onCheckedChange={(checked) => onToggle([candidate.key], checked)}
          />
        ))}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ImportCandidateRow({
  candidate,
  label,
  path,
  nested = false,
  checked,
  onCheckedChange,
}: {
  readonly candidate: ImportCandidate;
  readonly label?: string;
  readonly path?: string;
  readonly nested?: boolean;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const split = path === undefined ? null : splitOnboardingProjectPath(path);
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/40 has-disabled:cursor-default",
        nested && "pl-8",
      )}
    >
      <Checkbox checked={checked} onCheckedChange={(value) => onCheckedChange(value === true)} />
      <SharedTooltipTrigger
        render={<span className="flex min-w-0 flex-1 items-baseline gap-2 truncate" />}
        label={candidate.path}
        variant="path"
      >
        {label !== undefined ? <span className="truncate text-sm font-medium">{label}</span> : null}
        {split !== null ? (
          <span
            className={cn(
              "flex min-w-0 items-baseline font-mono",
              label === undefined ? "text-xs" : "text-2xs text-muted-foreground",
            )}
          >
            {split.parent.length > 0 ? <span className="truncate">{split.parent}</span> : null}
            <span className="max-w-full shrink-0 truncate">{split.name}</span>
          </span>
        ) : null}
      </SharedTooltipTrigger>
      <ImportRowMeta
        sources={nested ? null : candidate.sources}
        threadCount={candidate.threadCount}
        lastActiveAt={candidate.lastActiveAt}
      />
    </label>
  );
}

const IMPORT_SOURCE_NAMES: Record<AgentSessionSource, string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  pi: "Pi",
};

// The scan reads only agents that are turned on, so name only those.
function useImportSourcesLabel(environmentId: EnvironmentId) {
  const providers = useAtomValue(environmentProvidersIgnoringCheckedAtAtom(environmentId));
  const sources = AgentSessionSource.literals.filter((source) =>
    providers?.some((provider) => provider.enabled && provider.driver === source),
  );
  return {
    count: sources.length,
    label: new Intl.ListFormat(useLocale(), { type: "conjunction" }).format(
      sources.map((source) => IMPORT_SOURCE_NAMES[source]),
    ),
  };
}

function ImportRowMeta({
  sources,
  threadCount,
  lastActiveAt,
}: {
  readonly sources: ReadonlyArray<AgentSessionSource> | null;
  readonly threadCount: number;
  readonly lastActiveAt: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const relative =
    lastActiveAt === null ? null : formatRelativeTime(lastActiveAt, undefined, messages);
  const age =
    relative === null
      ? ""
      : relative.suffix === null
        ? gt({ context: "relative time" })`now`
        : relative.value;
  return (
    <span className="ml-auto grid shrink-0 grid-cols-[1rem_1rem_1rem_2.5rem_2.25rem] items-center gap-x-1 text-xs text-muted-foreground tabular-nums">
      {AgentSessionSource.literals.map((source) => (
        <span key={source} className="flex size-4 items-center justify-center">
          {sources?.includes(source) ? (
            <span role="img" aria-label={IMPORT_SOURCE_NAMES[source]}>
              <ProviderInstanceIcon
                driverKind={ProviderDriverKind.make(source)}
                displayName={IMPORT_SOURCE_NAMES[source]}
                iconClassName="size-3"
              />
            </span>
          ) : null}
        </span>
      ))}
      <span className="text-right">{threadCount}</span>
      <span className="text-right whitespace-nowrap">{age}</span>
    </span>
  );
}
