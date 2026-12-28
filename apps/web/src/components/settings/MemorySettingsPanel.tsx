import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { VibeBossConfig } from "@t3tools/contracts/vibeboss";
import type { VibeBossMemoryFile } from "@t3tools/contracts/vibebossMemory";
import { isTasteScene } from "@t3tools/contracts/vibebossTaste";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  BookMarkedIcon,
  BrainIcon,
  ChevronRightIcon,
  CircleArrowUpIcon,
  FolderIcon,
  LibraryIcon,
  MoonIcon,
  PaletteIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { textGeneratorDisplayName } from "../../textGenerators";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Alert, AlertAction, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  MemoryApiFields,
  PersonalMemoryCard,
  PersonalMemoryHistoryAside,
  PersonalMemoryTidied,
  usePersonalMemoryApiReady,
  usePersonalMemoryState,
} from "../vibeboss/PersonalMemoryCard";
import {
  EmptyMemory,
  KIND_ICON,
  MemoryDocument,
  useKindLabel,
  useTimestamp,
} from "../vibeboss/ProjectMemoryPanel";
import {
  followScene,
  TasteEntryAsideById,
  TasteMemoryList,
  TasteNewAside,
  useSupersededTasteList,
  useTasteList,
  type TasteFilter,
} from "../vibeboss/TasteMemoryPane";
import { useRulesConfig } from "../vibeboss/useRulesConfig";
import { VibeBossAside } from "../vibeboss/VibeBossShared";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { KnowledgeOverviewRow } from "./VibeBossKnowledgeOverviewRow";
import { MemoryModelRows, useMemoryModelLabel } from "./VibeBossMemoryModelSettings";
import { JudgeModelSettings, useJudgeModelLabel } from "./VibeBossTasteSettings";

export const MEMORY_TABS = ["overview", "personal", "taste", "project"] as const;
export type MemoryTab = (typeof MEMORY_TABS)[number];

type Aside =
  | { readonly kind: "memory-model" }
  | { readonly kind: "judge-model" }
  | { readonly kind: "personal-model" }
  | { readonly kind: "personal-history"; readonly highlight?: string }
  | { readonly kind: "taste"; readonly id: string }
  | { readonly kind: "taste-new" }
  | {
      readonly kind: "project-file";
      readonly projectId: ProjectId;
      readonly projectTitle: string;
      readonly path: string;
    };

/** VibeBoss: personal, taste and project memory with the models they use, in one place. */
export function MemorySettingsPanel(props: {
  readonly tab: MemoryTab | undefined;
  readonly entry: string | undefined;
  /** The entry was just saved from a memory card; the list marks it. */
  readonly fresh?: boolean;
}) {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment" ? (
          gt`Reconnect ${{ label: scope.label }} to change its settings.`
        ) : (
          <T>Connect an environment first.</T>
        )}
      </p>
    );
  }
  return <MemoryPage environmentId={environment.environmentId} {...props} />;
}

