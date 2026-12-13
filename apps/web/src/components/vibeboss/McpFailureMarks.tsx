import type { EnvironmentId, McpStartupFailure } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CircleAlertIcon } from "lucide-react";

import { McpSessionSignIn } from "../chat/McpSignInAction";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface ShownMcpFailure {
  readonly name: string;
  readonly instanceId: string;
  /** The agent's name as the page shows it. */
  readonly agent: string;
  readonly signIn?: McpStartupFailure["signIn"];
}

const agentsOf = (failures: ReadonlyArray<ShownMcpFailure>) =>
  [...new Set(failures.map((failure) => failure.agent))].join(", ");

function SignIns(props: {
  environmentId: EnvironmentId;
  failures: ReadonlyArray<ShownMcpFailure>;
}) {
  return props.failures.map((failure) =>
    failure.signIn ? (
      <McpSessionSignIn
        key={failure.instanceId}
        environmentId={props.environmentId}
        server={failure.name}
        target={failure.signIn}
      />
    ) : null,
  );
}

/** Red mark on a row whose server an agent failed to start, with its sign-in when it needs one. */
export function McpFailureBadge(props: {
  environmentId: EnvironmentId;
  failures: ReadonlyArray<ShownMcpFailure> | undefined;
}) {
  const gt = useGT();
  if (!props.failures?.length) return null;
  return (
    <>
      <SharedTooltipTrigger
        label={gt`${{ agent: agentsOf(props.failures) }} couldn't start it`}
        render={<span />}
      >
        <Badge variant="error">
          <CircleAlertIcon />
          <T context="badge: an agent failed to start this MCP server">Not started</T>
        </Badge>
      </SharedTooltipTrigger>
      <span className="text-xs">
        <SignIns environmentId={props.environmentId} failures={props.failures} />
      </span>
    </>
  );
}

/** Failures of servers the page has no row for, such as ones a project defines. */
export function McpFailureNotice(props: {
  environmentId: EnvironmentId;
  failures: ReadonlyArray<ShownMcpFailure>;
}) {
  if (props.failures.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-destructive/30 bg-destructive/4 px-4 py-2 text-sm">
      <span className="flex items-center gap-1.5 text-destructive-foreground">
        <CircleAlertIcon className="size-4" />
        <T>Not started</T>
      </span>
      {props.failures.map((failure) => (
        <span key={`${failure.instanceId}:${failure.name}`} className="flex items-center gap-2">
          <span>{failure.name}</span>
          <span className="text-muted-foreground text-xs">{failure.agent}</span>
          <SignIns environmentId={props.environmentId} failures={[failure]} />
        </span>
      ))}
    </div>
  );
}
