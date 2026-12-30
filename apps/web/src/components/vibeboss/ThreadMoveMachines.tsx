import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadHandoffOption } from "@t3tools/contracts/rpc";
import { T, useGT, useMessages } from "gt-react";

import { useEnvironmentMachines } from "~/state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Radio, RadioGroup } from "../ui/radio-group";
import { threadMoveMachineReason } from "./ThreadMoveContents";

/** Linked machines to continue a thread on. None is chosen until the user picks. */
export function ThreadMoveMachines({
  options,
  value,
  onChange,
}: {
  readonly options: ReadonlyArray<ThreadHandoffOption>;
  readonly value: EnvironmentId | undefined;
  readonly onChange: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const machines = useEnvironmentMachines();
  return (
    <div className="flex flex-col gap-2">
      <span className="font-medium text-sm">
        <T>Destination machine</T>
      </span>
      <RadioGroup
        className="-mx-3"
        aria-label={gt`Destination machine`}
        value={value ?? ""}
        onValueChange={(next) => onChange(next as EnvironmentId)}
      >
        <div>
          {options.map((option) => (
            <label
              key={option.environmentId}
              className="flex h-12 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm hover:bg-muted has-data-checked:bg-accent has-data-disabled:cursor-default has-data-disabled:bg-transparent has-data-disabled:text-muted-foreground"
            >
              <EnvironmentMachineIcon
                kind={machines.get(option.environmentId) ?? "server"}
                className="size-5 shrink-0"
                strokeWidth={1.5}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
              {option.reasonCode === undefined ? null : (
                <span className="shrink-0 text-xs">
                  {threadMoveMachineReason(option.reasonCode, m)}
                </span>
              )}
              <Radio value={option.environmentId} disabled={option.reasonCode !== undefined} />
            </label>
          ))}
        </div>
      </RadioGroup>
    </div>
  );
}
