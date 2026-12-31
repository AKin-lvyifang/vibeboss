import {
  bytesToSign,
  decodeCatalog,
  verifyIndex,
  type Catalog,
  type Entry,
  type Report,
} from "@t3tools/shared/VibeBossCommunityCatalog";
import {
  compareVersion,
  issue,
  itemPattern,
  reservedName,
  type Kind,
  type Issue,
} from "@t3tools/shared/VibeBossCommunityRules";
import { CommunityPolicySnapshot } from "@t3tools/contracts/vibebossCommunity";
import * as Schema from "effect/Schema";
import type { Revision } from "./check.ts";
import { validRevision } from "./check.ts";

export type Update = {
  pinned?: string;
  previousCommit?: string;
  revision: Revision;
  remove?: boolean;
  problem?: Issue;
};
export type Outcome = ({ item: Entry } | { error: Issue; retry?: boolean }) &
  Pick<Report, "dependencies">;
export type Store = {
  get: (key: string) => Promise<Uint8Array>;
  put: (key: string, body: Uint8Array) => Promise<void>;
  remove: (key: string) => Promise<void>;
};
export type Publish = {
  previous: Catalog;
  kind: Kind;
  run: string;
  now: string;
  updates: readonly Update[];
  outcomes: readonly Outcome[];
  official: readonly string[];
  categories: readonly string[];
  policy: CommunityPolicySnapshot;
  read: (key: string) => Promise<Uint8Array>;
  store: Store;
  sign: (data: Uint8Array) => Promise<Uint8Array>;
  publicKey: string;
};
export function empty(kind: Kind): Catalog {
  return {
    kind,
    format: 1,
    run: "",
    checkedAt: "",
    items: [],
    bindings: [],
    garbage: [],
    results: [],
  };
}
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export async function signedIndex(
  kind: Kind | "highlights",
  scope: "official" | "community",
  payload: string,
  sign: Publish["sign"],
  key: string,
) {
  const signature = Buffer.from(await sign(bytesToSign(kind, scope, payload))).toString("base64");
  const signed = encode({ payload, signature });
  await verifyIndex(signed, key, kind, scope);
  return new TextEncoder().encode(signed);
}
const sha = async (bytes: Uint8Array) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes))).toString("hex");
export const packageDigest = (entry: Entry["entry"]) =>
  "digest" in entry ? entry.digest : entry.via === "zip" ? entry.package.sha256 : "";
