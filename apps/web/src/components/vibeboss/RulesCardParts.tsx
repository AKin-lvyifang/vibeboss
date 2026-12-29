import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { RuleTarget, VibeBossRuleFile } from "@t3tools/contracts/vibeboss";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentProviders } from "../../state/environments";
import { countLines, type RuleLineChanges } from "../../vibebossRuleLines";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ProviderIcon } from "./VibeBossShared";

/** One agent on the Rules page with the files VibeBoss writes for it. */
export interface RuleAgent {
  readonly target: RuleTarget;
  readonly files: ReadonlyArray<VibeBossRuleFile>;
  /** Files changed outside VibeBoss, left alone until the user overwrites them. */
  readonly external: ReadonlyArray<VibeBossRuleFile>;
  readonly unwritten: ReadonlyArray<VibeBossRuleFile>;
}

export function ruleAgents(
  state: {
    readonly targets: ReadonlyArray<RuleTarget>;
    readonly files: ReadonlyArray<VibeBossRuleFile>;
  },
  unwritten: ReadonlyArray<string>,
  homeDirectory: string | undefined,
): ReadonlyArray<RuleAgent> {
  const inHome = (path: string) =>
    homeDirectory &&
    /^[\\/]/.test(path.slice(homeDirectory.length)) &&
    path.startsWith(homeDirectory)
      ? `~${path.slice(homeDirectory.length)}`
      : path;
  return state.targets.map((target) => {
    const files = state.files
      .filter((file) => file.targetId === target.id)
      .map((file) => ({ ...file, agentPath: inHome(file.agentPath) }));
    return {
      target,
      files,
      external: files.filter((file) => file.status === "external"),
      unwritten: files.filter(
        (file) =>
          file.status === "error" || (file.status === "outdated" && unwritten.includes(file.path)),
      ),
    };
  });
}

function TargetIcon(props: {
  readonly environmentId: EnvironmentId | null;
  readonly target: RuleTarget;
}) {
  const { environmentId, target } = props;
  const byEnvironment = useEnvironmentProviders();
  const provider =
    environmentId === null
      ? undefined
      : byEnvironment
          .get(environmentId)
          ?.find((item) => target.providerInstanceIds.includes(item.instanceId));
  return provider === undefined ? (
    <ProviderInstanceIcon
      driverKind={target.driver as ProviderDriverKind}
      displayName={target.label}
    />
  ) : (
    <ProviderIcon provider={provider} environmentId={environmentId} />
  );
}

export function TargetName(props: {
  readonly environmentId: EnvironmentId | null;
  readonly target: RuleTarget;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <TargetIcon {...props} />
      <span className="truncate" dir="auto">
        {props.target.label}
      </span>
    </span>
  );
}

/** Folder in muted text, file name in full, so the user sees exactly which file is written. */
export function FilePath({ path }: { readonly path: string }) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  return (
    <span className="block min-w-0 truncate font-mono text-xs">
      <span className="text-muted-foreground">{path.slice(0, cut)}</span>
      {path.slice(cut)}
    </span>
  );
}

export function FirstMessageNote() {
  return (
    <span className="min-w-0 text-muted-foreground text-xs">
      <T>Sent with a conversation's first message. Only applies inside VibeBoss.</T>
    </span>
  );
}

/** Where an agent gets its rules: the files it reads, or a conversation's first message. */
export function Delivery({ agent }: { readonly agent: RuleAgent }) {
  if (agent.target.delivery === "firstMessage") return <FirstMessageNote />;
  return (
    <span className="flex min-w-0 flex-col">
      {agent.files.map((file) => (
        <FilePath key={file.fileId} path={file.agentPath} />
      ))}
    </span>
  );
}

