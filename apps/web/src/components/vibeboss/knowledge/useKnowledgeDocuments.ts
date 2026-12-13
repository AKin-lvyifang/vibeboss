import { useAtomRefresh } from "@effect/atom-react";
import { useEffect, useState } from "react";
import {
  VIBE_BOSS_KNOWLEDGE_PAGE_SIZE,
  pageKnowledgeDocuments,
  type EnvironmentId,
  type VibeBossKnowledgeListInput,
  type VibeBossKnowledgeListResult,
  type VibeBossKnowledgeState,
} from "@t3tools/contracts";

import { useEnvironmentQuery } from "../../../state/query";
import { vibeBossEnvironment } from "../../../state/vibeboss";

function includedPage(
  state: VibeBossKnowledgeState,
  input: VibeBossKnowledgeListInput | null,
): VibeBossKnowledgeListResult | null {
  if (input === null) return null;
  const { summary, docs } = state;
  if (!summary) return pageKnowledgeDocuments(state, input);
  if (
    input.offset ||
    input.query?.trim() ||
    input.category !== undefined ||
    input.group !== undefined ||
    input.view !== undefined ||
    docs.length !== Math.min(summary.total, VIBE_BOSS_KNOWLEDGE_PAGE_SIZE)
  )
    return null;
  return {
    docs,
    groups: [],
    total: summary.total,
    offset: 0,
    scanStatus: state.scanStatus ?? "complete",
    revision: summary.revision,
  };
}

export function useKnowledgeOffset(state: VibeBossKnowledgeState) {
  const revision = state.summary?.revision;
  const [position, setPosition] = useState({ revision, offset: 0 });
  const offset = position.revision === revision ? position.offset : 0;
  return [offset, (offset: number) => setPosition({ revision, offset })] as const;
}

export function useKnowledgeDocuments(
  environmentId: EnvironmentId,
  state: VibeBossKnowledgeState,
  input: VibeBossKnowledgeListInput | null,
) {
  const included = includedPage(state, input);
  const result = useEnvironmentQuery(
    included !== null || state.summary === undefined || input === null
      ? null
      : vibeBossEnvironment.knowledgeDocuments({
          environmentId,
          input: { ...input, revision: state.summary.revision },
        }),
  );
  const refresh = useAtomRefresh(
    vibeBossEnvironment.knowledge({ environmentId, input: { paged: true } }),
  );
  const changed =
    result.data?.revision !== undefined && result.data.revision !== state.summary?.revision;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a filesystem change between pages invalidates the parent summary and its offsets.
  useEffect(() => {
    if (changed) refresh();
  }, [changed, refresh]);
  return included === null ? result : { ...result, data: included, isSuccess: true, refresh };
}