function MemoryPage(props: {
  readonly environmentId: EnvironmentId;
  readonly tab: MemoryTab | undefined;
  readonly entry: string | undefined;
  /** The entry was just saved from a memory card; the list marks it. */
  readonly fresh?: boolean;
}) {
  const gt = useGT();
  // A search result lands on a row of the overview.
  const hash = useLocation({ select: (location) => location.hash });
  const [tab, setTab] = useState<MemoryTab>(
    hash !== "" ? "overview" : (props.tab ?? (props.entry ? "taste" : "overview")),
  );
  // An entry with the personal tab is a version in its history, opened from a memory card.
  const [aside, setAside] = useState<Aside | null>(
    props.entry
      ? props.tab === "personal"
        ? { kind: "personal-history", highlight: props.entry }
        : { kind: "taste", id: props.entry }
      : null,
  );
  const [tasteFilter, setTasteFilter] = useState<TasteFilter>("all");
  // Every search result is a row of the overview: a new one shows it from any tab.
  const [seenHash, setSeenHash] = useState(hash);
  if (hash !== seenHash) {
    setSeenHash(hash);
    if (hash !== "") {
      setTab("overview");
      setAside(null);
    }
  }
  const { environmentId } = props;
  const readOnly = !useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // The rules config of the environment on screen: personal memory is read from and saved there.
  const rules = useRulesConfig(environmentId, "memory");
  const projects = useMemoryProjects(environmentId);
  const [fileCounts, setFileCounts] = useState<ReadonlyMap<ProjectId, number>>(new Map());

  const switchTab = (next: MemoryTab) => {
    setTab(next);
    setAside(null);
  };

  const close = () => setAside(null);
  const tasteEntries = useTasteList(environmentId).data?.entries;
  const retiredEntries = useSupersededTasteList(environmentId).data?.entries;
  // An entry opened from a thread may be gone by now; the list is enough then.
  const missingEntry =
    aside?.kind === "taste" &&
    tasteEntries !== undefined &&
    retiredEntries !== undefined &&
    ![...tasteEntries, ...retiredEntries].some((entry) => entry.id === aside.id);
  const asideContent =
    aside === null || missingEntry ? null : aside.kind === "memory-model" ? (
      <VibeBossAside title={<T>Memory model</T>} onClose={close}>
        <SettingsSection title={gt`Memory model`} hideTitle>
          <MemoryModelRows searchable={false} />
        </SettingsSection>
      </VibeBossAside>
    ) : aside.kind === "judge-model" ? (
      <VibeBossAside title={<T>Judge model</T>} onClose={close}>
        <JudgeModelSettings
          key={`judge-model:${environmentId}`}
          environmentId={environmentId}
          readOnly={readOnly}
          searchable={false}
          hideTitle
          suggestSystemOne
        />
      </VibeBossAside>
    ) : aside.kind === "personal-model" ? (
      <PersonalModelAside rules={rules} onClose={close} />
    ) : aside.kind === "personal-history" ? (
      <PersonalHistoryAside
        rules={rules}
        onClose={close}
        {...(aside.highlight === undefined ? {} : { highlight: aside.highlight })}
      />
    ) : aside.kind === "taste" ? (
      <TasteEntryAsideById
        environmentId={environmentId}
        id={aside.id}
        onClose={close}
        onSaved={(scene) => setTasteFilter(followScene(tasteFilter, scene))}
        onOpen={(id) => setAside({ kind: "taste", id })}
      />
    ) : aside.kind === "taste-new" ? (
      <TasteNewAside
        environmentId={environmentId}
        scene={isTasteScene(tasteFilter) ? tasteFilter : null}
        onClose={close}
        onCreated={(id, scene) => {
          // A new entry is never being rewritten, so any narrowed list moves to its category.
          if (tasteFilter !== "all") setTasteFilter(scene);
          setAside({ kind: "taste", id });
        }}
      />
    ) : (
      <ProjectFileAside
        key={`${aside.projectId}:${aside.path}`}
        environmentId={environmentId}
        projectId={aside.projectId}
        projectTitle={aside.projectTitle}
        path={aside.path}
        onClose={close}
      />
    );

  return (
    <div className="relative flex min-h-0 flex-1">
      {/* Read here, not in a tab, so each project's memory is read once while the page is open
          and every tab shares it; a tidy or an edit refreshes the project it changed. */}
      {projects.map((project) => (
        <ProjectFileCount
          key={project.id}
          environmentId={environmentId}
          projectId={project.id}
          onCount={(count) =>
            setFileCounts((current) =>
              current.get(project.id) === count ? current : new Map(current).set(project.id, count),
            )
          }
        />
      ))}
      <SettingsPageContainer>
        <ToggleGroup
          variant="segmented"
          className="self-start"
          value={[tab]}
          onValueChange={(next) => {
            const value = MEMORY_TABS.find((item) => item === next[0]);
            if (value) switchTab(value);
          }}
          aria-label={gt({ context: "settings page about agent memory, not RAM" })`Memory`}
        >
          <Toggle value="overview" size="segmented" variant="segmented">
            <T context="memory settings tab">Overview</T>
          </Toggle>
          <Toggle value="personal" size="segmented" variant="segmented">
            <T>Personal memory</T>
          </Toggle>
          <Toggle value="taste" size="segmented" variant="segmented">
            <T>Pitfall memory</T>
          </Toggle>
          <Toggle value="project" size="segmented" variant="segmented">
            <T>Project memory</T>
          </Toggle>
        </ToggleGroup>
        {tab === "overview" ? (
          <OverviewTab
            rules={rules}
            fileCounts={fileCounts}
            environmentId={environmentId}
            readOnly={readOnly}
            onOpenTab={switchTab}
            onOpenAside={setAside}
          />
        ) : tab === "personal" ? (
          <PersonalTab
            rules={rules}
            historyOpen={aside?.kind === "personal-history"}
            onOpenAside={setAside}
          />
        ) : tab === "taste" ? (
          <TasteTab
            environmentId={environmentId}
            aside={aside}
            filter={tasteFilter}
            onFilterChange={setTasteFilter}
            onOpenAside={setAside}
            {...(props.fresh === true && props.entry !== undefined ? { freshId: props.entry } : {})}
          />
        ) : (
          <ProjectTab environmentId={environmentId} aside={aside} onOpenAside={setAside} />
        )}
      </SettingsPageContainer>
      {asideContent ? (
        <aside className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background md:static md:w-96 md:shrink-0 md:border-l">
          {asideContent}
        </aside>
      ) : null}
    </div>
  );
}

