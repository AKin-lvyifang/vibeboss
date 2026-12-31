import type { TaskCardSize } from "@t3tools/contracts/vibebossTaskCards";
import { useGT } from "gt-react";

const LIGHTS = {
  small: { count: 1, className: "fill-success" },
  medium: { count: 2, className: "fill-warning" },
  large: { count: 3, className: "fill-error" },
} as const;

/** A task's size as one, two or three lit lamps. */
export function TaskSizeLights({ size }: { readonly size: TaskCardSize }) {
  const gt = useGT();
  const light = LIGHTS[size];
  const label =
    size === "small" ? gt`Small task` : size === "medium" ? gt`Medium task` : gt`Large task`;
  return (
    <svg viewBox="0 0 18 6" role="img" aria-label={label} className="h-1.75 w-5 shrink-0">
      {[0, 1, 2].map((index) => (
        <circle
          key={index}
          cx={3 + index * 6}
          cy={3}
          r={2.4}
          className={index < light.count ? light.className : "fill-foreground/17"}
        />
      ))}
    </svg>
  );
}
