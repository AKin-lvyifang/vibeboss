import {
  CommandId,
  ThreadId,
  type EnvironmentId,
  type ProviderDriverKind,
  type VibeBossConfig,
  type VibeBossReviewModel,
  type VibeBossRuleSuggestion,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { AtSignIcon, CrownIcon, HistoryIcon, MessagesSquareIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { cn, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { applyRuleSuggestion } from "../../vibebossRuleEdits";
import { editsBetween, type ConfigEdits } from "../../vibebossConfigEdits";
import { setRulesPage, useRulesPageStore } from "../../vibebossRuleReviewStore";
import { LeadRulesWorkflow, WorkflowNodeAside } from "./LeadRulesWorkflow";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { PendingSyncNotice } from "./RulesGuideCards";
import { RuleCheckButton } from "./RuleCheckButton";
import { RuleReviewPanel } from "./RuleReviewPanel";
import { RolesSection, invalidMemberName } from "./RolesSection";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useRulesConfig } from "./useRulesConfig";
import { VibeBossPage } from "./VibeBossShared";

const LEAD_TAB = "lead-rules";

type Aside = { readonly kind: "node"; readonly id: string };

function NavButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
        active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60",
      )}
    >
      {children}
    </button>
  );
}

/** Folder in muted text, file name in full, so the user sees exactly which file is written. */
function FilePath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <span className="min-w-0 flex-1 truncate font-mono text-xs">
      <span className="text-muted-foreground">{path.slice(0, cut)}</span>
      <span className="font-medium text-foreground">{path.slice(cut)}</span>
    </span>
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return <h2 className="font-medium text-sm">{children}</h2>;
}

function AppendedBlock({
  label,
  action,
  children,
}: {
  label: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="border-t px-4 py-3">
      <div className="mb-1 flex items-center gap-2 text-muted-foreground text-xs">
        <span className="flex-1">{label}</span>
        {action}
      </div>
      <pre className="whitespace-pre-wrap font-mono text-muted-foreground text-xs leading-6">
        {children}
      </pre>
    </div>
  );
}