/** A model a kind of memory uses, as "purpose · model"; opens it in the side panel. */
function ModelChip(props: {
  readonly icon: ReactNode;
  readonly purpose: ReactNode;
  readonly model: string;
  readonly onClick: () => void;
  /** Nothing better than the fallback is set up: invite an upgrade. */
  readonly upgrade?: boolean;
}) {
  const gt = useGT();
  return (
    <Button size="xs" variant="outline" onClick={props.onClick}>
      {props.icon}
      <span className="max-w-72 truncate">
        {props.purpose} · {props.model}
      </span>
      {props.upgrade ? (
        <CircleArrowUpIcon className="text-info" aria-label={gt`Upgrade`} />
      ) : (
        <ChevronRightIcon />
      )}
    </Button>
  );
}

/** The same in the overview table, quieter beside the row's name. */
function ModelBadge(props: {
  readonly purpose: ReactNode;
  readonly model: string;
  readonly onClick: () => void;
}) {
  return (
    <Badge variant="muted" render={<button type="button" onClick={props.onClick} />}>
      <span className="max-w-64 truncate">
        {props.purpose} · {props.model}
      </span>
    </Badge>
  );
}

const TidyPurpose = () => <T context="what a model is used for: tidying memory">Tidy</T>;
const LearnPurpose = () => <T context="what a model is used for: learning taste memory">Learn</T>;
const PickPurpose = () => <T context="what a model is used for: picking taste memory">Pick</T>;

/** The bar above a tab's content: what it uses, and its switches. */
function ConfigBar(props: { readonly children: ReactNode; readonly end?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-3 py-2">
      {props.children}
      {props.end ? (
        <div className="ms-auto flex flex-wrap items-center gap-x-4 gap-y-2">{props.end}</div>
      ) : null}
    </div>
  );
}

function LabeledSwitch(props: {
  readonly id: string;
  readonly label: ReactNode;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Switch
        id={props.id}
        checked={props.checked}
        disabled={props.disabled === true}
        onCheckedChange={(checked) => props.onCheckedChange(Boolean(checked))}
      />
    </div>
  );
}

function usePersonalModelLabel(environmentId: EnvironmentId, config: VibeBossConfig | null) {
  const gt = useGT();
  const messages = useMessages();
  const generators = useEnvironmentSettings(environmentId, (settings) => settings.textGenerators);
  const api = config?.memoryApi;
  if (api === undefined || api.model === "") return gt`Not set`;
  const generator = generators[api.generatorId as ProviderInstanceId];
  return generator ? `${textGeneratorDisplayName(generator, messages)} · ${api.model}` : api.model;
}

function useTasteSwitch(environmentId: EnvironmentId) {
  const enabled = useEnvironmentSettings(environmentId, (settings) => settings.tasteMemoryEnabled);
  const update = useUpdateEnvironmentSettings(environmentId);
  return {
    enabled: enabled === true,
    set: (tasteMemoryEnabled: boolean) => update({ tasteMemoryEnabled }),
  };
}

type RulesConfig = ReturnType<typeof useRulesConfig>;

