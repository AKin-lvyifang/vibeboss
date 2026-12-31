import type { QuotaReading, QuotaRing } from "@t3tools/client-runtime/vibeboss-quota-rings";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { CSSProperties, ReactNode } from "react";

import { barColor } from "~/components/usage/UsageLimits";

import css from "./taskStats.module.css";

const RADIUS = 38;
const CENTER = 46;
/** Where the two halves meet, in degrees from the horizontal. */
const SEAM = 6;

const point = (degrees: number) => {
  const angle = (degrees * Math.PI) / 180;
  return `${(CENTER + RADIUS * Math.cos(angle)).toFixed(2)} ${(CENTER + RADIUS * Math.sin(angle)).toFixed(2)}`;
};
const arc = (from: number, to: number) =>
  `M${point(from)}A${RADIUS} ${RADIUS} 0 ${Math.abs(to - from) > 180 ? 1 : 0} ${to > from ? 1 : 0} ${point(to)}`;
/** Half of the gap the number stands in. */
const gap = (percent: number) =>
  (((percent === 100 ? 26 : percent < 10 ? 19.5 : 22.5) / RADIUS) * 180) / Math.PI;

type Arc = readonly [from: number, to: number];

/** One allowance: what is left of it, emptying from the right end to the left one. */
function Allowance(props: {
  readonly reading: QuotaReading;
  readonly letter: string;
  readonly arcs: ReadonlyArray<Arc>;
  readonly y: number;
  readonly pale?: boolean;
}) {
  const { percent, warn } = props.reading;
  const tone = percent === 0 ? "empty" : warn ? "warn" : undefined;
  const lengths = props.arcs.map(([from, to]) => Math.abs(to - from));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  return (
    <>
      {props.arcs.map(([from, to], index) => {
        const before = lengths.slice(0, index).reduce((sum, length) => sum + length, 0);
        const share = Math.min(1, ((percent / 100) * total - before) / lengths[index]!);
        const path = arc(from, to);
        return (
          <g key={index === 0 ? "left" : "right"}>
            <path d={path} />
            {share > 0 && (
              <path
                d={path}
                className={css.left}
                data-tone={tone}
                data-pale={props.pale || undefined}
                pathLength={100}
                strokeDasharray={`${Math.max(share * 100, 2).toFixed(1)} 300`}
              />
            )}
          </g>
        );
      })}
      <text x={CENTER} y={props.y + 4} data-tone={tone}>
        <tspan>{props.letter}</tspan>
        <tspan dx="2.5">{percent}%</tspan>
      </text>
    </>
  );
}

// The two brands whose bar on the usage page is not the color of their chart.
const COLORS: Readonly<Record<string, string>> = {
  codex: "light-dark(#3976bf, #8bbafa)",
  claudeAgent: "light-dark(#c45a37, #fa9079)",
};

/**
 * What is left at one agent. The upper half is the short allowance (H), the lower one the week (W)
 * or the month (M). With only one of them it goes all around, its number where it always is.
 */
export function TaskQuotaRing(props: { readonly ring: QuotaRing; readonly logo: ReactNode }) {
  const { driver, accentColor, session, long } = props.ring;
  const top = CENTER - RADIUS;
  const bottom = CENTER + RADIUS;
  const letter = long?.kind === "monthly" ? "M" : "W";
  const color = normalizeProviderAccentColor(accentColor) ?? COLORS[driver] ?? barColor(driver);
  const upper = session === null ? 0 : gap(session.percent);
  const lower = long === null ? 0 : gap(long.percent);
  return (
    <span className={css.ring} style={{ "--quota": color } as CSSProperties}>
      <svg viewBox="0 0 92 92" aria-hidden>
        {session === null && long === null && <circle cx={CENTER} cy={CENTER} r={RADIUS} />}
        {session !== null && (
          <Allowance
            reading={session}
            letter="H"
            y={top}
            arcs={
              long === null
                ? [[270 - upper, -90 + upper]]
                : [
                    [180 + SEAM, 270 - upper],
                    [270 + upper, 360 - SEAM],
                  ]
            }
          />
        )}
        {long !== null && (
          <Allowance
            reading={long}
            letter={letter}
            y={bottom}
            pale={session !== null}
            arcs={
              session === null
                ? [[90 + lower, 450 - lower]]
                : [
                    [180 - SEAM, 90 + lower],
                    [90 - lower, SEAM],
                  ]
            }
          />
        )}
      </svg>
      {props.logo}
    </span>
  );
}