function blocked(kind: Kind, item: Entry, policy: CommunityPolicySnapshot) {
  const version = "displayVersion" in item.entry ? item.entry.displayVersion : item.version;
  return policy.entries.some(
    (p) =>
      p.item === kind + ":" + item.entry.id &&
      (p.version === "*" || p.version === version || p.version === item.version) &&
      (!p.digest || packageDigest(item.entry) === p.digest),
  );
}
function validate(r: Revision, item: Entry, options: Publish) {
  const { entry } = item;
  const type = r.kind === "plugin" ? "runtime" in entry : "via" in entry && entry.via === "zip";
  const verified = r.verified;
  const owner = r.repo.split("/")[0]!;
  const source =
    "https://github.com/" + r.repo + "/tree/" + r.commit + (verified ? "/" + verified.path : "");
  if (
    !type ||
    entry.source !== source ||
    entry.repoId !== r.repoId ||
    entry.ownerId !== r.ownerId ||
    entry.commit !== r.commit ||
    entry.author !== (verified?.author ?? owner) ||
    item.version !== r.version ||
    item.repo !== r.repo ||
    item.commit !== r.commit ||
    item.repoId !== r.repoId ||
    item.ownerId !== r.ownerId ||
    entry.distribution !== "community" ||
    options.official.some((id) => id.toLowerCase() === entry.id.toLowerCase()) ||
    (verified
      ? entry.label !== "verified" ||
        entry.id !== verified.id ||
        verified.category !== item.category
      : entry.label !== "community" ||
        !itemPattern.test(entry.id) ||
        !entry.id.startsWith(owner.toLowerCase() + ".") ||
        entry.id.startsWith("trial.") ||
        reservedName.test(entry.id)) ||
    (!verified && ("version" in entry ? entry.version : entry.displayVersion) !== r.version)
  )
    return issue("identity", "id", "作品的来源、标签或编号不匹配。");
  if (r.kind === "skill" && !options.categories.includes(item.category))
    return issue("category", "market/listing.json", "请选择开发者社区已有的技能分类。");
  const files = new Set<string>();
  if ("runtime" in entry) {
    files.add(entry.digest + ".zip");
    for (const key of [entry.icon, entry.cover, ...entry.screenshots.map((s) => s.url)])
      if (key) {
        if (!/^[a-f0-9]{64}\.webp$/u.test(key)) return issue("image", "market", "图片摘要无效。");
        files.add(key);
      }
  } else if (entry.via === "zip") {
    if (entry.folder !== (verified?.folder ?? entry.id))
      return issue("folder", "SKILL.md", "目标文件夹不匹配。");
    files.add(entry.folder + "/" + entry.package.sha256 + ".zip");
  }
  if (!files.size || files.size !== item.files.length || item.files.some((k) => !files.delete(k)))
    return issue("files", "market", "安装包与清单不一致。");
  return undefined;
}
const validPolicy = Schema.is(CommunityPolicySnapshot);
function transition(input: Publish) {
  const { previous, kind, run, now, updates, outcomes, policy } = input;
  if (previous.kind !== kind || updates.length !== outcomes.length || !run || !validPolicy(policy))
    throw new Error("Missing publication inputs");
  const listed = new Map(previous.items.map((item) => [item.entry.id, item]));
  const bindings = [...previous.bindings];
  const reports = [...previous.results];
  let checks: Report["dependencies"];
  const report = (r: Revision, id: string, status: Report["status"], problem?: Issue) => {
    const index = reports.findIndex(
      (v) => v.repoId === r.repoId && v.version === r.version && (!r.verified || v.id === id),
    );
    const row = {
      repo: r.repo,
      repoId: r.repoId,
      ownerId: r.ownerId,
      version: r.version,
      commit: r.commit,
      id,
      status,
      checkedAt: now,
      ...(checks?.length ? { dependencies: checks } : {}),
      issues: problem ? [problem] : [],
    };
    if (index !== -1) reports.splice(index, 1);
    reports.unshift(row);
  };
  for (const [index, update] of updates.entries()) {
    checks = outcomes[index]?.dependencies;
    const r = update.revision,
      result = outcomes[index]!;
    if (r.kind !== kind || !validRevision(r)) throw new Error("Invalid revision");
    const identity = bindings.find(
      (b) => b.repoId === r.repoId && (!r.verified || b.id === r.verified.id),
    );
    const pin = bindings.find(
      (b) =>
        b.repoId === r.repoId && b.version === r.version && (!r.verified || b.id === r.verified.id),
    );
    const id = r.verified?.id ?? ("item" in result ? result.item.entry.id : (identity?.id ?? ""));
    if (
      (identity && identity.ownerId !== r.ownerId) ||
      bindings.some((b) => id && b.id === id && (b.repoId !== r.repoId || b.ownerId !== r.ownerId))
    ) {
      report(r, id, "rejected", issue("owner", "id", "仓库已转让或编号已被占用，保留已发布版本。"));
      continue;
    }
    if (update.problem) {
      report(r, id, "unavailable", update.problem);
      continue;
    }
    if (update.remove) {
      if (!r.verified && identity)
        for (const [key, item] of listed)
          if (item.repoId === r.repoId && item.entry.label === "community") {
            listed.delete(key);
            report({ ...r, commit: item.commit, version: item.version }, key, "removed");
          }
      continue;
    }
    if (pin && pin.commit !== r.commit) {
      report(r, id, "rejected", issue("retag", "version", "该版本已绑定另一提交，请升版。"));
      continue;
    }
    const base = {
      id: "",
      repoId: r.repoId,
      ownerId: r.ownerId,
      commit: r.commit,
      version: r.version,
    };
    if (!pin) bindings.push({ ...base, id: r.verified?.id ?? "" });
    if ("error" in result) {
      report(r, id, result.retry ? "unavailable" : "rejected", result.error);
      continue;
    }
    const item = result.item;
    const bad = validate(r, item, input);
    if (bad) {
      report(r, id, "rejected", bad);
      continue;
    }
    const prior = bindings.filter(
      (b) => b.repoId === r.repoId && b.digest && (!r.verified || b.id === id),
    );
    if (!r.verified && prior.some((b) => b.id !== id || compareVersion(b.version, r.version) > 0)) {
      report(r, id, "rejected", issue("version", "version", "请保留原编号并使用更高版本。"));
      continue;
    }
    const digest = packageDigest(item.entry);
    if (pin?.digest && pin.digest !== digest) {
      report(r, id, "rejected", issue("digest", "version", "重新检查的安装包与原摘要不一致。"));
      continue;
    }
    const place = bindings.findIndex(
      (b) => b.repoId === r.repoId && b.version === r.version && (!r.verified || b.id === id),
    );
    bindings[place] = { ...base, id, digest };
    if (blocked(kind, item, policy)) {
      report(r, id, "held", issue("held", "version", "当前版本已暂停下载。"));
      continue;
    }
    listed.set(id, item);
    report(r, id, "listed");
  }
  checks = undefined;
  for (const [id, item] of listed)
    if (blocked(kind, item, policy)) {
      listed.delete(id);
      report(
        { ...item, kind, date: item.entry.updatedAt },
        id,
        "held",
        issue("held", "version", "当前版本已暂停下载。"),
      );
    }
  const items = [...listed.values()];
  const active = new Set(items.flatMap((item) => item.files));
  const garbage = [
    ...new Set(previous.items.flatMap((i) => i.files).concat(previous.garbage)),
  ].filter((key) => !active.has(key));
  return decodeCatalog({
    kind,
    format: 1,
    run,
    checkedAt: now,
    items,
    results: reports.filter(
      (r, i) => i < 500 || (listed.has(r.id) && listed.get(r.id)?.version === r.version),
    ),
    garbage,
    bindings,
  });
}
export async function publish(input: Publish) {
  const next = transition(input),
    { kind, store, previous } = input;
  const known = new Set(previous.items.flatMap((item) => item.files));
  const checkHash = async (key: string, bytes: Uint8Array) => {
    if (bytes.length > 50_000_000 || key.split("/").at(-1)?.split(".")[0] !== (await sha(bytes)))
      throw new Error("Publication digest mismatch");
  };
  const commit = async (catalog: Catalog) => {
    const body = await signedIndex(kind, "community", encode(catalog), input.sign, input.publicKey);
    if (body.length > 8 * 1024 * 1024) throw new Error("Index size limit reached");
    await store.put("index.json", body);
  };
  for (const item of next.items) {
    for (const key of item.files)
      if (!known.has(key)) {
        const bytes = await input.read(key);
        await checkHash(key, bytes);
        await store.put(key, bytes);
        await checkHash(key, await store.get(key));
        known.add(key);
      }
  }
  await commit(next);
  if (next.garbage.length) {
    for (const key of next.garbage) await store.remove(key);
    const clean = { ...next, garbage: [] };
    await commit(clean);
    return clean;
  }
  return next;
}
