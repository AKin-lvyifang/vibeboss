import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import { T, useGT } from "gt-react";
import { PuzzleIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import { ApprovalText } from "../chat/ApprovalText";
import { Button } from "../ui/button";
import { ServiceIcon } from "./community/ServiceIcon";
import { usePlugins, usePluginText } from "./plugins/usePlugins";
import { serviceCall } from "./serviceApproval";

const FALLBACK = [{ decision: "decline" }, { decision: "accept" }] as const;
const ORDER: ReadonlyArray<ProviderApprovalDecision> = ["acceptForSession", "decline", "accept"];

/** What a service plugin is about to change, with the call exactly as the agent made it. */
export function ServiceApprovalCard({
  environmentId,
  approval,
  disabled,
  respond,
  children,
}: {
  environmentId: EnvironmentId;
  approval: ThreadPendingApproval;
  disabled: boolean;
  /** Unset where this view cannot answer. */
  respond: ((decision: ProviderApprovalDecision) => void) | undefined;
  children?: ReactNode;
}) {
  const gt = useGT();
  const text = usePluginText();
  const { services } = usePlugins(environmentId);
  const plugin = services.find(({ plugin }) =>
    [plugin.name.en, plugin.name.zh].includes(approval.appName ?? ""),
  )?.plugin;
  const app = plugin ? text(plugin.name) : (approval.appName ?? "");
  const { tool, rows, raw } = serviceCall(approval.detail ?? "");
  const always = approval.reason === "service-always";
  const title = always
    ? gt`${{ app }} wants to run a sensitive action`
    : gt`${{ app }} wants to make a change`;
  const labels: Partial<Record<ProviderApprovalDecision, string>> = {
    accept: gt({ context: "verb, agrees to a plugin's action" })`Confirm`,
    decline: gt({ context: "verb, response to an approval request" })`Decline`,
    acceptForSession: gt`Allow for this thread`,
  };
  const offered = approval.options ?? FALLBACK;
  const decisions = ORDER.filter((decision) =>
    offered.some((option) => option.decision === decision),
  );
  return (
    <div
      role="group"
      aria-label={title}
      data-v2-item-type="approval_request"
      className="@container/service my-1.5 flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-4 text-sm"
    >
      <div className="flex min-w-0 items-center gap-2.5 font-medium">
        {plugin ? (
          <ServiceIcon plugin={plugin} className="size-5.5 shrink-0" />
        ) : (
          <PuzzleIcon className="size-5.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 wrap-anywhere">{title}</span>
      </div>
      {children}
      <dl className="grid min-w-0 gap-2">
        {[[gt`Action`, tool] as const, ...rows].map(([key, value], index) => (
          // oxlint-disable-next-line react/no-array-index-key -- one call never reorders, and an argument may be named like the action row
          <div key={index} className="grid min-w-0 grid-cols-3 gap-3 @md/service:grid-cols-6">
            <dt className="min-w-0 text-muted-foreground wrap-anywhere">{key}</dt>
            <dd className="col-span-2 min-w-0 @md/service:col-span-5">
              <ApprovalText text={value} label={key} className="font-sans! text-sm" />
            </dd>
          </div>
        ))}
      </dl>
      {raw ? <ApprovalText text={raw} label={gt`Details`} /> : null}
      {always ? (
        <p className="flex items-start gap-2 text-warning-foreground">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <T>This may not be reversible. Check the details before you confirm.</T>
        </p>
      ) : null}
      {approval.responseCapability !== "live" ? (
        <p className="text-warning-foreground">
          <T>Provider process is gone. Interrupt or restart the run to respond.</T>
        </p>
      ) : respond ? (
        <div className="flex flex-wrap justify-end gap-2">
          {decisions.map((decision) => (
            <Button
              key={decision}
              disabled={disabled}
              variant={
                decision === "accept"
                  ? "default"
                  : decision === "acceptForSession"
                    ? "ghost"
                    : "outline"
              }
              className={cn(
                decision === "acceptForSession"
                  ? "@max-md/service:order-last @max-md/service:w-full"
                  : "@max-md/service:flex-1",
              )}
              onClick={() => respond(decision)}
            >
              {labels[decision]}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