function OverviewTab(props: {
  readonly rules: RulesConfig;
  /** Memory files by project, once each project's memory has loaded. */
  readonly fileCounts: ReadonlyMap<ProjectId, number>;
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
  readonly onOpenTab: (tab: MemoryTab) => void;
  readonly onOpenAside: (aside: Aside) => void;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { rules } = props;
  const personalState = usePersonalMemoryState(props.environmentId);
  const memoryModel = useMemoryModelLabel();
  const judgeModel = useJudgeModelLabel(props.environmentId);
  const personalModel = usePersonalModelLabel(props.environmentId, rules.config);
  const taste = useTasteSwitch(props.environmentId);
  const entries = useTasteList(props.environmentId).data?.entries ?? [];
  const projects = useMemoryProjects(props.environmentId);
  const { fileCounts } = props;
  const personalText = rules.config?.sharedRules ?? "";
  const effective = entries.filter((entry) => entry.scene !== null && entry.status === "ok");
  const rewriting = entries.filter((entry) => entry.scene !== null && entry.status === "rewriting");
  const unclassified = entries.filter((entry) => entry.scene === null);
  const files = projects.reduce((sum, project) => sum + (fileCounts.get(project.id) ?? 0), 0);
  const countedAll = projects.every((project) => fileCounts.has(project.id));
  const tasteStatus = taste.enabled
    ? [
        gt`${{ count: entries.length }} entries`,
        // Always beside a count, even 0: how many work is the point of the line.
        entries.length > 0
          ? gt({ context: "in a summary: how many taste memories work" })`${{
              count: effective.length,
            }} effective`
          : null,
        rewriting.length > 0
          ? gt({ context: "in a summary: how many taste memories are being rewritten" })`${{
              count: rewriting.length,
            }} rewriting`
          : null,
        unclassified.length > 0
          ? gt({ context: "in a summary: how many taste memories have no category" })`${{
              count: unclassified.length,
            }} unclassified`
          : null,
      ]
        .filter((part) => part !== null)
        .join(" · ")
    : gt({ context: "taste memory is turned off" })`Off`;

  const view = (tab: MemoryTab) => (
    <Button size="xs" variant="ghost" onClick={() => props.onOpenTab(tab)}>
      <T>View</T>
      <ChevronRightIcon />
    </Button>
  );
  const name = (icon: ReactNode, label: ReactNode, status: ReactNode) => (
    <span className="flex min-w-0 items-center gap-2">
      {icon}
      <span className="shrink-0">{label}</span>
      <span className="truncate font-normal text-muted-foreground text-xs tabular-nums">
        {status}
      </span>
    </span>
  );
  const controls = (children: ReactNode) => (
    <div className="flex flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
      {children}
    </div>
  );
  const purpose = (children: ReactNode) => (
    <Badge variant="info" size="sm">
      {children}
    </Badge>
  );

  return (
    <>
      <SettingsSection title={gt`All memory`}>
        <SettingsRow
          {...setting("personal-memory")}
          title={name(
            <UserRoundIcon className="size-4 text-muted-foreground" />,
            <T>Personal memory</T>,
            personalText.trim() === "" ? (
              <T>No personal memory yet</T>
            ) : (
              <>
                {gt`${{ count: personalText.length }} characters`} ·{" "}
                <PersonalMemoryTidied lastTidyAt={personalState.data?.lastTidyAt} />
              </>
            ),
          )}
          control={controls(
            <>
              <ModelBadge
                purpose={<TidyPurpose />}
                model={personalModel}
                onClick={() => props.onOpenAside({ kind: "personal-model" })}
              />
              {view("personal")}
            </>,
          )}
        />
        <SettingsRow
          {...setting("taste-memory")}
          title={name(
            <PaletteIcon className="size-4 text-muted-foreground" />,
            <T>Pitfall memory</T>,
            tasteStatus,
          )}
          control={controls(
            <>
              <ModelBadge
                purpose={<LearnPurpose />}
                model={memoryModel}
                onClick={() => props.onOpenAside({ kind: "memory-model" })}
              />
              <ModelBadge
                purpose={<PickPurpose />}
                model={judgeModel}
                onClick={() => props.onOpenAside({ kind: "judge-model" })}
              />
              <Switch
                checked={taste.enabled}
                disabled={props.readOnly}
                onCheckedChange={(checked) => taste.set(Boolean(checked))}
                aria-label={gt`Pitfall memory`}
              />
              {view("taste")}
            </>,
          )}
        />
        <SettingsRow
          {...setting("project-memory")}
          title={name(
            <LibraryIcon className="size-4 text-muted-foreground" />,
            <T>Project memory</T>,
            countedAll
              ? `${gt`${{ count: projects.length }} projects`} · ${gt`${{ count: files }} files`}`
              : gt`${{ count: projects.length }} projects`,
          )}
          control={controls(
            <>
              <ModelBadge
                purpose={<TidyPurpose />}
                model={memoryModel}
                onClick={() => props.onOpenAside({ kind: "memory-model" })}
              />
              {view("project")}
            </>,
          )}
        />
        <KnowledgeOverviewRow
          environmentId={props.environmentId}
          readOnly={props.readOnly}
          name={(label, status) =>
            name(<BookMarkedIcon className="size-4 text-muted-foreground" />, label, status)
          }
          controls={controls}
          modelBadge={
            <ModelBadge
              purpose={<TidyPurpose />}
              model={memoryModel}
              onClick={() => props.onOpenAside({ kind: "memory-model" })}
            />
          }
        />
      </SettingsSection>
      <SettingsSection
        id="memory"
        title={gt`Memory model`}
        titleAction={
          <span className="ms-1 flex flex-wrap items-center gap-1">
            {purpose(<T>Project memory</T>)}
            {purpose(<T>Pitfall memory learning</T>)}
            {purpose(<T>Workflow chart</T>)}
            {purpose(<T>Knowledge organizing</T>)}
          </span>
        }
      >
        <MemoryModelRows />
      </SettingsSection>
      <JudgeModelSettings
        key={`judge-model:${props.environmentId}`}
        environmentId={props.environmentId}
        readOnly={props.readOnly}
        titleAction={<span className="ms-1">{purpose(<T>Pitfall memory picking</T>)}</span>}
      />
      <SettingsSection title={gt`Personal memory`}>
        <PersonalMemorySettingRows rules={rules} />
      </SettingsSection>
    </>
  );
}

/** Reports how many memory files a project has, once its memory loads. */
function ProjectFileCount(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onCount: (count: number) => void;
}) {
  const memory = useProjectMemory(props.environmentId, props.projectId);
  const count = memory.data == null ? null : memory.data.exists ? memory.data.files.length : 0;
  const { onCount } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each project's memory is its own query; the overview adds their file counts up
  useEffect(() => {
    if (count !== null) onCount(count);
  }, [count, onCount]);
  return null;
}

