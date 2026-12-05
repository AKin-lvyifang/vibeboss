import type { EnvironmentId, VibeBossTodayModel, VibeBossTodayState } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Separator } from "../ui/separator";

const AUTO = "auto";
const FALLBACK_SEEN_KEY = "vibeboss.today.modelFallbackSeen";

/** The Doubao model name shown on the schedule buttons; null is the account's automatic pick. */
export function useTodayModelName(model: VibeBossTodayModel | null) {
  const gt = useGT();
  return model?.name ?? gt({ context: "model choice, picked automatically" })`Auto`;
}

const readFallbackSeen = (environmentId: EnvironmentId) => {
  try {
    return localStorage.getItem(`${FALLBACK_SEEN_KEY}.${environmentId}`);
  } catch {
    return null;
  }
};

/** One model for to-dos and insights; the list is the account's and is read only while open. */
export function TodayModelRow(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossTodayState;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const { environmentId, state } = props;
  const models = useEnvironmentQuery(vibeBossEnvironment.todayModels({ environmentId, input: {} }))
    .data?.models;
  const save = useAtomCommand(vibeBossEnvironment.setTodayModel);
  const label = useTodayModelName(state.model);
  const fallback = state.modelFallback;
  // The fallback note shows once per environment: read what was seen when the panel opened.
  const [seenAt] = useState(() => readFallbackSeen(environmentId));
  const showFallback = fallback !== null && fallback.at !== seenAt;
  const fallbackAt = showFallback ? fallback.at : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers in browser storage that this fallback was shown
  useEffect(() => {
    if (fallbackAt === null) return;
    try {
      localStorage.setItem(`${FALLBACK_SEEN_KEY}.${environmentId}`, fallbackAt);
    } catch {
      // A blocked storage only means the note shows again next time.
    }
  }, [environmentId, fallbackAt]);

  const choose = async (id: string) => {
    const model = id === AUTO ? null : (models?.find((item) => item.id === id) ?? null);
    if (id !== AUTO && model === null) return;
    await save({ environmentId, input: { model } });
    props.onSaved();
  };

  return (
    <div className="flex flex-col gap-1 py-2.5">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0">
            <T>Model</T>
          </span>
          <span className="truncate text-muted-foreground text-xs">
            <T>Shared by to-dos and insights</T>
          </span>
        </span>
        <Select
          value={state.model?.id ?? AUTO}
          onValueChange={(value) => {
            if (typeof value === "string") void choose(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Model`} className="w-36 shrink-0">
            <SelectValue>{() => label}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={AUTO}>
              {gt({ context: "model choice, picked automatically" })`Auto`}
            </SelectItem>
            {models !== undefined && models.length > 0 ? <Separator className="my-1" /> : null}
            {models?.map((model) => (
              <SelectItem key={model.id} value={model.id}>
                {model.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {showFallback ? (
        <p className="text-muted-foreground text-xs">
          {gt`${{ name: fallback.previousName }} is no longer available, so it's back to Auto.`}
        </p>
      ) : null}
    </div>
  );
}
