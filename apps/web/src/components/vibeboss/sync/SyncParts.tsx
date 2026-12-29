import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../../lib/utils";
import { useEnvironments } from "../../../state/environments";
import { EnvironmentMachineIcon } from "../../EnvironmentMachineIcon";

export function SyncMachineIcon(props: { readonly environmentId: EnvironmentId }) {
  const { environments } = useEnvironments();
  const environment = environments.find(
    (candidate) => candidate.environmentId === props.environmentId,
  );
  return (
    <EnvironmentMachineIcon
      kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
      className="size-3.5 shrink-0"
    />
  );
}

/** One thing to know before going on, in a side panel. */
export function SyncNote(props: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly children: ReactNode;
  readonly warn?: boolean;
}) {
  const Icon = props.icon;
  return (
    <div className="flex gap-3">
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          props.warn ? "text-warning-foreground" : "text-muted-foreground",
        )}
      />
      <div className="min-w-0 flex-1">
        <h3 className={cn("font-medium text-sm", props.warn && "text-warning-foreground")}>
          {props.title}
        </h3>
        <p className="mt-1 text-muted-foreground text-xs leading-relaxed">{props.children}</p>
      </div>
    </div>
  );
}

export function SyncEmpty(props: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  const Icon = props.icon;
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-9 text-center">
      <Icon aria-hidden className="size-6 text-muted-foreground" />
      <p className="font-medium text-sm">{props.title}</p>
      {props.children === undefined ? null : (
        <p className="text-muted-foreground text-xs">{props.children}</p>
      )}
    </div>
  );
}