/** Changing the confirmation mode invalidates the server's preview, even if the body stayed the same. */
function useSaveMemoryConfirmation(rules: RulesConfig) {
  const { refresh } = usePersonalMemoryState(rules.environmentId ?? ("" as EnvironmentId));
  return async (manual: boolean) => {
    if (await rules.saveSettings({ personalMemoryWriteMode: manual ? "manual" : "auto" }))
      refresh();
  };
}

/** The personal memory model and switches as settings rows. */
function PersonalMemorySettingRows({ rules }: { readonly rules: RulesConfig }) {
  const setting = useSearchableSetting();
  const saveConfirmation = useSaveMemoryConfirmation(rules);
  const ready = usePersonalMemoryApiReady(
    rules.environmentId ?? ("" as EnvironmentId),
    rules.config?.memoryApi,
  );
  if (rules.environmentId === null || rules.config === null) return null;
  const { config } = rules;
  return (
    <>
      <SettingsRow
        {...setting("personal-memory-model")}
        control={
          <div className="grid w-full grid-cols-2 gap-2 sm:w-96">
            <MemoryApiFields
              environmentId={rules.environmentId}
              value={config.memoryApi}
              onChange={(memoryApi) => void rules.saveSettings({ memoryApi })}
            />
          </div>
        }
      />
      <SettingsRow
        {...setting("personal-memory-auto-tidy")}
        control={
          <Switch
            checked={ready && config.memoryAutoTidy === true}
            disabled={!ready}
            onCheckedChange={(memoryAutoTidy) => void rules.saveSettings({ memoryAutoTidy })}
            aria-label={setting("personal-memory-auto-tidy").title}
          />
        }
      />
      <SettingsRow
        {...setting("personal-memory-confirm")}
        control={
          <Switch
            checked={config.personalMemoryWriteMode === "manual"}
            onCheckedChange={(manual) => void saveConfirmation(manual)}
            aria-label={setting("personal-memory-confirm").title}
          />
        }
      />
    </>
  );
}

function PersonalModelAside({
  rules,
  onClose,
}: {
  readonly rules: RulesConfig;
  readonly onClose: () => void;
}) {
  return (
    <VibeBossAside title={<T>Personal memory model</T>} onClose={onClose}>
      {rules.environmentId === null || rules.config === null ? null : (
        <MemoryApiFields
          environmentId={rules.environmentId}
          value={rules.config.memoryApi}
          onChange={(memoryApi) => void rules.saveSettings({ memoryApi })}
        />
      )}
    </VibeBossAside>
  );
}

