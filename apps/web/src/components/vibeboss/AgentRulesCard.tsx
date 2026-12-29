import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VibeBossConfig, VibeBossRuleFile } from "@t3tools/contracts/vibeboss";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { ruleLineChanges } from "../../vibebossRuleLines";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Delivery, FileChangesFold, FilePath, TextFold, type RuleAgent } from "./RulesCardParts";

const linkClass =
  "shrink-0 cursor-pointer text-muted-foreground text-xs underline-offset-2 hover:text-foreground hover:underline";

function EditLink(props: { readonly label: string; readonly onClick: () => void }) {
  return (
    <button type="button" className={linkClass} aria-label={props.label} onClick={props.onClick}>
      <T context="open these rules to edit them">Edit</T>
    </button>
  );
}

/** Something about one of the agent's files that needs the user, with its one action. */
function FileNotice(props: {
  readonly file: VibeBossRuleFile;
  readonly showPath: boolean;
  readonly action: ReactNode;
  readonly onAction: () => Promise<unknown>;
  readonly children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-2 border-b px-4 py-1.5 text-sm">
      <div className="min-w-0 flex-1 basis-36">
        {props.children}
        {props.showPath ? <FilePath path={props.file.agentPath} /> : null}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void props.onAction().finally(() => setBusy(false));
        }}
      >
        {props.action}
      </Button>
    </div>
  );
}

/** One agent's own global rules, between the shared texts its file also carries. */
export function AgentRulesCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly agent: RuleAgent;
  /** The rules as the page shows them, unsaved edits included. */
  readonly config: VibeBossConfig;
  readonly personalMemory: string;
  readonly onChange: (text: string) => void;
  readonly onEditCommon: () => void;
  readonly onEditLead: () => void;
  readonly onOverwrite: (file: VibeBossRuleFile) => Promise<void>;
  readonly onRetry: () => Promise<void>;
}) {
  const gt = useGT();
  const fieldId = useId();
  const { agent, config } = props;
  const { target } = agent;
  const several = agent.files.length > 1;
  return (
    <div className="overflow-hidden rounded-xl border">
      <p className="flex min-h-10 items-center border-b bg-muted/40 px-4 py-1.5 text-muted-foreground text-xs">
        {gt`Global instructions for ${{ agent: target.label }}, read automatically when a new conversation starts.`}
      </p>
      {agent.unwritten.map((file) => (
        <FileNotice
          key={file.fileId}
          file={file}
          showPath={several}
          action={<T>Retry</T>}
          onAction={props.onRetry}
        >
          {gt`${{ agent: target.label }}'s file was not written, so it does not have the latest rules.`}
        </FileNotice>
      ))}
      {agent.external.map((file) => (
        <div key={file.fileId}>
          <FileNotice
            file={file}
            showPath={several}
            action={<T>Overwrite with what is here</T>}
            onAction={() => props.onOverwrite(file)}
          >
            <T>This file was changed elsewhere and does not match what is here.</T>
          </FileNotice>
          <FileChangesFold changes={ruleLineChanges(file.generated, file.current)} />
        </div>
      ))}
      <TextFold
        label={<T>Personal memory</T>}
        text={props.personalMemory}
        action={
          <Link to="/settings/memory" search={{ tab: "personal" }} className={linkClass}>
            <T>Edit on the Memory page</T>
          </Link>
        }
      />
      <TextFold
        label={<T>Common rules</T>}
        text={config.commonRules ?? ""}
        action={<EditLink label={gt`Edit common rules`} onClick={props.onEditCommon} />}
      />
      <div className="p-3">
        <div className="mx-1 mb-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <label htmlFor={fieldId} className="text-sm">
            {gt`Global rules for ${{ agent: target.label }}`}
          </label>
          <Delivery agent={agent} />
        </div>
        <Textarea
          id={fieldId}
          fill
          className="h-50"
          placeholder={gt`Only applies to ${{ agent: target.label }}`}
          value={config.perAgent[target.id] ?? ""}
          onChange={(event) => props.onChange(event.target.value)}
        />
      </div>
      {target.isLead ? (
        <TextFold
          line="top"
          label={<T>Lead rules</T>}
          text={config.leadRules}
          action={<EditLink label={gt`Edit lead rules`} onClick={props.onEditLead} />}
        />
      ) : null}
    </div>
  );
}
