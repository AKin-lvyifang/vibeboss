import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RuleRef, VibeBossConfig, VibeBossReviewModel } from "@t3tools/contracts/vibeboss";
import { part, plural, T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  CombineIcon,
  CrownIcon,
  FilesIcon,
  RefreshCwIcon,
  Undo2Icon,
  UserIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { countLines, ruleLineChanges, ruleSentence } from "../../vibebossRuleLines";
import type { OrganizeStep } from "../../vibebossRulesFlow";
import { Button } from "../ui/button";
import { Group, GroupSeparator } from "../ui/group";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Progress, ProgressTrack } from "../ui/progress";
import { Textarea } from "../ui/textarea";
import { ReviewModelFields } from "./ReviewModelFields";
import { Delivery, Fold, RemovalLines, TargetName, type RuleAgent } from "./RulesCardParts";
import { useOrganizeModel, type useRulesOrganize } from "./useRulesOrganize";

type Organizer = ReturnType<typeof useRulesOrganize>;

/** "Organize into common", with the model it asks one click away. */
function OrganizeButton(props: {
  readonly environmentId: EnvironmentId;
  readonly model: ReturnType<typeof useOrganizeModel>;
  readonly reviewModel: VibeBossReviewModel | undefined;
  readonly primary?: boolean;
  readonly retry?: boolean;
  readonly disabled: boolean;
  readonly onStart: () => void;
  readonly onReviewModelChange: (next: VibeBossReviewModel) => void;
}) {
  const gt = useGT();
  const variant = props.primary ? "default" : "outline";
  return (
    <Group>
      <Button size="sm" variant={variant} disabled={props.disabled} onClick={props.onStart}>
        {props.retry ? <RefreshCwIcon /> : <CombineIcon />}
        {props.retry ? <T>Retry</T> : <T>Organize into common</T>}
      </Button>
      <GroupSeparator />
      <Popover>
        <PopoverTrigger
          render={
            <Button size="icon-sm" variant={variant} aria-label={gt`Model used to organize`} />
          }
        >
          <ChevronDownIcon />
        </PopoverTrigger>
        <PopoverPopup align="end" className="w-64">
          <div className="flex flex-col gap-2">
            <PopoverTitle>
              <T>Model used to organize</T>
            </PopoverTitle>
            <ReviewModelFields
              environmentId={props.environmentId}
              value={props.reviewModel}
              providers={props.model.providers}
              onChange={(next) => props.onReviewModelChange(props.model.complete(next))}
            />
          </div>
        </PopoverPopup>
      </Popover>
    </Group>
  );
}

function Centered({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-13 text-center text-sm">
      {children}
    </div>
  );
}

