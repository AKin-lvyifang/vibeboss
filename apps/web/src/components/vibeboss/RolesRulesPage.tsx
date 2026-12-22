import {
  CommandId,
  type EnvironmentId,
  type ProviderDriverKind,
  type VibeBossConfig,
  type VibeBossReviewModel,
  type VibeBossRuleSuggestion,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { AtSignIcon, CrownIcon, FileTextIcon, HistoryIcon, MessagesSquareIcon } from "lucide-react";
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
import { Switch } from "../ui/switch";
import { observeResize } from "../../lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { LeadRulesHistoryAside, useLeadRulesHistory } from "./LeadRulesHistory";
import { RuleCheckButton } from "./RuleCheckButton";
import { RuleReviewPanel } from "./RuleReviewPanel";
import { RolesSection, invalidMemberName } from "./RolesSection";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { useRulesConfig } from "./useRulesConfig";
import { VibeBossPage } from "./VibeBossShared";

const LEAD_TAB = "lead-rules";

type Aside = { readonly kind: "node"; readonly id: string } | { readonly kind: "history" };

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

/** Toolbar widths that fit every label, or the toggle and guide with icon-only insert and history. */
const TOOLBAR_FULL = 440;
const TOOLBAR_ICONS = 330;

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

/** Cut from the start when it does not fit, so the file name always shows. */
function TailPath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <span className="min-w-0 shrink truncate text-left font-mono text-xs [direction:rtl]">
      <bdi className="[direction:ltr]">
        <span className="text-muted-foreground">{path.slice(0, cut)}</span>
        <span className="text-foreground">{path.slice(cut)}</span>
      </bdi>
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
      <pre className="whitespace-pre-wrap font-mono text-muted-foreground text-xs leading-6 @max-4xl:wrap-anywhere">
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
  readonly onChange: (leadRules: string) => void;
  readonly onSettingsChange: (next: Partial<VibeBossConfig>) => void;
  readonly view: "text" | "workflow";
  readonly onViewChange: (view: "text" | "workflow") => void;
  readonly selectedNode: string | null;
  readonly onSelectNode: (id: string | null) => void;
  readonly historyOpen: boolean;
  readonly onToggleHistory: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, config } = props;
  // How much the toolbar folds: 0 all labels, 1 insert and history as icons, 2 every tool as an icon.
  const [fold, setFold] = useState<0 | 1 | 2>(0);
  const watchToolbar = (toolbar: HTMLDivElement | null) => {
    if (toolbar === null) return;
    const measure = () => {
      const width = toolbar.clientWidth;
      setFold(width >= TOOLBAR_FULL ? 0 : width >= TOOLBAR_ICONS ? 1 : 2);
    };
    measure();
    return observeResize(toolbar, measure);
  };
  const compact = fold > 0;
  const startGuide = useAtomCommand(vibeBossEnvironment.rulesStartGuide);
  const canGuide = useAtomValue(vibeBossEnvironment.rulesStartGuide.permissionAtom(environmentId));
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
  const guideLabel = gt`Guided writing`;
  const toolbarGuide = (
    <SharedTooltipTrigger
      disabled={fold < 2}
      label={guideLabel}
      render={
        <Button
          size={fold < 2 ? "sm" : "icon-sm"}
          variant="outline"
          aria-label={guideLabel}
          disabled={busy || environmentId === null || !canGuide}
          onClick={guide}
        />
      }
    >
      <MessagesSquareIcon />
      {fold < 2 ? guideLabel : null}
    </SharedTooltipTrigger>
  );
  const insertLabel = gt`Insert member`;
  const historyLabel = gt({ context: "version history of the rules" })`History`;

  return (
    <div className="overflow-hidden rounded-xl border">
      <div
        ref={watchToolbar}
        className="flex flex-wrap items-center justify-end gap-1.5 border-b bg-muted/40 py-2 pr-2.5 pl-3"
      >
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
        <span className="flex-1" />
        {view === "text" && !empty ? (
          <Menu>
            <SharedTooltipTrigger
              disabled={!compact}
              label={insertLabel}
              render={
                <MenuTrigger
                  render={<Button size={compact ? "icon-sm" : "sm"} variant="ghost" />}
                  aria-label={insertLabel}
                  disabled={config.members.length === 0}
                />
              }
            >
              <AtSignIcon />
              {compact ? null : insertLabel}
            </SharedTooltipTrigger>
            <MenuPopup align="end">
              {config.members.map((member) => (
                <MenuItem key={member.id} onClick={() => insertMention(member.name)}>
                  @{member.name}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
        {environmentId === null ? null : (
          <SharedTooltipTrigger
            disabled={!compact}
            label={historyLabel}
            render={
              <Button
                size={compact ? "icon-sm" : "sm"}
                variant="ghost"
                aria-label={historyLabel}
                aria-pressed={props.historyOpen}
                data-pressed={props.historyOpen ? "" : undefined}
                onClick={props.onToggleHistory}
              />
            }
          >
            <HistoryIcon />
            {compact ? null : historyLabel}
          </SharedTooltipTrigger>
        )}
        {empty ? null : toolbarGuide}
      </div>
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
      <div className="flex min-h-10 items-center gap-2.5 border-t px-3 py-2 text-muted-foreground text-xs">
        {props.leadFile ? (
          <>
            <FileTextIcon className="size-3.5 shrink-0" />
            <TailPath path={props.leadFile.agentPath} />
          </>
        ) : (
          <span className="min-w-0 truncate text-warning">
            <T>The lead's agent is off or has no known rule file.</T>
          </span>
        )}
        <span className="flex-1" />
        <label htmlFor="lead-rule-append" className="shrink-0 cursor-pointer">
          <T>Lead can append on its own</T>
        </label>
        <Switch
          id="lead-rule-append"
          checked={config.leadRulesWriteMode === "auto"}
          onCheckedChange={(auto) =>
            props.onSettingsChange({ leadRulesWriteMode: auto ? "auto" : "manual" })
          }
        />
      </div>
    </div>
  );
}

/** The environment asked for in the address when it is connected here, else this machine's. */
function useRulesEnvironmentId(): EnvironmentId | null {
  const primary = usePrimaryEnvironmentId();
  const machine = useSearch({ strict: false, select: (search) => search.machine });
  const known = useAtomValue(environmentPresentations.presentationsAtom);
  return machine !== undefined && known.has(machine as EnvironmentId)
    ? (machine as EnvironmentId)
    : primary;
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
    drafts,
    edit,
    discard,
    saveDrafts,
    saveSettings: saveMemorySettings,
    reloadAfterRestore,
  } = useRulesConfig(useRulesEnvironmentId(), "rules");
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
  const rulesHistory = useLeadRulesHistory(environmentId);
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

  // Dropping edits to restore an earlier version can be taken back once.
  const discardEdits = () => {
    if (config === null || server === null) return;
    const kept = config;
    discard(Object.keys(drafts));
    toastManager.add({
      type: "info",
      title: gt`Edits discarded`,
      actionProps: {
        children: gt({ context: "bring back discarded edits" })`Undo`,
        onClick: () => edit(editsBetween(server.config, kept)),
      },
    });
  };

  const onRestored = (synced: boolean) => {
    // Restoring waits for unsaved edits, so no draft here is dropped; the Memory page keeps its own.
    reloadAfterRestore();
    rulesWorkflow.refresh();
    if (synced) {
      toastManager.add({ type: "success", title: gt`Members and lead rules restored.` });
    }
  };

  return (
    <VibeBossPage
      title={gt`Roles & rules`}
      wrapActions
      aside={
        environmentId === null || aside === null || config === null ? null : aside.kind ===
          "history" ? (
          <LeadRulesHistoryAside
            environmentId={environmentId}
            dirty={dirty}
            onSave={() => void saveAndSync()}
            onDiscard={discardEdits}
            onClose={() => setAside(null)}
            onRestored={onRestored}
            onStale={() => {
              reloadAfterRestore();
              rulesWorkflow.refresh();
            }}
          />
        ) : (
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
          <div className="contents @max-lg/vbpage:flex @max-lg/vbpage:basis-full @max-lg/vbpage:flex-wrap @max-lg/vbpage:justify-end @max-lg/vbpage:gap-3">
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
          </div>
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
        // The side panel narrows this column, not the window: the files list stacks above the editor.
        <div className="@container">
          <div className="grid grid-cols-1 gap-6 @xl:grid-cols-4">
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

            <div className="@xl:col-span-3">
              {tab === LEAD_TAB ? (
                <LeadRulesCard
                  environmentId={environmentId}
                  config={config}
                  leadFile={leadFile}
                  onSettingsChange={saveMemorySettings}
                  onChange={(leadRules) => update({ leadRules })}
                  view={leadView}
                  onViewChange={setLeadView}
                  selectedNode={aside?.kind === "node" ? aside.id : null}
                  onSelectNode={(id) => setAside(id === null ? null : { kind: "node", id })}
                  historyOpen={aside?.kind === "history"}
                  onToggleHistory={() =>
                    setAside(aside?.kind === "history" ? null : { kind: "history" })
                  }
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
        </div>
      )}
    </VibeBossPage>
  );
}
