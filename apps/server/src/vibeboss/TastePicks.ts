import type { TasteEntry } from "@t3tools/contracts";

type Scores = Readonly<Record<string, number>>;
type Memory = Pick<
  TasteEntry,
  "id" | "version" | "title" | "recallWhen" | "want" | "avoid" | "exception" | "scriptable"
>;

// The decimal mean of 0.7 and 0.1 lands one floating-point step below 0.4.
export const meets = (value: number, threshold: number) =>
  value >= threshold || threshold - value <= Number.EPSILON * threshold;

export function averageScores(first: Scores, second: Scores) {
  const means: Record<string, number> = {};
  for (const [id, value] of Object.entries(first)) {
    const reverse = second[id];
    if (reverse !== undefined) means[id] = (value + reverse) / 2;
  }
  return means;
}

export function unionPicks<T extends Memory>(
  entries: readonly T[],
  original: Scores,
  prepared: Scores,
) {
  return entries
    .flatMap((entry) => {
      const key = "entry:" + entry.id;
      const a = original[key] ?? 0;
      const b = prepared[key] ?? 0;
      const sources = [];
      if (meets(a, 0.4)) sources.push("original");
      if (meets(b, 0.6)) sources.push("prepared");
      return sources.length ? [{ entry, sources, score: Math.max(a, b) }] : [];
    })
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
}

export const NOTE_BUDGET = 2_000;
export const qualifiesDesign = (ui: number | undefined) => ui !== undefined && meets(ui, 0.9);

const header =
  "## 避坑记忆（本轮相关）\n以下是用户过去的偏好；本轮用户明确要求与之不同时，以本轮要求为准。";

export function packPicks(
  picks: readonly { entry: Memory }[],
  present: ReadonlySet<string>,
  budget = NOTE_BUDGET,
  retired?: ReadonlyMap<string, readonly string[]>,
) {
  let note = "";
  const selected: string[] = [];
  const overBudget: string[] = [];
  for (const { entry: e } of picks) {
    if (present.has(e.id)) continue;
    const old = new Set(retired?.get(e.id));
    const sameName = old.delete(e.title);
    const notice = old.size
      ? "原要求「" +
        [...old].join("」「") +
        "」已作废，" +
        (sameName ? "同名要求" : "") +
        "以本条为准。"
      : sameName
        ? "同名要求以本条为准。"
        : "";
    const line = `\n- ${e.title}。${notice}适用：${e.recallWhen}${e.exception ? "；例外：" + e.exception : ""}；期望：${e.want}；避免：${e.avoid}${e.scriptable ? "；可用程序检查：" + e.scriptable : ""}`;
    const next = (note || header) + line;
    if (next.length > budget) {
      overBudget.push(e.id);
      continue;
    }
    note = next;
    selected.push(e.id);
  }
  return { note, selected, overBudget };
}

// Freeze the independent hits before adding neighbors. A confirmed same-version
// hit is still a seed. A line that didn't fit, or a signal alone, is not.
export function packWithRelations<T extends Memory>(
  picks: readonly { entry: T; sources: string[] }[],
  neighbors: ReadonlyMap<string, readonly T[]>,
  present: ReadonlySet<string>,
  retired: ReadonlyMap<string, readonly string[]>,
  allowed: (entry: T) => boolean,
  budget = NOTE_BUDGET,
  resolvePeers: (peers: { entry: T; sources: string[] }[]) => { entry: T; sources: string[] }[] = (
    peers,
  ) => peers,
) {
  const base = packPicks(picks, present, budget, retired);
  const seen = new Set(picks.map((p) => p.entry.id));
  const usable = new Set([...present, ...base.selected]);
  const additions: { entry: T; sources: string[] }[] = [];
  for (const { entry, sources } of picks) {
    if (
      !usable.has(entry.id) ||
      !sources.some((s) => s === "original" || s === "prepared" || s === "keyword")
    )
      continue;
    for (const peer of neighbors.get(entry.id) ?? []) {
      if (seen.has(peer.id) || !allowed(peer)) continue;
      seen.add(peer.id);
      additions.push({ entry: peer, sources: ["related:" + entry.id] });
    }
  }
  if (!additions.length) return { ...base, picks };
  const all = [...picks, ...resolvePeers(additions)];
  return { ...packPicks(all, present, budget, retired), picks: all };
}

const secretPatterns = [
  /-----BEGIN [\w ]*PRIVATE KEY-----/iu,
  /\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]{12,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)/u,
  /(?:bearer|basic)\s+[\w./+=-]{8,}/iu,
  /(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|password|passwd|secret|authorization|cookie|密钥|密码|令牌)["']?\s*[:=：]\s*["']?[^\s"',}]{4,}/iu,
  /[a-z]+:\/\/[^\s/:]+:[^\s/@]+@/iu,
];
export function sensitive(text: string) {
  return secretPatterns.some((pattern) => pattern.test(text));
}