/** A row that opens to read-only text, closed until asked. */
export function Fold(props: {
  readonly label: ReactNode;
  /** Beside the label, at the end of the row. */
  readonly detail?: ReactNode;
  /** A link of its own at the end of the row. */
  readonly action?: ReactNode;
  /** The side its dividing line is on. */
  readonly line?: "top" | "bottom";
  readonly children: ReactNode;
}) {
  return (
    <div className={props.line === "top" ? "border-t" : "border-b"}>
      <Collapsible>
        <div className="flex items-center gap-2 pr-3 pl-4 text-sm">
          <CollapsibleTrigger className="group/fold flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open/fold:rotate-90" />
            {props.label}
            {props.detail}
          </CollapsibleTrigger>
          {props.action}
        </div>
        <CollapsiblePanel>
          <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap pr-4 pb-3 pl-9.5 font-mono text-muted-foreground text-xs leading-6 wrap-anywhere">
            {props.children}
          </pre>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

/** A `Fold` over a rule text with its line count; nothing when the text is empty. */
export function TextFold(props: {
  readonly label: ReactNode;
  readonly text: string;
  readonly action?: ReactNode;
  readonly line?: "top" | "bottom";
}) {
  const gt = useGT();
  const count = countLines(props.text);
  if (count === 0) return null;
  return (
    <Fold
      label={props.label}
      detail={
        <span className="shrink-0 text-muted-foreground text-xs">
          {gt`${plural({ count }, { one: part`${{ count }} line`, other: part`${{ count }} lines` })}`}
        </span>
      }
      action={props.action}
      line={props.line ?? "bottom"}
    >
      {props.text.trim()}
    </Fold>
  );
}

function LineBlock(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <span className="block not-first:mt-4">
      <span className="block font-medium text-foreground">{props.title}</span>
      {props.children}
    </span>
  );
}

const Struck = ({ lines }: { readonly lines: ReadonlyArray<string> }) => (
  <s className="block">{lines.join("\n")}</s>
);

/** What an agent keeps and loses when its rules move into the common ones. */
export function RemovalLines(props: {
  readonly remaining: string;
  readonly removed: ReadonlyArray<string>;
}) {
  return (
    <>
      {props.remaining.trim() === "" ? null : (
        <LineBlock title={<T context="heading over rule lines that stay">Kept</T>}>
          {props.remaining.trim()}
        </LineBlock>
      )}
      <LineBlock title={<T context="heading over rule lines that are deleted">Deleted</T>}>
        <Struck lines={props.removed} />
      </LineBlock>
    </>
  );
}

/** How a file changed elsewhere differs from what VibeBoss would write. */
export function FileChangesFold({ changes }: { readonly changes: RuleLineChanges }) {
  const gt = useGT();
  const { added, removed, changed } = changes;
  const count =
    added.length +
    removed.length +
    changed.reduce((sum, item) => sum + Math.max(item.before.length, item.after.length), 0);
  if (count === 0) return null;
  const onlyAdded = removed.length === 0 && changed.length === 0;
  return (
    <Fold
      label={
        <span className="min-w-0">
          {onlyAdded ? (
            <T>Extra content in the file</T>
          ) : (
            <T>Where the file differs from what is here</T>
          )}
        </span>
      }
      detail={
        <span className="shrink-0 text-muted-foreground text-xs">
          {gt`${plural({ count }, { one: part`${{ count }} line`, other: part`${{ count }} lines` })}`}
        </span>
      }
    >
      {onlyAdded ? (
        added.join("\n")
      ) : (
        <>
          {added.length === 0 ? null : (
            <LineBlock title={<T context="heading over lines a file has extra">Added</T>}>
              {added.join("\n")}
            </LineBlock>
          )}
          {removed.length === 0 ? null : (
            <LineBlock title={<T context="heading over rule lines that are deleted">Deleted</T>}>
              <Struck lines={removed} />
            </LineBlock>
          )}
          {changed.length === 0 ? null : (
            <LineBlock title={<T context="heading over rule lines that were reworded">Changed</T>}>
              {changed.map((item) => (
                <span key={item.before.join("\n") + item.after.join("\n")} className="block">
                  <Struck lines={item.before} />
                  <span className="block">{item.after.join("\n")}</span>
                </span>
              ))}
            </LineBlock>
          )}
        </>
      )}
    </Fold>
  );
}
