import { VibeBossAgentKind, type MarketTargetKind } from "@t3tools/contracts/vibeboss";
import type {
  MarketAgentResult,
  MarketInstallState,
  MarketListResult,
  MarketSkill,
  MarketText,
} from "@t3tools/contracts/vibebossMarket";
import type { MarketAgentGroup } from "@t3tools/shared/VibeBossMarketTargets";
import type { Stats } from "./feedback";

export type Rank = "week" | "total";
export type Sort = "default" | "total" | "updated" | "score";
export type Page =
  | { id: string; mode: "detail" | "remove" | "update" | "source" }
  | { mode: "updates" };
export type Translate = (text: MarketText) => string;

export function syncedTarget(kind: MarketTargetKind) {
  return VibeBossAgentKind.literals.some((native) => native === kind);
}

export function skillTarget(skill: MarketSkill, data: MarketListResult, group: MarketAgentGroup) {
  const { kind, reason } = group;
  if (reason) return { group, status: reason } as const;
  if (!data.targetVersion && !syncedTarget(kind)) return { group, status: "legacy" } as const;
  const entry = data.installs[skill.id]?.find((item) => item.kind === kind);
  if (!entry || (skill.agents && !skill.agents.some((target) => target === kind)))
    return { group, status: "unsupported" } as const;
  const managed = entry.state === "installed" || entry.state === "outdated";
  const status = entry.codexPrivateOnly ? (managed ? "installed" : "private") : entry.state;
  return { group, status, entry } as const;
}

export function skillState(
  skill: MarketSkill,
  data: MarketListResult,
  agents: readonly MarketAgentGroup[],
) {
  const entries = data.installs[skill.id] ?? [];
  const disabled = entries.flatMap((entry) => {
    if (entry.state !== "missing") return [];
    const path =
      "disabledBackupPath" in entry && typeof entry.disabledBackupPath === "string"
        ? entry.disabledBackupPath
        : undefined;
    const reason =
      "disabledReason" in entry && typeof entry.disabledReason === "string"
        ? entry.disabledReason
        : undefined;
    return path || reason ? [{ kind: entry.kind, path, reason }] : [];
  });
  const targets = agents.map((group) => skillTarget(skill, data, group));
  const matching = (...states: Array<(typeof targets)[number]["status"]>) =>
    targets.flatMap(({ status, entry }) => (entry && states.includes(status) ? [entry] : []));
  return {
    disabled,
    targets,
    missing: matching("missing"),
    own: matching("own", "private"),
    installed: matching("installed", "outdated"),
    outdated: matching("outdated"),
  };
}

export function mergeChanges(
  data: MarketListResult,
  id: string,
  results: readonly MarketAgentResult[],
) {
  const previous = data.installs[id] ?? [];
  return {
    ...data,
    installs: {
      ...data.installs,
      [id]: previous.map(
        (item) => results.find((result) => result.kind === item.kind && !result.failure) ?? item,
      ),
    },
  };
}

export function kindsOf(entries: readonly MarketInstallState[]) {
  return entries.map((entry) => entry.kind);
}

export function catalogResults(
  data: MarketListResult,
  query: string,
  groupId: string,
  label: string,
  sort: Sort,
  stats: Stats = {},
) {
  const { skills, groups, featured } = data.index;
  const group = groups.find((item) => item.id === groupId);
  const term = query.trim().toLowerCase();
  const filtered = skills.filter((skill) => {
    if (label && skill.label !== label) return false;
    if (group && !group.skills.includes(skill.id)) return false;
    if (!term) return true;
    const terms = [
      skill.name,
      skill.summary,
      skill.detail,
      ...skill.tags,
      ...skill.examples,
      ...groups.filter((item) => item.skills.includes(skill.id)).map((item) => item.name),
    ];
    const members =
      skill.via === "zip" ? [] : skill.members.flatMap((m) => [m.id, m.name.zh, m.name.en]);
    return [skill.id, skill.author, ...terms.flatMap((t) => [t.zh, t.en]), ...members].some(
      (text) => text.toLowerCase().includes(term),
    );
  });
  const count = (skill: MarketSkill, period: Rank) =>
    stats["skill:" + skill.id]?.[period] ?? data.downloads?.[skill.id]?.[period] ?? 0;
  const score = (skill: MarketSkill) => stats["skill:" + skill.id]?.score ?? 0;
  const byDate = (a: MarketSkill, b: MarketSkill) => b.updatedAt.localeCompare(a.updatedAt);
  const ranking = (period: Rank) =>
    skills.filter((s) => count(s, period) > 0).sort((a, b) => count(b, period) - count(a, period));
  const week = ranking("week");
  const total = ranking("total");
  const hot = week.slice(0, 6);
  const most = total.slice(0, 4);
  const used = new Set([...hot, ...most].map((s) => s.id));
  const starter = featured
    .flatMap((id) => (used.has(id) ? [] : skills.filter((s) => s.id === id)))
    .slice(0, 4);
  for (const item of starter) used.add(item.id);
  const recent = skills
    .filter((s) => !used.has(s.id))
    .sort(byDate)
    .slice(0, 3);
  if (sort === "score") filtered.sort((a, b) => score(b) - score(a));
  if (sort === "updated") filtered.sort(byDate);
  if (sort === "total") filtered.sort((a, b) => count(b, "total") - count(a, "total"));
  return { group, filtered, week, total, hot, most, starter, recent };
}
