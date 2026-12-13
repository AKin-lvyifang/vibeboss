// oxlint-disable effecttsgo/node-builtin-import -- incremental SHA-256 IDs for paging and organizer batches.
import * as NodeCrypto from "node:crypto";

import {
  VIBE_BOSS_KNOWLEDGE_CACHE_MS,
  type VibeBossKnowledgeState,
  type VibeBossKnowledgeSummary,
} from "@t3tools/contracts";

const DAY_MS = 24 * 60 * 60 * 1000;
export const ORGANIZE_BATCH_SIZE = 30;

const summaries = new WeakMap<
  VibeBossKnowledgeState["docs"],
  {
    at: number;
    status: VibeBossKnowledgeState["scanStatus"];
    model: string;
    summary: VibeBossKnowledgeSummary;
  }
>();

export function summarize(state: VibeBossKnowledgeState, now: number): VibeBossKnowledgeSummary {
  const prior = summaries.get(state.docs);
  const model = JSON.stringify(state.config.organizerModel ?? null);
  if (
    prior &&
    prior.model === model &&
    prior.status === state.scanStatus &&
    now - prior.at < VIBE_BOSS_KNOWLEDGE_CACHE_MS
  )
    return prior.summary;
  const counts = new Map(state.categories.map((name) => [name, 0]));
  const activity = new Map<string, number>();
  const automatic = NodeCrypto.createHash("sha256");
  let unorganized = 0;
  let unsynced = 0;
  let hasSynced = false;
  let automaticCount = 0;
  let updatedThisWeek = 0;
  for (const doc of state.docs) {
    if (doc.organized) {
      counts.set(doc.category, (counts.get(doc.category) ?? 0) + 1);
      if (doc.feishu === "synced") hasSynced = true;
      else unsynced++;
    } else {
      unorganized++;
      if (!doc.held) {
        automaticCount++;
        automatic.update(JSON.stringify([doc.path, doc.modifiedAt, doc.size]));
      }
    }
    const time = Date.parse(doc.modifiedAt);
    if (Number.isFinite(time) && time <= now && time >= now - 26 * 7 * DAY_MS) {
      const day = doc.modifiedAt.slice(0, 10);
      activity.set(day, (activity.get(day) ?? 0) + 1);
      if (time >= now - 7 * DAY_MS) updatedThisWeek++;
    }
  }
  const summary = {
    total: state.docs.length,
    unorganized,
    unsynced,
    hasSynced,
    automaticKey: automaticCount === 0 ? "" : automatic.update(model).digest("hex"),
    categories: [...counts].map(([name, count]) => ({ name, count })),
    activity: [...activity].map(([name, count]) => ({ name, count })),
    updatedThisWeek,
    revision: NodeCrypto.createHash("sha256")
      .update(JSON.stringify([state.config.folder, state.scanStatus, state.docs]))
      .digest("hex"),
  };
  summaries.set(state.docs, { at: now, status: state.scanStatus, model, summary });
  return summary;
}
