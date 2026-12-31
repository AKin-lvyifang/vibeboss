import { policyFields } from "./reviewed.ts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { ForwardCompatibleOptional, NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import type { Catalog } from "@t3tools/shared/VibeBossCommunityCatalog";
import {
  compareVersion,
  versionPattern,
  issue,
  type Kind,
} from "@t3tools/shared/VibeBossCommunityRules";
import { MarketDescription, MarketText } from "@t3tools/contracts/vibebossMarket";
import type { Revision } from "./check.ts";
import type { Update } from "./publication.ts";

const ids = Schema.Struct({ id: Schema.Int });
const sha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u));
const repository = Schema.decodeUnknownSync(
  Schema.Struct({
    ...ids.fields,
    full_name: Schema.String,
    owner: ids,
    private: Schema.Boolean,
    topics: Schema.Array(Schema.String),
    default_branch: Schema.String,
    stargazers_count: ForwardCompatibleOptional(NonNegativeInt),
  }),
);
const searchPage = Schema.decodeUnknownSync(
  Schema.Struct({
    total_count: Schema.Int,
    incomplete_results: Schema.Boolean,
    items: Schema.Array(ids),
  }),
);
const versionPage = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ name: Schema.String, commit: Schema.Struct({ sha }) })),
);
const commits = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ sha })));
const verifiedList = Schema.decodeUnknownSync(
  Schema.Struct({
    ...policyFields,
    repositories: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Struct({ ownerId: Schema.Int, repoId: Schema.Int })),
    ),
    groups: Schema.Array(Schema.Struct({ id: Schema.String, skills: Schema.Array(Schema.String) })),
    skills: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        via: ForwardCompatibleOptional(Schema.String),
        source: ForwardCompatibleOptional(Schema.String),
        folder: Schema.optionalKey(Schema.String),
        name: Schema.optionalKey(MarketText),
        author: Schema.optionalKey(MarketDescription.fields.author),
        agents: MarketDescription.fields.agents,
        tags: Schema.optionalKey(MarketDescription.fields.tags),
        needs: Schema.optionalKey(MarketDescription.fields.needs),
        examples: Schema.optionalKey(MarketDescription.fields.examples),
        from: Schema.optionalKey(
          Schema.Struct({
            repo: Schema.String,
            path: Schema.String,
            commit: sha,
            hosts: Schema.optionalKey(Schema.Array(Schema.String)),
          }),
        ),
      }),
    ),
  }),
);
export type Get = (path: string) => Promise<unknown>;
type Read = { get: Get; previous: Catalog; daily: boolean; now: string; catalog: unknown };
async function search(kind: Kind, get: Get, from: number, to: number): Promise<number[]> {
  const query =
    "topic:vibeboss-" +
    kind +
    " is:public created:" +
    DateTime.formatIso(DateTime.makeUnsafe(from * 1000)).replace(".000Z", "Z") +
    ".." +
    DateTime.formatIso(DateTime.makeUnsafe(to * 1000)).replace(".000Z", "Z");
  const results: number[] = [];
  for (let i = 1; i <= 10; i++) {
    const page = searchPage(
      await get("search/repositories?per_page=100&page=" + i + "&q=" + encodeURIComponent(query)),
    );
    if (page.incomplete_results) throw new Error("Incomplete search");
    if (page.total_count >= 1000) {
      if (from === to) throw new Error("Too many repositories");
      const mid = Math.floor((from + to) / 2);
      return [...(await search(kind, get, from, mid)), ...(await search(kind, get, mid + 1, to))];
    }
    results.push(...page.items.map((r) => r.id));
    if (results.length >= page.total_count) return results;
  }
  throw new Error("Search incomplete");
}
export async function discover({ get, previous, daily, now, catalog }: Read) {
  const kind = previous.kind,
    topic = "vibeboss-" + kind;
  const updates: Update[] = [];
  const stars = daily && kind === "skill" ? new Map<string, number | null>() : undefined;
  const prior = previous.results.filter((r) => versionPattern.test(r.version));
  const found = new Set([
    ...prior.map((r) => r.repoId),
    ...previous.bindings.filter((b) => versionPattern.test(b.version)).map((b) => b.repoId),
  ]);
  const date = now.slice(0, 10);
  const known = (id: number) => prior.find((r) => r.repoId === id);
  const missing = (r: Revision) =>
    updates.push({
      revision: r,
      problem: issue("source", "", "仓库或文件暂不可用，保留当前版本。"),
    });
  let complete = true;
  try {
    for (const id of await search(kind, get, 0, Math.floor(Date.parse(now) / 1000))) found.add(id);
  } catch {
    complete = false;
  }
  for (const id of found) {
    const previousResult = known(id);
    if (previousResult) stars?.set(previousResult.repo.toLowerCase(), null);
    const base = previousResult
      ? {
          kind,
          repoId: id,
          ownerId:
            previous.bindings.find((b) => b.repoId === id)?.ownerId ?? previousResult.ownerId,
          repo: previousResult.repo,
          version: previousResult.version,
          commit: previousResult.commit,
          date,
        }
      : undefined;
    try {
      const response = await get("repositories/" + id);
      if (response === null) {
        if (base) {
          if (previousResult?.issues.some((i) => i.code === "not_found"))
            updates.push({ revision: base, remove: true });
          else
            updates.push({
              revision: base,
              problem: issue("not_found", "", "未找到公开仓库，等待复查。"),
            });
        }
        continue;
      }
      const repo = repository(response);
      if (repo.id !== id) throw new Error("Repository changed");
      if (base && repo.owner.id !== base.ownerId) {
        updates.push({
          revision: { ...base, ownerId: repo.owner.id },
          problem: issue("owner", "", "仓库已转让。"),
        });
        continue;
      }
      if (repo.private || !repo.topics.includes(topic)) {
        if (base) updates.push({ revision: base, remove: true });
        continue;
      }
      stars?.set(repo.full_name.toLowerCase(), repo.stargazers_count ?? null);
      const revs = [];
      for (let page = 1; page <= 100; page++) {
        const rows = versionPage(
          await get("repos/" + repo.full_name + "/tags?per_page=100&page=" + page),
        );
        revs.push(
          ...rows.filter((r) => r.name.startsWith("v") && versionPattern.test(r.name.slice(1))),
        );
        if (rows.length < 100) break;
        if (page === 100) throw new Error("Tag list incomplete");
      }
      const latest = previous.items.find((i) => i.repoId === id && i.entry.label === "community");
      for (const tag of revs.sort((a, b) => compareVersion(b.name.slice(1), a.name.slice(1)))) {
        const version = tag.name.slice(1),
          commit = tag.commit.sha;
        if (latest && compareVersion(version, latest.version) < 0) break;
        const bound = previous.bindings.find((b) => b.repoId === id && b.version === version);
        const result = prior.find((r) => r.repoId === id && r.version === version);
        if (
          bound?.commit === commit &&
          (result?.status === "rejected" ||
            (latest?.version === version && result?.status === "listed"))
        )
          continue;
        updates.push({
          revision: {
            kind,
            repoId: id,
            repo: repo.full_name,
            ownerId: repo.owner.id,
            version,
            commit,
            date,
          },
        });
      }
    } catch {
      complete = false;
      if (base) missing(base);
    }
  }
  const original = verifiedList(catalog);
  const memo = new Map<string, Promise<unknown>>();
  const once = (key: string) => {
    const value = memo.get(key) ?? get(key);
    memo.set(key, value);
    return value;
  };
  if (stars) {
    for (const skill of original.skills) {
      if (skill.label !== "verified") continue;
      if (skill.via === "lark-cli") {
        const name = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/?$/iu
          .exec(skill.source ?? "")?.[1]
          ?.toLowerCase();
        if (!name) continue;
        stars.set(name, null);
        try {
          const repo = repository(await once("repos/" + name));
          if (!repo.private && repo.full_name.toLowerCase() === name)
            stars.set(name, repo.stargazers_count ?? null);
        } catch {
          // Lark is installed via its CLI. A star lookup never schedules a package update.
        }
        continue;
      }
      const source = skill.from;
      if (!source || !skill.folder) continue;
      const name = source.repo.toLowerCase();
      stars.set(name, null);
      const category = original.groups.find((g) => g.skills.includes(skill.id))?.id;
      if (!category) throw new Error("Missing verified category");
      const old = previous.items.find((i) => i.entry.id === skill.id);
      const priorBinding =
        original.repositories?.[source.repo] ?? previous.bindings.find((b) => b.id === skill.id);
      const verified = {
        id: skill.id,
        path: source.path,
        folder: skill.folder,
        category,
        ...(skill.name ? { name: skill.name } : {}),
        ...(skill.author ? { author: skill.author } : {}),
        ...(skill.agents ? { agents: skill.agents } : {}),
        tags: skill.tags ?? [],
        needs: skill.needs ?? [],
        examples: skill.examples ?? [],
        hosts: original.hosts?.[skill.id] ?? source.hosts ?? [],
        exceptions: original.exceptions?.filter((e) => e.work === skill.id) ?? [],
        licenseDigest: "",
      };
      const rev: Revision = {
        kind,
        repo: source.repo,
        repoId: priorBinding?.repoId ?? 0,
        ownerId: priorBinding?.ownerId ?? 0,
        commit: old?.commit ?? source.commit,
        date,
        version: old?.commit ?? source.commit,
        verified,
      };
      try {
        const repo = repository(await once("repos/" + source.repo));
        if (
          repo.full_name.toLowerCase() !== source.repo.toLowerCase() ||
          repo.private ||
          (priorBinding &&
            (repo.owner.id !== priorBinding.ownerId || repo.id !== priorBinding.repoId))
        ) {
          if (rev.repoId)
            updates.push({
              revision: rev,
              problem: issue("owner", "", "认证来源仓库已转让或不再公开，保留当前版本。"),
            });
          continue;
        }
        rev.repoId = repo.id;
        rev.ownerId = repo.owner.id;
        stars.set(name, repo.stargazers_count ?? null);
        const [last] = commits(
          await once(
            "repos/" +
              source.repo +
              "/commits?per_page=1&sha=" +
              encodeURIComponent(repo.default_branch),
          ),
        );
        if (!last) throw new Error("No default branch");
        if (last.sha === rev.commit && old) continue;
        rev.commit = last.sha;
        rev.version = last.sha;
        updates.push({
          revision: rev,
          pinned: source.commit,
          previousCommit: old?.commit ?? source.commit,
        });
      } catch {
        complete = false;
        if (rev.repoId) missing(rev);
      }
    }
  }
  return {
    ...(stars ? { stars: Object.fromEntries(stars) } : {}),
    updates,
    complete,
    categories: original.groups.map((g) => g.id),
    official: original.skills.filter((s) => s.label === "official").map((s) => s.id),
  };
}