/** Saves the personal memory draft; it is written into every agent's rule file, so it syncs them. */
function usePersonalMemorySave(rules: RulesConfig) {
  const gt = useGT();
  const syncRules = useAtomCommand(vibeBossEnvironment.syncRules);
  // A save adds a version to the history list.
  const { refresh: refreshHistory } = usePersonalMemoryState(
    rules.environmentId ?? ("" as EnvironmentId),
  );
  return async () => {
    const { environmentId } = rules;
    if (environmentId === null || !(await rules.saveDrafts(["sharedRules"]))) return;
    const synced = await syncRules({ environmentId, input: {} });
    if (synced._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Personal memory saved` });
    }
    rules.refresh();
    refreshHistory();
  };
}

function PersonalHistoryAside({
  rules,
  onClose,
  highlight,
}: {
  readonly rules: RulesConfig;
  readonly onClose: () => void;
  readonly highlight?: string;
}) {
  const gt = useGT();
  const save = usePersonalMemorySave(rules);
  if (rules.environmentId === null || rules.config === null) return null;
  const kept = rules.config.sharedRules ?? "";
  // Dropping the edit to restore an earlier version can be taken back once.
  const discard = () => {
    rules.discard(["sharedRules"]);
    toastManager.add({
      type: "info",
      title: gt`Edits discarded`,
      actionProps: {
        children: gt({ context: "bring back discarded edits" })`Undo`,
        onClick: () => rules.edit({ sharedRules: kept }),
      },
    });
  };
  return (
    <PersonalMemoryHistoryAside
      environmentId={rules.environmentId}
      dirty={"sharedRules" in rules.drafts}
      onSave={() => void save()}
      onDiscard={discard}
      onClose={onClose}
      onRestored={rules.reloadAfterRestore}
      {...(highlight === undefined ? {} : { highlight })}
    />
  );
}

function PersonalTab(props: {
  readonly rules: RulesConfig;
  readonly historyOpen: boolean;
  readonly onOpenAside: (aside: Aside | null) => void;
}) {
  const { rules } = props;
  const save = usePersonalMemorySave(rules);
  const saveConfirmation = useSaveMemoryConfirmation(rules);
  const personalModel = usePersonalModelLabel(
    rules.environmentId ?? ("" as EnvironmentId),
    rules.config,
  );
  const ready = usePersonalMemoryApiReady(
    rules.environmentId ?? ("" as EnvironmentId),
    rules.config?.memoryApi,
  );
  if (rules.environmentId === null || rules.config === null) return null;
  const { environmentId, config } = rules;
  const dirty = "sharedRules" in rules.drafts;

  return (
    <>
      <ConfigBar
        end={
          <>
            <LabeledSwitch
              id="memory-page-auto-tidy"
              label={<T>Tidy every day</T>}
              checked={ready && config.memoryAutoTidy === true}
              disabled={!ready}
              onCheckedChange={(memoryAutoTidy) => void rules.saveSettings({ memoryAutoTidy })}
            />
            <LabeledSwitch
              id="memory-page-confirm"
              label={<T>Confirm memory changes</T>}
              checked={config.personalMemoryWriteMode === "manual"}
              onCheckedChange={(manual) => void saveConfirmation(manual)}
            />
          </>
        }
      >
        <ModelChip
          icon={<SlidersHorizontalIcon />}
          purpose={<TidyPurpose />}
          model={personalModel}
          onClick={() => props.onOpenAside({ kind: "personal-model" })}
        />
      </ConfigBar>
      <PersonalMemoryCard
        environmentId={environmentId}
        config={config}
        dirty={dirty}
        onChange={(sharedRules) => rules.edit({ sharedRules })}
        onSave={() => void save()}
        onDiscard={() => rules.discard(["sharedRules"])}
        beforeRun={() => rules.saveDrafts(["sharedRules"])}
        onChanged={rules.refresh}
        onOpenHistory={() =>
          props.onOpenAside(props.historyOpen ? null : { kind: "personal-history" })
        }
        historyOpen={props.historyOpen}
        onChooseModel={() => props.onOpenAside({ kind: "personal-model" })}
      />
    </>
  );
}

function TasteTab(props: {
  readonly environmentId: EnvironmentId;
  readonly aside: Aside | null;
  readonly filter: TasteFilter;
  readonly onFilterChange: (filter: TasteFilter) => void;
  readonly onOpenAside: (aside: Aside) => void;
  readonly freshId?: string;
}) {
  const gt = useGT();
  const taste = useTasteSwitch(props.environmentId);
  const memoryModel = useMemoryModelLabel();
  const judgeModel = useJudgeModelLabel(props.environmentId);
  const judgeUnset = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.judgeModel === null,
  );
  return (
    <>
      <ConfigBar
        end={
          <>
            <ModelChip
              icon={<BrainIcon />}
              purpose={<LearnPurpose />}
              model={memoryModel}
              onClick={() => props.onOpenAside({ kind: "memory-model" })}
            />
            <ModelChip
              icon={<SlidersHorizontalIcon />}
              purpose={<PickPurpose />}
              model={judgeModel}
              upgrade={judgeUnset}
              onClick={() => props.onOpenAside({ kind: "judge-model" })}
            />
          </>
        }
      >
        <LabeledSwitch
          id="memory-page-taste"
          label={<T>Pitfall memory</T>}
          checked={taste.enabled}
          onCheckedChange={taste.set}
        />
      </ConfigBar>
      <TasteMemoryList
        environmentId={props.environmentId}
        selectedId={props.aside?.kind === "taste" ? props.aside.id : null}
        {...(props.freshId === undefined ? {} : { freshId: props.freshId })}
        adding={props.aside?.kind === "taste-new"}
        filter={props.filter}
        notice={
          taste.enabled ? null : (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertTitle>{gt`Pitfall memory is off. It no longer learns or brings entries in.`}</AlertTitle>
              <AlertAction>
                <Button size="xs" variant="outline" onClick={() => taste.set(true)}>
                  <T context="turn taste memory back on">Turn on</T>
                </Button>
              </AlertAction>
            </Alert>
          )
        }
        onFilterChange={props.onFilterChange}
        onSelect={(id) => props.onOpenAside({ kind: "taste", id })}
        onAdd={() => props.onOpenAside({ kind: "taste-new" })}
      />
    </>
  );
}

/** This environment's projects that are still in use. */
function useMemoryProjects(environmentId: EnvironmentId) {
  return useProjects().filter(
    (project) =>
      project.environmentId === environmentId && !project.archivedAt && !project.isScratch,
  );
}

function ProjectTab(props: {
  readonly environmentId: EnvironmentId;
  readonly aside: Aside | null;
  readonly onOpenAside: (aside: Aside) => void;
}) {
  const projects = useMemoryProjects(props.environmentId);
  const memoryModel = useMemoryModelLabel();
  const [selected, setSelected] = useState<ProjectId | null>(null);
  const current = projects.find((project) => project.id === selected) ?? projects[0] ?? null;
  return (
    <>
      <ConfigBar>
        <ModelChip
          icon={<BrainIcon />}
          purpose={<TidyPurpose />}
          model={memoryModel}
          onClick={() => props.onOpenAside({ kind: "memory-model" })}
        />
      </ConfigBar>
      {projects.length === 0 ? (
        <p className="p-8 text-center text-muted-foreground text-sm">
          <T>No projects yet</T>
        </p>
      ) : (
        <>
          <ProjectList
            environmentId={props.environmentId}
            projects={projects}
            selectedId={current?.id ?? null}
            onSelect={setSelected}
          />
          {current ? (
            <ProjectFiles
              key={current.id}
              environmentId={props.environmentId}
              projectId={current.id}
              title={current.title}
              openPath={
                props.aside?.kind === "project-file" && props.aside.projectId === current.id
                  ? props.aside.path
                  : null
              }
              onOpen={(path) =>
                props.onOpenAside({
                  kind: "project-file",
                  projectId: current.id,
                  projectTitle: current.title,
                  path,
                })
              }
            />
          ) : null}
        </>
      )}
    </>
  );
}

function ProjectList(props: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly selectedId: ProjectId | null;
  readonly onSelect: (id: ProjectId) => void;
}) {
  const gt = useGT();
  return (
    <SettingsSection title={gt`Project list`}>
      {props.projects.map((project) => (
        <ProjectRow
          key={project.id}
          environmentId={props.environmentId}
          projectId={project.id}
          title={project.title}
          selected={project.id === props.selectedId}
          onSelect={() => props.onSelect(project.id)}
        />
      ))}
    </SettingsSection>
  );
}

function useProjectMemory(environmentId: EnvironmentId, projectId: ProjectId) {
  return useEnvironmentQuery(vibeBossEnvironment.memory({ environmentId, input: { projectId } }));
}

function ProjectRow(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const memory = useProjectMemory(props.environmentId, props.projectId);
  const tidyMemory = useAtomCommand(vibeBossEnvironment.tidyMemory);
  const threads = useVisibleThreadShells();
  const [tidying, setTidying] = useState(false);
  const data = memory.data;
  const lastTidy = data?.recent.find((entry) => entry.author === "system" && !entry.undone);
  const status =
    data == null ? null : !data.available ? (
      <T>This project's folder is not reachable from here.</T>
    ) : !data.exists ? (
      gt`No memory yet`
    ) : (
      <>
        {gt`${{ count: data.files.length }} files`}
        {/* Only the latest few changes are listed, so an older tidy is unknown, not absent. */}
        {lastTidy ? (
          <>
            {" · "}
            <PersonalMemoryTidied lastTidyAt={lastTidy.at} />
          </>
        ) : null}
      </>
    );

  const tidy = async () => {
    setTidying(true);
    await tidyMemory({
      environmentId: props.environmentId,
      input: { projectId: props.projectId },
    });
    setTidying(false);
    memory.refresh();
  };

  // The memory tab opens in the project's newest thread, as from the sidebar.
  const openInThread = () => {
    const newest = threads
      .filter(
        (thread) =>
          thread.environmentId === props.environmentId && thread.projectId === props.projectId,
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!newest) {
      toastManager.add({
        type: "info",
        title: gt`Start a thread in ${{ project: props.title }} to see its memory`,
      });
      return;
    }
    const ref = scopeThreadRef(newest.environmentId, newest.id);
    useRightPanelStore.getState().openMemory(ref, {
      environmentId: props.environmentId,
      projectId: props.projectId,
    });
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };

  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-2">
          <FolderIcon
            className={cn(
              "size-4 shrink-0",
              props.selected ? "text-foreground" : "text-muted-foreground",
            )}
          />
          <InlineButton
            tone={props.selected ? "default" : "plain"}
            aria-pressed={props.selected}
            onClick={props.onSelect}
          >
            {props.title}
          </InlineButton>
          <span className="truncate text-muted-foreground text-xs tabular-nums">{status}</span>
        </span>
      }
      control={
        <div className="flex flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
          <Button
            size="xs"
            variant="outline"
            disabled={tidying || data?.exists !== true}
            onClick={() => void tidy()}
          >
            <MoonIcon />
            <T>Tidy</T>
          </Button>
          <Button size="xs" variant="ghost" onClick={openInThread}>
            <T>Open in the thread panel</T>
            <ArrowUpRightIcon />
          </Button>
        </div>
      }
    />
  );
}

const FILE_KIND_ORDER = ["current", "decisions", "spec", "task", "archive"] as const;

function ProjectFiles(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly openPath: string | null;
  readonly onOpen: (path: string) => void;
}) {
  const gt = useGT();
  const time = useTimestamp();
  const kindLabel = useKindLabel();
  const memory = useProjectMemory(props.environmentId, props.projectId);
  const data = memory.data;
  if (data == null || !data.available) return null;
  if (!data.exists) {
    return (
      <div className="rounded-xl border">
        <EmptyMemory
          environmentId={props.environmentId}
          projectId={props.projectId}
          legacy={data.legacy}
          onCreated={memory.refresh}
        />
      </div>
    );
  }
  const files = FILE_KIND_ORDER.flatMap((kind) =>
    data.files.filter((file: VibeBossMemoryFile) => file.kind === kind),
  );
  return (
    <SettingsSection
      title={gt`${{ project: props.title }} · memory files`}
      titleAction={
        <span className="ms-1 text-muted-foreground text-xs tabular-nums">
          {gt`${{ count: files.length }} files`}
        </span>
      }
    >
      {files.map((file) => {
        const Icon = KIND_ICON[file.kind];
        return (
          <SettingsRow
            key={file.path}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <InlineButton
                  tone={props.openPath === file.path ? "default" : "plain"}
                  aria-pressed={props.openPath === file.path}
                  onClick={() => props.onOpen(file.path)}
                >
                  {file.path}
                </InlineButton>
              </span>
            }
            control={
              <div className="flex items-center gap-2">
                <Badge variant="outline" size="sm">
                  {kindLabel(file.kind)}
                </Badge>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {time(file.modifiedAt)}
                </span>
              </div>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function ProjectFileAside(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly path: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const memory = useProjectMemory(props.environmentId, props.projectId);
  const file = memory.data?.files.find((item) => item.path === props.path);
  if (!memory.data || !file) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MemoryDocument
        target={{ environmentId: props.environmentId, projectId: props.projectId }}
        memory={memory.data}
        file={file}
        title={`${props.projectTitle} · ${file.path}`}
        tools={
          <Button size="icon-sm" variant="ghost" aria-label={gt`Close`} onClick={props.onClose}>
            <XIcon />
          </Button>
        }
        back={undefined}
        onChanged={memory.refresh}
        onArchived={() => {
          memory.refresh();
          props.onClose();
        }}
        onDeleted={props.onClose}
      />
    </div>
  );
}
