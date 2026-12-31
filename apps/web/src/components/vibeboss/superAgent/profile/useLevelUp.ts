import type { SuperAgentLevel } from "@t3tools/contracts/vibebossSuperAgent";
import { useEffect, useEffectEvent, useState } from "react";

import { levelUpTimeline, meterFill, type LevelUpFrame } from "./profile.logic";

interface Standing {
  readonly level: SuperAgentLevel;
  readonly finishedCards: number | null;
}

/** Holds the old numbers while a level up plays. Anything short of a new level shows at once. */
export function useLevelUp(
  level: SuperAgentLevel | null,
  finishedCards: number | null,
  onBurst: () => void,
) {
  const [shown, setShown] = useState<Standing | null>(
    level === null ? null : { level, finishedCards },
  );
  const [rise, setRise] = useState<{
    readonly from: SuperAgentLevel;
    readonly to: SuperAgentLevel;
  } | null>(null);
  const [frame, setFrame] = useState<LevelUpFrame | null>(null);

  if (rise === null && level !== null) {
    const same =
      shown !== null &&
      shown.level.level === level.level &&
      shown.level.points === level.points &&
      shown.level.target === level.target;
    if (shown !== null && level.level > shown.level.level) {
      setRise({ from: shown.level, to: level });
    } else if (!same || shown.finishedCards !== finishedCards) {
      setShown({ level, finishedCards });
    }
  }

  const burst = useEffectEvent(onBurst);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the level-up clock and drops it when the page closes
  useEffect(() => {
    if (rise === null) return;
    const quiet = document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timers = levelUpTimeline(rise.from, rise.to)
      .filter(({ step }) => !quiet || step === null)
      .map((next) =>
        setTimeout(
          () => {
            if (next.step === "burst" || quiet) burst();
            if (next.step !== null) {
              setFrame(next);
              return;
            }
            setFrame(null);
            setShown((before) => ({
              finishedCards: before?.finishedCards ?? null,
              level: rise.to,
            }));
            setRise(null);
          },
          quiet ? 0 : next.at,
        ),
      );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [rise]);

  const step = frame?.step ?? null;
  const current = frame?.level ?? shown?.level ?? null;
  return {
    level: current,
    fill: frame?.fill ?? (current === null ? 0 : meterFill(current)),
    finishedCards: step === "burst" ? finishedCards : (shown?.finishedCards ?? null),
    step,
  };
}