/** The model reports no progress, so the bar fills against a typical minute and never completes. */
function OrganizeProgress(props: {
  readonly step: Extract<OrganizeStep, { kind: "running" }>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a once-a-second clock for the elapsed time
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const { startedAt, model, agents } = props.step;
  const share = Math.min(0.95, 0.1 + Math.max(0, now - startedAt) / 60_000);
  return (
    <Centered>
      <div className="w-55 max-w-full">
        <Progress value={Math.round(share * 100)} aria-label={gt`Organizing the rules`}>
          <ProgressTrack className="h-1" />
        </Progress>
      </div>
      <p className="max-w-full wrap-anywhere">
        {gt`${{ model }} is reading the global rules of ${{ agents: agents.join("、") }}`}
      </p>
      <Button size="sm" variant="outline" onClick={props.onCancel}>
        <T>Cancel</T>
      </Button>
    </Centered>
  );
}

const SectionTitle = ({ children }: { readonly children: ReactNode }) => (
  <h3 className="border-t px-4 pt-3.5 pb-2 font-medium text-sm">{children}</h3>
);

/** Rows of "who: what they wrote", set apart from the next group by a rule. */
const Quotes = ({ children }: { readonly children: ReactNode }) => (
  <div className="grid gap-2 border-b px-4 py-3 text-sm last:border-b-0">{children}</div>
);

function Quote(props: {
  readonly who: ReactNode;
  readonly muted?: boolean;
  readonly children: string;
}) {
  return (
    <div className="grid grid-cols-1 items-start gap-x-3 gap-y-0.5 @xl:grid-cols-[7.5rem_minmax(0,1fr)]">
      {props.who}
      <span className={props.muted ? "text-muted-foreground wrap-anywhere" : "wrap-anywhere"}>
        {props.children}
      </span>
    </div>
  );
}

const IconName = (props: { readonly icon: ReactNode; readonly children: ReactNode }) => (
  <span className="flex min-w-0 items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0">
    {props.icon}
    <span className="truncate">{props.children}</span>
  </span>
);

const CommonName = () => (
  <IconName icon={<FilesIcon />}>
    <T context="rules every agent receives">Common</T>
  </IconName>
);

/** What the model proposes: nothing is saved until it is confirmed here. */
function OrganizePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<RuleAgent>;
  readonly config: VibeBossConfig;
  readonly step: Extract<OrganizeStep, { kind: "preview" }>;
  readonly busy: boolean;
  readonly onEdit: (common: string) => void;
  readonly onRestart: () => void;
  readonly onCancel: () => void;
  readonly onApply: () => void;
}) {
  const gt = useGT();
  const { result, common, error } = props.step;
  const targetOf = (id: string) => props.agents.find((agent) => agent.target.id === id)?.target;
  const who = (ref: RuleRef) => {
    const target = targetOf(ref.id);
    if (target !== undefined) {
      return <TargetName environmentId={props.environmentId} target={target} />;
    }
    if (ref.id === "lead") {
      return (
        <IconName icon={<CrownIcon />}>
          <T>Lead rules</T>
        </IconName>
      );
    }
    if (ref.id === "personal") {
      return (
        <IconName icon={<UserIcon />}>
          <T>Personal memory</T>
        </IconName>
      );
    }
    return ref.id === "common" ? <CommonName /> : <span className="truncate">{ref.id}</span>;
  };
  const key = (refs: ReadonlyArray<RuleRef>) => refs.map((ref) => `${ref.id}:${ref.line}`).join();
  const changes = result.changes.filter((change) => change.remove.length > 0);
  const conflicts =
    result.conflicts.length === 0 ? null : (
      <>
        <SectionTitle>
          <T>Contradicting each other, left where they are</T>
        </SectionTitle>
        {result.conflicts.map((group) => (
          <Quotes key={key(group.from)}>
            {group.from.map((ref) => (
              <Quote key={`${ref.id}:${ref.line}`} who={who(ref)}>
                {ruleSentence(ref.text)}
              </Quote>
            ))}
          </Quotes>
        ))}
      </>
    );

  if (changes.length === 0) {
    return (
      <>
        <Centered>
          <p>
            <T>Nothing with the same meaning was found</T>
          </p>
          <Button size="sm" variant="outline" onClick={props.onCancel}>
            <T>Back</T>
          </Button>
        </Centered>
        {conflicts}
      </>
    );
  }

  return (
    <>
      <div className="flex min-h-10 flex-wrap items-center gap-2 border-b py-1.5 pr-2.5 pl-4 text-sm">
        <span className="min-w-0 flex-1">
          <T>Confirm the new common rules</T>
        </span>
        <Button size="sm" variant="ghost" disabled={props.busy} onClick={props.onRestart}>
          <RefreshCwIcon />
          <T>Organize again</T>
        </Button>
      </div>
      <div className="p-3">
        <Textarea
          aria-label={gt`New common rules`}
          fill
          className="h-96"
          value={common}
          disabled={props.busy}
          onChange={(event) => props.onEdit(event.target.value)}
        />
      </div>
      {result.merged.length === 0 ? null : (
        <>
          <SectionTitle>
            <T>Worded differently, merged into one</T>
          </SectionTitle>
          {result.merged.map((group) => (
            <Quotes key={key(group.from)}>
              {group.from.map((ref) => (
                <Quote key={`${ref.id}:${ref.line}`} who={who(ref)} muted>
                  {ruleSentence(ref.text)}
                </Quote>
              ))}
              <Quote who={<CommonName />}>{ruleSentence(group.text)}</Quote>
            </Quotes>
          ))}
        </>
      )}
      {conflicts}
      <SectionTitle>
        <T>Deleted from each agent's global rules</T>
      </SectionTitle>
      {changes.map((change) => {
        const target = targetOf(change.targetId);
        const { removed } = ruleLineChanges(
          props.config.perAgent[change.targetId] ?? "",
          change.remaining,
        );
        const gone = change.remove.length;
        const kept = countLines(change.remaining);
        return (
          <Fold
            key={change.targetId}
            label={
              target === undefined ? (
                <span className="truncate">{change.targetId}</span>
              ) : (
                <TargetName environmentId={props.environmentId} target={target} />
              )
            }
            detail={
              <span className="ml-auto text-right text-muted-foreground text-xs">
                {kept === 0
                  ? gt`${plural({ gone }, { one: part`${{ gone }} line`, other: part`${{ gone }} lines` })} deleted, nothing kept`
                  : gt`${plural({ gone }, { one: part`${{ gone }} line`, other: part`${{ gone }} lines` })} deleted, ${{ kept }} kept`}
              </span>
            }
          >
            <RemovalLines remaining={change.remaining} removed={removed} />
          </Fold>
        );
      })}
      <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
        {error === null ? null : (
          <p role="alert" className="min-w-0 flex-1 basis-56 text-destructive text-sm">
            {error}
          </p>
        )}
        <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
        <Button size="sm" disabled={props.busy} onClick={props.onApply}>
          <T>Write to common and delete the old text</T>
        </Button>
      </div>
    </>
  );
}

