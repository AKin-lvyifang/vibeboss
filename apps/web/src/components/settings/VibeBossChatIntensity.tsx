import { T, useGT } from "gt-react";
import type { CSSProperties } from "react";

export function VibeBossChatIntensity({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const gt = useGT();
  const ratio = (value - 5) / 30;
  return (
    <label className="flex items-center gap-3 pt-3 text-sm">
      <T>Intensity</T>
      <input
        type="range"
        min={5}
        max={35}
        step={1}
        aria-label={gt`Background intensity`}
        className="settings-slider min-w-0 flex-1"
        value={value}
        style={
          {
            "--settings-slider-progress": ratio * 100 + "%",
            "--settings-slider-fill-offset": 0.5 - ratio + "rem",
          } as CSSProperties
        }
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
      <span className="w-10 text-right tabular-nums">{value}%</span>
    </label>
  );
}
