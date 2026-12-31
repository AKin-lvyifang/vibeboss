import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopCommunityCommand,
  CommunityHighlights,
  CommunityReply,
  CommunityReviews,
  CommunityReviewsInput,
  CommunityStats,
} from "@t3tools/contracts/vibebossCommunity";
import { createContext, useEffect, useState } from "react";
import { isElectron } from "../../../env";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";

export type Stats = CommunityStats["items"];
export type Feedback = {
  stats: Stats;
  highlights?: CommunityHighlights | undefined;
  read?:
    | ((input: CommunityReviewsInput, signal: AbortSignal) => Promise<CommunityReviews | undefined>)
    | undefined;
  desktop?: ((command: DesktopCommunityCommand) => Promise<CommunityReply>) | undefined;
  update?: (item: string, result: Pick<CommunityReviews, "score" | "count">) => void;
};
export const FeedbackContext = createContext<Feedback>({ stats: {} });
export function useFeedback(environmentId: EnvironmentId): Feedback {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const enabled = config?.environment.capabilities.vibebossCommunity === true;
  const community = vibeBossEnvironment.community;
  const canRead = useAtomValue(community.reviews.permissionAtom(environmentId));
  const canCount = useAtomValue(community.stats.permissionAtom(environmentId));
  const canReadHighlights = useAtomValue(community.highlights.permissionAtom(environmentId));
  const showHighlights =
    config?.environment.capabilities.vibebossCommunityHighlights === true && canReadHighlights;
  const readHighlights = useAtomCommand(community.highlights, { reportFailure: false });
  const readStats = useAtomCommand(community.stats, { reportFailure: false });
  const readReviews = useAtomCommand(community.reviews, { reportFailure: false });
  const [stats, setStats] = useState<Stats>({});
  const load = useStableCallback(async (signal: AbortSignal) => {
    const result = await readStats({ environmentId, input: {} }, { signal });
    if (!signal.aborted && result._tag === "Success") setStats(result.value.items);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- download counts are independent of the skill and plugin catalogs
  useEffect(() => {
    if (!enabled || !canCount) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [enabled, canCount, load]);
  const [highlights, setHighlights] = useState<CommunityHighlights>();
  const loadHighlights = useStableCallback(async (signal: AbortSignal) => {
    const result = await readHighlights({ environmentId, input: {} }, { signal });
    if (!signal.aborted) setHighlights(result._tag === "Success" ? result.value : undefined);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- optional editorial content loads independently of catalogs and ratings
  useEffect(() => {
    if (!showHighlights) return;
    const controller = new AbortController();
    // Let StrictMode discard its first mount before sending the request.
    queueMicrotask(() => {
      if (!controller.signal.aborted) void loadHighlights(controller.signal);
    });
    return () => controller.abort();
  }, [showHighlights, loadHighlights]);
  const read = useStableCallback(async (input: CommunityReviewsInput, signal: AbortSignal) => {
    const result = await readReviews({ environmentId, input }, { signal });
    return result._tag === "Success" ? result.value : undefined;
  });
  return {
    stats: enabled && canCount ? stats : {},
    highlights: showHighlights ? highlights : undefined,
    read: enabled && canRead ? read : undefined,
    desktop: isElectron ? window.desktopBridge?.community : undefined,
    update: (item, { score, count }) =>
      setStats((current) => {
        const row = current[item];
        return row ? { ...current, [item]: { ...row, score, count } } : current;
      }),
  };
}