/** The rules every agent receives, and organizing the agents' own rules into them. */
export function CommonRulesCard(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<RuleAgent>;
  /** The rules as the page shows them, unsaved edits included. */
  readonly config: VibeBossConfig;
  /** What is saved now, which a proposal was made from. */
  readonly saved: { readonly config: VibeBossConfig; readonly configVersion: string };
  readonly organizer: Organizer;
  readonly busy: boolean;
  /** Something on the page cannot be saved, and organizing saves first. */
  readonly blocked: boolean;
  readonly undoBlocked: boolean;
  readonly onChange: (common: string) => void;
  readonly onReviewModelChange: (next: VibeBossReviewModel) => void;
  readonly onApply: () => void;
  readonly onUndo: () => void;
  readonly onOpenAgent: (targetId: string) => void;
}) {
  const gt = useGT();
  const { environmentId, agents, config, organizer } = props;
  const [writing, setWriting] = useState(false);
  const model = useOrganizeModel(environmentId, config.reviewModel);
  const common = config.commonRules ?? "";
  const declared = agents.filter((agent) => (config.perAgent[agent.target.id] ?? "").trim() !== "");
  const start = () =>
    void organizer.start(
      model.label,
      declared.map((agent) => agent.target.label),
    );
  const organize = (look: { readonly primary?: boolean; readonly retry?: boolean }) => (
    <OrganizeButton
      environmentId={environmentId}
      model={model}
      reviewModel={config.reviewModel}
      disabled={props.busy || props.blocked}
      onStart={start}
      onReviewModelChange={props.onReviewModelChange}
      {...look}
    />
  );

  const { step } = organizer;
  if (step !== null) {
    return (
      <div className="overflow-hidden rounded-xl border">
        {step.kind === "running" ? (
          <OrganizeProgress step={step} onCancel={organizer.cancel} />
        ) : step.kind === "failed" ? (
          <Centered>
            <div className="max-w-full">
              <p>
                <T>Not organized. Nothing was changed.</T>
              </p>
              <p role="alert" className="mt-1 text-muted-foreground text-xs wrap-anywhere">
                {step.message}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {organize({ retry: true })}
              <Button size="sm" variant="ghost" onClick={organizer.cancel}>
                <T>Back</T>
              </Button>
            </div>
          </Centered>
        ) : (
          <OrganizePreview
            environmentId={environmentId}
            agents={agents}
            config={props.saved.config}
            step={step}
            busy={props.busy}
            onEdit={organizer.edit}
            onRestart={start}
            onCancel={organizer.cancel}
            onApply={props.onApply}
          />
        )}
      </div>
    );
  }

  const undo =
    organizer.lastRun !== null && organizer.lastRun.configVersion === props.saved.configVersion
      ? organizer.lastRun
      : null;
  const empty =
    common.trim() === "" &&
    !writing &&
    undo === null &&
    config.commonRules === props.saved.config.commonRules;

  return (
    <div className="overflow-hidden rounded-xl border">
      {empty ? (
        <Centered>
          <p>
            {declared.length > 1 ? (
              gt`${{ count: declared.length }} agents each have their own global rules`
            ) : (
              <T>No common rules</T>
            )}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {declared.length > 1 ? organize({ primary: true }) : null}
            <Button size="sm" variant="ghost" onClick={() => setWriting(true)}>
              <T context="common rules">Write manually</T>
            </Button>
          </div>
        </Centered>
      ) : (
        <>
          <div className="flex min-h-10 flex-wrap items-center gap-2 border-b py-1.5 pr-2.5 pl-4 text-xs">
            <span className="min-w-0 flex-1 basis-32">
              {undo === null ? (
                <T>Every agent receives this.</T>
              ) : (
                gt`Written to the common rules, and the old text deleted from ${plural({ count: undo.agents }, { one: part`${{ count: undo.agents }} agent`, other: part`${{ count: undo.agents }} agents` })}.`
              )}
            </span>
            {undo === null ? null : (
              <Button
                size="sm"
                variant="ghost"
                disabled={props.busy || props.undoBlocked}
                onClick={props.onUndo}
              >
                <Undo2Icon />
                <T context="take back organizing the rules">Undo</T>
              </Button>
            )}
            {organize({})}
          </div>
          <div className="p-3">
            <Textarea
              aria-label={gt`Common rules`}
              fill
              className="h-96"
              value={common}
              autoFocus={writing && common === ""}
              onChange={(event) => props.onChange(event.target.value)}
            />
          </div>
        </>
      )}
      <div className="border-t py-1.5">
        {agents.map((agent) => (
          <button
            key={agent.target.id}
            type="button"
            onClick={() => props.onOpenAgent(agent.target.id)}
            className="grid min-h-9 w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-1.5 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @xl:grid-cols-[9.5rem_minmax(0,1fr)_auto] @xl:py-1"
          >
            <TargetName environmentId={environmentId} target={agent.target} />
            <span className="@max-xl:col-span-full @max-xl:row-start-2 min-w-0">
              <Delivery agent={agent} />
            </span>
            <span className="text-warning text-xs">
              {agent.unwritten.length > 0 ? (
                <T>File not written</T>
              ) : agent.external.length > 0 ? (
                <T>File changed elsewhere</T>
              ) : null}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
