import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VibeBossConfig } from "@t3tools/contracts/vibeboss";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  AtSignIcon,
  CrownIcon,
  FilesIcon,
  FileTextIcon,
  HistoryIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn, randomUUID } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { buildThreadRouteParams } from "../../threadRoutes";
import { editsBetween, type ConfigEdits } from "../../vibebossConfigEdits";
import { setRulesPage, useRulesPageStore } from "../../vibebossRuleReviewStore";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AgentRulesCard } from "./AgentRulesCard";
import { CommonRulesCard } from "./CommonRulesCard";
import { LeadRulesHistoryAside, useLeadRulesHistory } from "./LeadRulesHistory";
import { LeadRulesWorkflow, WorkflowNodeAside } from "./LeadRulesWorkflow";
import { invalidMemberName, RolesSection } from "./RolesSection";
import { FirstMessageNote, ruleAgents, TargetName } from "./RulesCardParts";
import { useSuperAgentConfig } from "./superAgent/settings/useSuperAgentConfig";
import { useRulesConfig } from "./useRulesConfig";
import { isDeclarationDraft, useRulesOrganize } from "./useRulesOrganize";
import { VibeBossPage } from "./VibeBossShared";

const LEAD_TAB = "lead-rules";
const COMMON_TAB = "common-rules";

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

