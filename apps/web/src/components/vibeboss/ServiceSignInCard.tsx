import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServiceInstalled } from "@t3tools/contracts/vibebossServicePlugins";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { use, type ReactNode } from "react";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { WorkLogRow } from "../chat/WorkLog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { ServiceSignInProgress } from "./community/ServiceDialog";
import { pendingSignIn } from "./community/services";
import { useServiceSignIn } from "./community/useServiceSignIn";
import { ServiceIcon } from "./community/ServiceIcon";
import { usePlugins, usePluginText } from "./plugins/usePlugins";
import css from "./community/Community.module.css";

/** A sign-in notice about a service plugin gets the plugin's own card; any other keeps its row. */
export function ServiceSignInNotice({
  threadId,
  server,
  children,
}: {
  threadId: ThreadId;
  server: string;
  children: ReactNode;
}) {
  const { activeThreadEnvironmentId: environmentId } = use(TimelineRowCtx);
  const { services } = usePlugins(environmentId);
  const entry = services.find(({ serverName }) => serverName === server);
  return entry ? (
    <ServiceSignInCard environmentId={environmentId} threadId={threadId} entry={entry} />
  ) : (
    children
  );
}

function ServiceSignInCard({
  environmentId,
  threadId,
  entry,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  entry: ServiceInstalled;
}) {
  const gt = useGT();
  const text = usePluginText();
  const navigate = useNavigate();
  const flow = useServiceSignIn(environmentId, threadId);
  const { plugin } = entry;
  const { attempt, ended } = flow;
  const name = text(plugin.name);
  const pending = pendingSignIn(entry);
  const icon = <ServiceIcon plugin={plugin} className="size-4" />;
  if (!pending)
    return (
      <WorkLogRow
        data-v2-item-type="system_notice"
        icon={icon}
        label={
          <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-sm">
            <span className="truncate">
              {entry.status === "signed-in"
                ? gt`Signed in to ${{ name }}`
                : entry.status === "key-saved"
                  ? gt`${{ name }} key saved`
                  : gt`${{ name }} is unavailable`}
            </span>
            {entry.status === "signed-in" || entry.status === "key-saved" ? (
              <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
            ) : null}
          </span>
        }
      >
        {ended?.waits ? (
          <p className="text-muted-foreground text-sm">
            <T>Threads in progress can use it once their agent starts a new session.</T>
          </p>
        ) : null}
      </WorkLogRow>
    );
  return (
    <div
      data-v2-item-type="system_notice"
      className="my-1.5 flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-4 text-sm"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <ServiceIcon plugin={plugin} className="size-5.5 shrink-0" />
        <span className="min-w-0 flex-1 font-medium wrap-anywhere">
          {pending === "key"
            ? gt`${{ name }} needs a key`
            : entry.status === "expired"
              ? gt`${{ name }} sign-in expired`
              : gt`${{ name }} needs a sign-in`}
        </span>
        <Button
          size="sm"
          disabled={!flow.canBegin(plugin) || !!attempt}
          onClick={() =>
            pending === "key"
              ? void navigate({
                  to: "/community",
                  search: { tab: "plugins", plugin: plugin.id, environmentId },
                })
              : void flow.begin(plugin)
          }
        >
          {attempt ? <Spinner /> : null}
          {pending === "key"
            ? gt`Enter key`
            : attempt
              ? gt`Signing in`
              : entry.status === "expired"
                ? gt`Sign in again`
                : gt`Sign in`}
        </Button>
      </div>
      {attempt ? (
        <div className={css.accountBody}>
          <ServiceSignInProgress flow={flow} />
        </div>
      ) : ended?.problem ? (
        <p role="alert" className="text-destructive-foreground">
          {ended.problem}
        </p>
      ) : pending === "login" ? (
        <p className="text-muted-foreground">
          <T>The current task continues after you sign in.</T>
        </p>
      ) : null}
    </div>
  );
}
