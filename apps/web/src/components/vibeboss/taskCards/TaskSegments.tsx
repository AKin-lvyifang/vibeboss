import type { ReactNode } from "react";

import css from "./taskCards.module.css";

interface TaskSegmentsProps<Value extends string | number> {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<{
    readonly value: Value;
    readonly label: ReactNode;
    readonly icon?: ReactNode;
    /** Zero is not written. */
    readonly count?: number;
  }>;
  readonly onChange: (value: Value) => void;
}

/** Switches what is shown. `name` tells its moving highlight from others on the page. */
export function TaskSegments<Value extends string | number>(
  props: TaskSegmentsProps<Value> & { readonly name: string },
) {
  return (
    <div className={css.segments} role="tablist" aria-label={props.label}>
      {props.options.map(({ value, label, icon, count = 0 }) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={value === props.value}
          onClick={() => props.onChange(value)}
        >
          {value === props.value && <i className={css.thumb} data-motion={`thumb:${props.name}`} />}
          <span>
            {icon}
            {label}
            {count > 0 && <b>{count}</b>}
          </span>
        </button>
      ))}
    </div>
  );
}

/** The same shape for a field: picks one of a few values. */
export function TaskChoice<Value extends string | number>(
  props: TaskSegmentsProps<Value> & { readonly disabled: boolean },
) {
  return (
    <div className={css.choice} role="group" aria-label={props.label}>
      {props.options.map(({ value, label, icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === props.value}
          disabled={props.disabled}
          onClick={() => value !== props.value && props.onChange(value)}
        >
          {icon}
          {label}
        </button>
      ))}
    </div>
  );
}
