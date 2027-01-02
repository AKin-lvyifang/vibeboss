import { ChevronRightIcon, LoaderCircleIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  SettingsInertControl,
  useSettingsSearchTarget,
} from "~/components/settings/settingsLayout";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";

const line = "flex min-h-13 w-full flex-wrap items-center gap-3 px-4 py-3 text-left outline-none";
const titleClass =
  "min-w-0 flex-[1_1_9.375rem] font-medium text-foreground text-sm leading-5.25 wrap-anywhere";
/** Every pixel counts for the table of steps, so these pages keep narrower margins on a phone. */
export const PHONE_MARGINS = "max-sm:px-3 max-sm:pt-4 max-sm:pb-10";
export const quiet = "text-muted-foreground text-xs";

function LineTitle(props: { readonly title: ReactNode; readonly description?: ReactNode }) {
  return (
    <div className={titleClass}>
      <h3>{props.title}</h3>
      {props.description ? (
        <p className="mt-1 font-normal text-muted-foreground text-xs leading-4.5">
          {props.description}
        </p>
      ) : null}
    </div>
  );
}

/** One setting. The control drops to its own line only when it no longer fits beside the title. */
export function SettingLine({
  id,
  icon,
  title,
  description,
  locked,
  children,
}: {
  readonly id?: string;
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  /** Why the control cannot be used right now. Shown on hover and keyboard focus. */
  readonly locked?: string | undefined;
  readonly children?: ReactNode;
}) {
  const target = useSettingsSearchTarget<HTMLDivElement>(id);
  return (
    <div
      id={id}
      ref={target}
      tabIndex={id === undefined ? undefined : -1}
      data-slot="settings-row"
      className={cn(line, "rounded-xl")}
    >
      {icon ? <span className="-me-0.5 flex shrink-0 empty:hidden">{icon}</span> : null}
      <LineTitle title={title} description={description} />
      {locked === undefined ? (
        children
      ) : (
        <SettingsInertControl reason={locked}>{children}</SettingsInertControl>
      )}
    </div>
  );
}

/** A whole row that opens another page. */
export function SettingLink(props: {
  readonly id?: string;
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly detail: ReactNode;
  readonly onOpen: () => void;
}) {
  const target = useSettingsSearchTarget<HTMLButtonElement>(props.id);
  return (
    <button
      id={props.id}
      ref={target}
      type="button"
      onClick={props.onOpen}
      className={cn(
        line,
        "cursor-pointer flex-nowrap rounded-xl focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
    >
      <span className="-me-0.5 flex shrink-0 empty:hidden">{props.icon}</span>
      <span className={titleClass}>{props.title}</span>
      <span className={cn("shrink-0", quiet)}>{props.detail}</span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0" />
    </button>
  );
}

export interface SettingOption<Value extends string | number> {
  readonly value: Value;
  readonly label: string;
  readonly icon?: ReactNode;
  /** Why it cannot be picked. */
  readonly blocked?: string | undefined;
}

export function SettingSelect<Value extends string | number>({
  label,
  value,
  display,
  options,
  disabled = false,
  className,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  /** For a value that is not among the options. */
  readonly display?: string;
  readonly options: ReadonlyArray<SettingOption<Value>>;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onChange: (value: Value) => void;
}) {
  const chosen = options.find((option) => option.value === value);
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && next !== value) onChange(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={label} className={cn("w-42 min-w-0", className)}>
        <SelectValue>
          {() => (
            <span className="flex min-w-0 items-center gap-2">
              {chosen?.icon}
              <span className="truncate">{chosen?.label ?? display ?? ""}</span>
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            disabled={option.blocked !== undefined}
          >
            {option.icon ? (
              <span className="flex items-center gap-2">
                {option.icon}
                {option.label}
              </span>
            ) : (
              option.label
            )}
            {option.blocked === undefined ? null : (
              <span className="ms-2 text-muted-foreground text-xs">{option.blocked}</span>
            )}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Beside a section's title while a change is on its way. */
export function SavingMark({
  saving,
  label,
}: {
  readonly saving: boolean;
  readonly label: string;
}) {
  return saving ? (
    <span role="status" className={cn("ms-1 inline-flex items-center gap-1.5", quiet)}>
      <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
      {label}
    </span>
  ) : null;
}
