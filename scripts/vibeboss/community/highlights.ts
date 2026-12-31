import { NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import {
  CommunityHighlight,
  CommunityHighlights,
  CommunityItem,
  CommunityVoice,
} from "@t3tools/contracts/vibebossCommunity";
import { verifyHighlights } from "@t3tools/shared/VibeBossCommunityHighlights";
import * as Schema from "effect/Schema";
import { signedIndex, type Publish } from "./publication.ts";

const source = Schema.Struct({
  format: CommunityHighlights.fields.format,
  items: Schema.Record(
    CommunityItem,
    Schema.Struct({
      ...CommunityHighlight.fields,
      voices: Schema.optionalKey(Schema.Array(CommunityVoice)),
    }).check(Schema.makeFilter((item) => !!item.reason || !!item.voices?.length)),
  ).check(Schema.makeFilter((items) => Object.keys(items).length > 0)),
});
const strict = { onExcessProperty: "error" } as const;
export const checkHighlights = Schema.decodeUnknownSync(source, strict);
const readPlan = Schema.decodeUnknownSync(
  Schema.Struct({
    source,
    stars: Schema.Record(CommunityHighlights.fields.repos.key, Schema.NullOr(NonNegativeInt)),
  }),
  strict,
);
const encode = Schema.encodeSync(Schema.fromJsonString(CommunityHighlights));

export async function publishHighlights(
  plan: unknown,
  previous: string | null,
  { now, publicKey, sign, store }: Pick<Publish, "now" | "publicKey" | "sign" | "store">,
) {
  const { source, stars } = readPlan(plan);
  const prior = previous === null ? undefined : await verifyHighlights(previous, publicKey);
  const repos: Record<string, { stars: number }> = {};
  for (const [repo, count] of Object.entries(stars)) {
    const value = count ?? prior?.repos[repo]?.stars;
    if (value !== undefined) repos[repo] = { stars: value };
  }
  const items: Record<string, CommunityHighlight> = {};
  for (const [id, { reason, voices }] of Object.entries(source.items)) {
    const show = voices && voices.length >= 3;
    if (!reason && !show) continue;
    items[id] = {
      ...(reason ? { reason } : {}),
      ...(show ? { voices: voices.slice(0, 5) } : {}),
    };
  }
  const payload = encode({ format: 1, updatedAt: now, repos, items });
  const body = await signedIndex("highlights", "community", payload, sign, publicKey);
  if (body.length > 2 * 1024 * 1024) throw new Error("Highlights size limit reached");
  await store.put("highlights.json", body);
}
