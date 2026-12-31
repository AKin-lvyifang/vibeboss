import * as Schema from "effect/Schema";
import {
  MarketId,
  MarketSkill,
  MarketDigest,
  type MarketIndex,
} from "@t3tools/contracts/vibebossMarket";
import { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { itemPattern, type Kind } from "./CommunityRules.ts";

// Never obtain a verification key from an index or the UI.
export const releaseKeys: { official: string; community: string } = {
  official: "MCowBQYDK2VwAyEA4KNfcMvpEc2OqTxJFEzETthAT0aTeIAeuQliZrghi+Y=",
  community: "MCowBQYDK2VwAyEAax0+oxDUi8LeB7tCmga5qlP4npvVZ/cZ+TXwDKYw9IU=",
};
export const storageOrigin = "https://vibeboss-community.oss-cn-hongkong.aliyuncs.com/";
const objectKey = Schema.String.check(
  Schema.isPattern(/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,199}\/)?[a-f0-9]{64}\.(?:zip|webp)$/u),
);
const effective = Schema.Struct({
  repoId: Schema.Int,
  ownerId: Schema.Int,
  repo: Schema.String,
  version: Schema.String,
  commit: Schema.String,
  category: MarketId,
  files: Schema.Array(objectKey),
  entry: Schema.Union([MarketSkill, PluginListing]),
});
const report = Schema.Struct({
  repoId: Schema.Int,
  ownerId: Schema.Int,
  repo: Schema.String,
  version: Schema.String,
  commit: Schema.String,
  id: Schema.String,
  status: Schema.Literals([
    "listed",
    "rejected",
    "removed",
    "unavailable",
    "held",
    "checking",
    "publishing",
  ]),
  checkedAt: Schema.String,
  dependencies: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        version: Schema.String,
        ecosystem: Schema.Literals(["PyPI", "npm"]),
        checkedAt: Schema.String,
      }),
    ),
  ),
  issues: Schema.Array(
    Schema.Struct({
      code: Schema.String,
      path: Schema.String,
      hint: Schema.String,
      line: Schema.optionalKey(Schema.Int),
    }),
  ),
});
export const Catalog = Schema.Struct({
  kind: Schema.Literals(["skill", "plugin"]),
  format: Schema.Literal(1),
  run: Schema.String,
  checkedAt: Schema.String,
  items: Schema.Array(effective),
  results: Schema.Array(report),
  bindings: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      repoId: Schema.Int,
      ownerId: Schema.Int,
      version: Schema.String,
      commit: Schema.String,
      digest: Schema.optionalKey(MarketDigest),
    }),
  ),
  garbage: Schema.Array(objectKey),
});
export type Catalog = typeof Catalog.Type;
export type Entry = typeof effective.Type;
export type Report = typeof report.Type;
export const decodeCatalog = Schema.decodeUnknownSync(Catalog, { onExcessProperty: "error" });
export const parseCatalog = Schema.decodeSync(Schema.fromJsonString(Catalog), {
  onExcessProperty: "error",
});
const envelope = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ payload: Schema.String, signature: Schema.String })),
);
type SignaturePurpose = Kind | "highlights";
export function bytesToSign(
  kind: SignaturePurpose,
  scope: "official" | "community",
  payload: string,
) {
  return new TextEncoder().encode("vibeboss/" + scope + "/" + kind + "/1\n" + payload);
}
export async function verifyIndex(
  raw: string,
  key: string,
  kind: SignaturePurpose,
  scope: "official" | "community",
) {
  if (!key) throw new Error("Unconfigured trust root");
  const { payload, signature } = envelope(raw);
  const publicKey = await crypto.subtle.importKey(
    "spki",
    Uint8Array.from(Buffer.from(key, "base64")),
    "Ed25519",
    false,
    ["verify"],
  );
  if (
    !(await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      Uint8Array.from(Buffer.from(signature, "base64")),
      bytesToSign(kind, scope, payload),
    ))
  )
    throw new Error("Invalid catalog signature");
  return payload;
}
function matches(item: Entry, base: MarketSkill | PluginListing | undefined) {
  const { entry, repo, commit } = item;
  if (entry.label === "community")
    return (
      !base &&
      itemPattern.test(entry.id) &&
      !entry.id.startsWith("vibeboss.") &&
      !entry.id.startsWith("trial.")
    );
  if (entry.label !== "verified" || base?.label !== "verified") return false;
  const prefix = "https://github.com/" + repo + "/tree/";
  return (
    base.source.startsWith(prefix) &&
    entry.source.startsWith(prefix + commit + "/") &&
    base.source.slice(prefix.length + 40) === entry.source.slice(prefix.length + 40)
  );
}
export function mergeSkills(base: MarketIndex, feed: Catalog): MarketIndex {
  if (feed.kind !== "skill") throw new Error("Unexpected catalog");
  const items = new Map(base.skills.map((s) => [s.id, s]));
  const groups = base.groups.map((g) => ({ ...g, skills: [...g.skills] as [string, ...string[]] }));
  for (const item of feed.items) {
    const s = item.entry,
      group = groups.find((g) => g.id === item.category);
    if (!group || !("via" in s) || s.via !== "zip" || !matches(item, items.get(s.id))) continue;
    if (
      s.label === "community" &&
      (s.id !== s.folder ||
        [...items.values()].some((v) =>
          v.via === "zip"
            ? v.folder.toLowerCase() === s.folder.toLowerCase()
            : v.members.some((m) => m.id.toLowerCase() === s.folder.toLowerCase()),
        ))
    )
      continue;
    if (s.label === "verified" && !group.skills.includes(s.id)) continue;
    items.set(s.id, { ...s, distribution: "community" });
    if (!group.skills.includes(s.id)) group.skills.push(s.id);
  }
  return { ...base, skills: [...items.values()], groups };
}
export function mergePlugins(base: readonly PluginListing[], feed: Catalog, root: string) {
  if (feed.kind !== "plugin") throw new Error("Unexpected catalog");
  const items = new Map(base.map((p) => [p.id, p]));
  for (const item of feed.items) {
    const p = item.entry;
    if (!("runtime" in p) || !matches(item, items.get(p.id))) continue;
    const asset = (key: string) => {
      if (!item.files.includes(key) || !/^[a-f0-9]{64}\.webp$/u.test(key))
        throw new Error("Invalid image key");
      return new URL(key, root).href;
    };
    items.set(p.id, {
      ...p,
      distribution: "community",
      ...(p.icon ? { icon: asset(p.icon) } : {}),
      ...(p.cover ? { cover: asset(p.cover) } : {}),
      screenshots: p.screenshots.map((s) => ({ ...s, url: asset(s.url) })),
    });
  }
  return [...items.values()];
}