/** The lead rules as text or as the workflow drawn from them; a guided chat can write them. */
function LeadRulesCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly config: VibeBossConfig;
  readonly leadFile: { readonly agentPath: string } | null;
  readonly leadInFirstMessage: boolean;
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
        ) : props.leadInFirstMessage ? (
          <FirstMessageNote />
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
  const rules = useRulesConfig(useRulesEnvironmentId(), "rules");
  const {
    environmentId,
    data,
    error,
    server,
    config,
    dirty,
    drafts,
    edit,
    discard,
    saveDrafts,
    saveSettings: saveMemorySettings,
    reloadAfterRestore,
    retryFiles,
    refresh,
  } = rules;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rule files change on disk without notice, so each visit reads them again
  useEffect(() => refresh(), [refresh]);
  const organizer = useRulesOrganize(environmentId, rules);
  const selectedTab = useRulesPageStore((current) => current.tab);
  const setTab = (next: string) => {
    setRulesPage({ tab: next });
    setAside(null);
  };
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [aside, setAside] = useState<Aside | null>(null);
  const [leadView, setLeadView] = useState<"text" | "workflow">("text");
  // Saving or restoring changes the rules these are drawn from.
  const rulesHistory = useLeadRulesHistory(environmentId);
  const rulesWorkflow = useEnvironmentQuery(
    environmentId === null ? null : vibeBossEnvironment.rulesWorkflow({ environmentId, input: {} }),
  );
  const homeDirectory = useAtomValue(environmentPresentations.serverConfigsAtom).get(
    environmentId ?? ("" as EnvironmentId),
  )?.homeDirectory;
  const agents = server === null ? [] : ruleAgents(server, homeDirectory);
  const agent = agents.find((item) => item.target.id === selectedTab) ?? null;
  const superAgent = useSuperAgentConfig();
  const tab = selectedTab === COMMON_TAB || agent !== null ? selectedTab : LEAD_TAB;
  const lead = agents.find((item) => item.target.isLead) ?? null;
  const hasInvalidName =
    config !== null && config.members.some((member) => invalidMemberName(config, member.name));

  const update = (next: ConfigEdits) => {
    if (config === null) return;
    setSaved(false);
    edit(next);
  };

  /** Runs one write from this page; the header says once it is saved. */
  const writing = async (write: () => Promise<boolean>) => {
    setBusy(true);
    setSaved(false);
    const written = await write().finally(() => setBusy(false));
    if (!written) return;
    setSaved(true);
    rulesHistory.refresh();
    rulesWorkflow.refresh();
  };
  const save = () => writing(() => saveDrafts("page"));
  const heldBack = agents.filter((item) => item.external.length > 0);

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
            onSave={() => void save()}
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
          {saved && !dirty && !busy ? (
            <span
              role="status"
              className="text-muted-foreground text-xs @max-lg/vbpage:order-last @max-lg/vbpage:w-full"
            >
              {heldBack.length === 0
                ? gt`Saved. New conversations start using it.`
                : gt`Saved, except the files changed elsewhere: ${{ agents: heldBack.map((item) => item.target.label).join("、") }}`}
            </span>
          ) : null}
          <Button size="sm" disabled={busy || !dirty || hasInvalidName} onClick={save}>
            {busy ? <T context="the page is being saved">Saving</T> : <T>Save</T>}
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
          <RolesSection superAgent={superAgent} config={config} update={update} />
        </section>
      )}
      {config === null ? null : (
        <SectionHeading>
          <T>Rules</T>
        </SectionHeading>
      )}
      {config === null ? null : (
        // The side panel narrows this column, not the window: the files list stacks above the editor.
        <div className="@container">
          <div className="grid grid-cols-1 gap-3 @xl:grid-cols-[minmax(11.5rem,1fr)_minmax(0,3fr)] @xl:gap-6">
            <nav className="@max-xl:hidden flex flex-col gap-1">
              <NavButton active={tab === LEAD_TAB} onClick={() => setTab(LEAD_TAB)}>
                <CrownIcon className="size-4" />
                <T>Lead rules</T>
              </NavButton>
              <div className="mt-3 border-t px-2.5 pt-3 pb-0.5 text-muted-foreground text-xs">
                <T>Global rules</T>
              </div>
              <NavButton active={tab === COMMON_TAB} onClick={() => setTab(COMMON_TAB)}>
                <FilesIcon className="size-4" />
                <T context="rules every agent receives">Common</T>
              </NavButton>
              {agents.map(({ target }) => (
                <NavButton
                  key={target.id}
                  active={tab === target.id}
                  onClick={() => setTab(target.id)}
                >
                  <span className="min-w-0 flex-1">
                    <TargetName environmentId={environmentId} target={target} />
                  </span>
                  {target.isLead ? <CrownIcon className="size-3.5 text-muted-foreground" /> : null}
                </NavButton>
              ))}
            </nav>
            <div className="@xl:hidden">
              <Select
                value={tab}
                onValueChange={(next) => {
                  if (typeof next === "string") setTab(next);
                }}
              >
                <SelectTrigger aria-label={gt`Rules`}>
                  <SelectValue>
                    {() =>
                      agent !== null ? (
                        <TargetName environmentId={environmentId} target={agent.target} />
                      ) : tab === COMMON_TAB ? (
                        <T context="rules every agent receives">Common</T>
                      ) : (
                        <T>Lead rules</T>
                      )
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={LEAD_TAB}>
                    <T>Lead rules</T>
                  </SelectItem>
                  <SelectGroup>
                    <SelectGroupLabel>
                      <T>Global rules</T>
                    </SelectGroupLabel>
                    <SelectItem value={COMMON_TAB}>
                      <T context="rules every agent receives">Common</T>
                    </SelectItem>
                    {agents.map(({ target }) => (
                      <SelectItem key={target.id} value={target.id}>
                        <TargetName environmentId={environmentId} target={target} />
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectPopup>
              </Select>
            </div>

            <div className="min-w-0">
              {tab === LEAD_TAB ? (
                <LeadRulesCard
                  environmentId={environmentId}
                  config={config}
                  leadFile={lead?.files[0] ?? null}
                  leadInFirstMessage={lead?.target.delivery === "firstMessage"}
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
              ) : agent !== null ? (
                <AgentRulesCard
                  environmentId={environmentId}
                  agent={agent}
                  config={config}
                  // What agents read now: the saved text, not a draft left on the Memory page.
                  personalMemory={server?.config.sharedRules ?? ""}
                  onChange={(text) => update({ perAgent: { [agent.target.id]: text } })}
                  onEditCommon={() => setTab(COMMON_TAB)}
                  onEditLead={() => setTab(LEAD_TAB)}
                  onOverwrite={organizer.overwrite}
                  onRetry={retryFiles}
                />
              ) : environmentId !== null && server !== null ? (
                <CommonRulesCard
                  environmentId={environmentId}
                  agents={agents}
                  config={config}
                  saved={server}
                  organizer={organizer}
                  busy={busy}
                  blocked={dirty && hasInvalidName}
                  undoBlocked={Object.keys(drafts).some(isDeclarationDraft)}
                  onChange={(commonRules) => update({ commonRules })}
                  onReviewModelChange={(reviewModel) => void saveMemorySettings({ reviewModel })}
                  onApply={() => void writing(organizer.apply)}
                  onUndo={() => void writing(organizer.undo)}
                  onOpenAgent={setTab}
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </VibeBossPage>
  );
}