/** The lead rules as text or as the workflow drawn from them; a guided chat can write them. */
function LeadRulesCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly config: VibeBossConfig;
  readonly leadFile: { readonly agentPath: string } | null;
  readonly dirty: boolean;
  readonly onChange: (leadRules: string) => void;
  readonly onSettingsChange: (next: Partial<VibeBossConfig>) => void;
  readonly view: "text" | "workflow";
  readonly onViewChange: (view: "text" | "workflow") => void;
  readonly selectedNode: string | null;
  readonly onSelectNode: (id: string | null) => void;
  /** `synced` is false when some rule files still wait for a retry. */
  readonly onRestored: (synced: boolean) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, config } = props;
  const startGuide = useAtomCommand(vibeBossEnvironment.rulesStartGuide);
  const canGuide = useAtomValue(vibeBossEnvironment.rulesStartGuide.permissionAtom(environmentId));
  const restore = useAtomCommand(vibeBossEnvironment.rulesRestore);
  const history = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.rulesHistory({ environmentId, input: {} }),
  );
  const { view } = props;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const insertMention = (name: string) => {
    const field = textareaRef.current;
    const text = config.leadRules;
    const start = field?.selectionStart ?? text.length;
    const end = field?.selectionEnd ?? text.length;
    props.onChange(`${text.slice(0, start)}@${name} ${text.slice(end)}`);
  };
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  // Kept until a guide opens, so retrying after a lost answer reuses the thread it started.
  const [guideRequestId, setGuideRequestId] = useState<CommandId | null>(null);
  const [unsynced, setUnsynced] = useState<ReadonlyArray<string> | null>(null);
  const previous =
    [...(history.data?.versions ?? [])].toSorted((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  const appends = (history.data?.versions ?? []).flatMap(({ id, append }) =>
    append ? [{ id, ...append }] : [],
  );
  const empty = config.leadRules.trim() === "" && !writing;

  const guide = async () => {
    if (environmentId === null || busy || !canGuide) return;
    const requestId = guideRequestId ?? CommandId.make(randomUUID());
    setGuideRequestId(requestId);
    setBusy(true);
    const result = await startGuide({ environmentId, input: { requestId } });
    setBusy(false);
    if (result._tag !== "Success") return;
    setGuideRequestId(null);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId: result.value.threadId }),
    });
  };

  const restorePrevious = async () => {
    if (environmentId === null || previous === null || history.data === null) return;
    setBusy(true);
    const result = await restore({
      environmentId,
      input: { versionId: previous.id, expectedVersion: history.data.version },
    });
    setBusy(false);
    history.refresh();
    if (result._tag !== "Success") return;
    setUnsynced(result.value.pendingFiles.length > 0 ? result.value.pendingFiles : null);
    props.onRestored(result.value.pendingFiles.length === 0);
  };

  const guideButton = (
    <Button
      size="sm"
      variant="outline"
      disabled={busy || environmentId === null || !canGuide}
      onClick={guide}
    >
      <MessagesSquareIcon />
      <T>Guided writing</T>
    </Button>
  );

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <ToggleGroup
          value={[view]}
          onValueChange={(next) => {
            if (next[0] === "text" || next[0] === "workflow") props.onViewChange(next[0]);
            props.onSelectNode(null);
          }}
          aria-label={gt`Lead rules view`}
        >
          <Toggle value="text">
            <T context="the lead rules as written text">Text</T>
          </Toggle>
          <Toggle value="workflow">
            <T>Workflow</T>
          </Toggle>
        </ToggleGroup>
        <Label htmlFor="lead-rule-append">
          <T>Auto-append lead rules</T>
        </Label>
        <Switch
          id="lead-rule-append"
          checked={config.leadRulesWriteMode === "auto"}
          onCheckedChange={(auto) =>
            props.onSettingsChange({ leadRulesWriteMode: auto ? "auto" : "manual" })
          }
        />
        {view === "text" && props.leadFile ? (
          <FilePath path={props.leadFile.agentPath} />
        ) : (
          <span className="flex-1" />
        )}
        {view === "text" && props.leadFile === null ? (
          <span className="text-warning text-xs">
            <T>The lead's agent is off or has no known rule file.</T>
          </span>
        ) : null}
        {previous !== null ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || props.dirty}
            onClick={restorePrevious}
          >
            <HistoryIcon />
            <T>Restore previous</T>
          </Button>
        ) : null}
        {empty ? null : guideButton}
        {view === "text" && !empty ? (
          <Menu>
            <MenuTrigger
              render={<Button size="sm" variant="ghost" />}
              disabled={config.members.length === 0}
            >
              <AtSignIcon />
              <T>Insert member</T>
            </MenuTrigger>
            <MenuPopup align="end">
              {config.members.map((member) => (
                <MenuItem key={member.id} onClick={() => insertMention(member.name)}>
                  @{member.name}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {environmentId && appends.length > 0 && (
        <details className="border-b px-4 py-2 text-sm">
          <summary className="cursor-pointer">
            <T>History</T>
          </summary>
          <ul className="space-y-2 py-2">
            {appends.map((entry) => (
              <li key={entry.id}>
                <p className="whitespace-pre-wrap">{entry.text}</p>
                <Link
                  className="text-muted-foreground text-xs underline"
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams({
                    environmentId,
                    threadId: ThreadId.make(entry.threadId),
                  })}
                >
                  {entry.threadId}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
      {unsynced !== null && environmentId !== null ? (
        <div className="border-b px-4 py-3">
          <PendingSyncNotice
            key={unsynced.join("\n")}
            environmentId={environmentId}
            files={unsynced}
          />
        </div>
      ) : null}
      {view === "workflow" ? (
        environmentId === null ? null : (
          <LeadRulesWorkflow
            environmentId={environmentId}
            config={config}
            selectedId={props.selectedNode}
            onSelect={props.onSelectNode}
          />
        )
      ) : empty ? (
        <div className="flex flex-col items-center gap-3 px-4 py-12">
          <CrownIcon className="size-7 text-muted-foreground" />
          <p className="font-medium text-sm">
            <T>No lead rules</T>
          </p>
          <div className="flex gap-2">
            {guideButton}
            <Button size="sm" variant="ghost" onClick={() => setWriting(true)}>
              <T>Write manually</T>
            </Button>
          </div>
        </div>
      ) : (
        <div className="p-3">
          <Textarea
            ref={textareaRef}
            aria-label={gt`Lead rules`}
            fill
            className="h-96"
            value={config.leadRules}
            onChange={(event) => props.onChange(event.target.value)}
            autoFocus={writing && config.leadRules === ""}
          />
        </div>
      )}
    </div>
  );
}

/** Roles on top, rules below: both edit one config and save together. */
export function RolesRulesPage() {
  const gt = useGT();
  const {
    environmentId,
    data,
    error,
    refresh,
    server,
    config,
    dirty,
    edit,
    saveDrafts,
    saveSettings: saveMemorySettings,
  } = useRulesConfig(usePrimaryEnvironmentId(), "rules");
  const syncRules = useAtomCommand(vibeBossEnvironment.syncRules);
  const reviewRules = useAtomCommand(vibeBossEnvironment.reviewRules);
  const {
    review,
    handled,
    applied,
    checking,
    modelStartedAt,
    lastModelMs,
    tab: selectedTab,
  } = useRulesPageStore();
  const modelReviewing = modelStartedAt !== null;
  const saveEdits = () => saveDrafts("page");
  const setTab = (next: string) => {
    setRulesPage({ tab: next });
    setAside(null);
  };
  const [busy, setBusy] = useState(false);
  const [backups, setBackups] = useState<number | null>(null);
  const [savedRules, setSavedRules] = useState(false);
  const [aside, setAside] = useState<Aside | null>(null);
  const [leadView, setLeadView] = useState<"text" | "workflow">("text");
  // Saving or restoring changes the rules these are drawn from.
  const rulesHistory = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.rulesHistory({ environmentId, input: {} }),
  );
  const rulesWorkflow = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.rulesWorkflow({ environmentId, input: {} }),
  );
  const files = data?.files ?? [];
  const outOfSync = files.some((file) => !file.inSync);
  // Memory moved to Settings; a tab saved from before then opens the lead rules.
  const tab =
    selectedTab === null || selectedTab === "shared-rules" || selectedTab === "taste-memory"
      ? LEAD_TAB
      : selectedTab;
  const file = files.find((item) => item.targetId === tab) ?? null;
  const leadFile = files.find((item) => item.isLead) ?? null;
  const hasInvalidName =
    config !== null && config.members.some((member) => invalidMemberName(config, member.name));

  const update = (next: ConfigEdits) => {
    if (config !== null) edit(next);
  };

  // The check reads the saved rules, so unsaved edits are saved first. State goes to the store,
  // so the check keeps going and its findings stay when the user leaves the page.
  const runReview = async () => {
    if (environmentId === null) return;
    setRulesPage({ checking: true });
    if (!(await saveEdits())) {
      setRulesPage({ checking: false });
      return;
    }
    const fixed = await reviewRules({ environmentId, input: {} });
    if (fixed._tag !== "Success") {
      setRulesPage({ checking: false });
      return;
    }
    const startedAt = Date.now();
    // The small model adds its findings when it answers; the fixed ones keep their ids.
    setRulesPage({
      checking: false,
      review: fixed.value,
      handled: [],
      applied: 0,
      modelStartedAt: startedAt,
    });
    const full = await reviewRules({ environmentId, input: { useModel: true } });
    setRulesPage({
      modelStartedAt: null,
      ...(full._tag === "Success"
        ? { review: full.value, lastModelMs: Date.now() - startedAt }
        : {}),
    });
  };

  const accept = (suggestions: ReadonlyArray<VibeBossRuleSuggestion>) => {
    if (config === null) return;
    const next = suggestions.reduce(applyRuleSuggestion, config);
    edit(editsBetween(config, next));
    setRulesPage({
      handled: [...handled, ...suggestions.map((item) => item.id)],
      applied: applied + suggestions.length,
    });
  };

  // Saved at once and on its own, so unsaved rule edits stay a draft.
  const saveReviewModel = async (reviewModel: VibeBossReviewModel) => {
    edit({ reviewModel });
    await saveDrafts(["reviewModel"]);
  };

  const labelOf = (target: string) =>
    target === "shared"
      ? gt`Personal memory`
      : target === "lead"
        ? gt`Lead rules`
        : (files.find((item) => item.targetId === target)?.label ?? target);

  const saveAndSync = async () => {
    if (environmentId === null) return;
    setBusy(true);
    setBackups(null);
    setSavedRules(false);
    const savingRules = dirty;
    if (!(await saveEdits())) {
      setBusy(false);
      return;
    }
    const synced = await syncRules({ environmentId, input: {} });
    setBusy(false);
    if (synced._tag === "Success") {
      setBackups(synced.value.backups.length);
      setSavedRules(savingRules);
      setRulesPage({ applied: 0 });
    }
    refresh();
    rulesHistory.refresh();
    rulesWorkflow.refresh();
  };

  return (
    <VibeBossPage
      title={gt`Roles & rules`}
      aside={
        environmentId === null || aside === null || config === null ? null : (
          <WorkflowNodeAside
            environmentId={environmentId}
            nodeId={aside.id}
            onClose={() => setAside(null)}
            onEditRules={() => {
              setAside(null);
              setLeadView("text");
            }}
          />
        )
      }
      actions={
        <>
          {backups !== null ? (
            <span className="text-muted-foreground text-xs">
              {savedRules ? (
                <T>Rules saved and synced.</T>
              ) : backups > 0 ? (
                <T>
                  Synced. Backed up <Var>{backups}</Var> original files.
                </T>
              ) : (
                <T>Synced.</T>
              )}
            </span>
          ) : null}
          {environmentId === null ? null : (
            <RuleCheckButton
              environmentId={environmentId}
              reviewModel={config?.reviewModel}
              checking={checking}
              disabled={checking || modelReviewing}
              onCheck={runReview}
              onReviewModelChange={saveReviewModel}
            />
          )}
          <Button
            size="sm"
            disabled={busy || (!dirty && !outOfSync) || hasInvalidName}
            onClick={saveAndSync}
          >
            {dirty ? <T>Save</T> : <T>Sync rule files</T>}
          </Button>
        </>
      }
    >
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
      {data?.previewOnly ? (
        <p className="rounded-lg border border-dashed px-3 py-2 text-muted-foreground text-xs">
          <T>
            Development build: syncing writes to a preview folder and leaves your real global rules
            untouched.
          </T>
        </p>
      ) : null}
      {config === null ? null : (
        <section className="flex flex-col gap-3">
          <SectionHeading>
            <T>Roles</T>
          </SectionHeading>
          <RolesSection config={config} update={update} />
        </section>
      )}
      {config === null ? null : (
        <SectionHeading>
          <T>Rules</T>
        </SectionHeading>
      )}
      {review !== null ? (
        <RuleReviewPanel
          review={review}
          modelStartedAt={modelStartedAt}
          lastModelMs={lastModelMs}
          handled={new Set(handled)}
          applied={applied}
          labelOf={labelOf}
          onAccept={accept}
          onDismiss={(id) => setRulesPage({ handled: [...handled, id] })}
          onClose={() => setRulesPage({ review: null })}
        />
      ) : null}
      {config === null ? null : (
        <div className="grid gap-6 md:grid-cols-4">
          <nav className="flex flex-col gap-1">
            <NavButton active={tab === LEAD_TAB} onClick={() => setTab(LEAD_TAB)}>
              <CrownIcon className="size-4" />
              <T>Lead rules</T>
            </NavButton>
            <div className="mt-3 border-t px-2.5 pt-3 pb-0.5 text-muted-foreground text-xs">
              <T>Global rules</T>
            </div>
            {files.map((item) => (
              <NavButton
                key={item.targetId}
                active={tab === item.targetId}
                onClick={() => setTab(item.targetId)}
              >
                <ProviderInstanceIcon
                  driverKind={item.driver as ProviderDriverKind}
                  displayName={item.label}
                />
                <span className="flex-1">{item.label}</span>
                {item.isLead ? <CrownIcon className="size-3.5 text-muted-foreground" /> : null}
              </NavButton>
            ))}
          </nav>

          <div className="md:col-span-3">
            {tab === LEAD_TAB ? (
              <LeadRulesCard
                environmentId={environmentId}
                config={config}
                leadFile={leadFile}
                onSettingsChange={saveMemorySettings}
                dirty={dirty}
                onChange={(leadRules) => update({ leadRules })}
                view={leadView}
                onViewChange={setLeadView}
                selectedNode={aside?.kind === "node" ? aside.id : null}
                onSelectNode={(id) => setAside(id === null ? null : { kind: "node", id })}
                onRestored={(synced) => {
                  setRulesPage({ drafts: {} });
                  refresh();
                  rulesWorkflow.refresh();
                  if (synced) {
                    toastManager.add({
                      type: "success",
                      title: gt`Members and lead rules restored.`,
                    });
                  }
                }}
              />
            ) : file ? (
              <div className="overflow-hidden rounded-xl border">
                <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2">
                  <FilePath path={file.agentPath} />
                  <span className={cn("text-xs", file.inSync ? "text-success" : "text-warning")}>
                    {file.inSync ? <T>Synced</T> : <T>Not synced</T>}
                  </span>
                </div>
                {/* What agents read now: the saved text, not a draft left on the Memory page. */}
                {(server?.config.sharedRules ?? "").trim() !== "" ? (
                  <AppendedBlock
                    label={<T>Personal memory, added first</T>}
                    action={
                      <Link
                        to="/settings/memory"
                        search={{ tab: "personal" }}
                        className="text-muted-foreground text-xs underline-offset-2 hover:text-foreground hover:underline"
                      >
                        <T>Edit on the Memory page</T>
                      </Link>
                    }
                  >
                    {server?.config.sharedRules}
                  </AppendedBlock>
                ) : null}
                <div className="p-3">
                  <Textarea
                    aria-label={gt`Global rules for ${{ agent: file.label }}`}
                    fill
                    className="h-80"
                    value={config.perAgent[file.targetId] ?? ""}
                    onChange={(event) =>
                      update({
                        perAgent: { [file.targetId]: event.target.value },
                      })
                    }
                  />
                </div>
                {file.isLead ? (
                  <AppendedBlock label={<T>Lead rules, added after</T>}>
                    {config.leadRules}
                  </AppendedBlock>
                ) : null}
                <AppendedBlock label={<T>Added to every agent</T>}>
                  {gt`When the lead sends you a task, do only that task and do not delegate further.`}
                </AppendedBlock>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </VibeBossPage>
  );
}
