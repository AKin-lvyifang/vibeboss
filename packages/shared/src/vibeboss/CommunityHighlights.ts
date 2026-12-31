import { ForwardCompatibleArray, ForwardCompatibleOptional } from "@t3tools/contracts/baseSchemas";
import { CommunityHighlights, CommunityVoice } from "@t3tools/contracts/vibebossCommunity";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { verifyIndex } from "./CommunityCatalog.ts";

const fields = CommunityHighlights.fields;
const decode = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      ...fields,
      items: Schema.Record(fields.items.key, Schema.Unknown),
      repos: Schema.Record(fields.repos.key, Schema.Unknown),
    }),
  ),
);
const decodeItem = Schema.decodeUnknownResult(
  Schema.Struct({
    reason: ForwardCompatibleOptional(CommunityVoice.fields.text),
    voices: ForwardCompatibleOptional(ForwardCompatibleArray(CommunityVoice)),
  }),
);
const decodeRepo = Schema.decodeUnknownResult(fields.repos.value);

export async function verifyHighlights(raw: string, key: string): Promise<CommunityHighlights> {
  const data = decode(await verifyIndex(raw, key, "highlights", "community"));
  return {
    ...data,
    items: Record.filterMap(data.items, (value) => {
      const item = decodeItem(value);
      if (Result.isFailure(item)) return Result.failVoid;
      const { reason, voices } = item.success;
      // Count only readable voices. A bad link must not hide a separate recommendation.
      const show = voices && voices.length >= 3;
      if (!reason && !show) return Result.failVoid;
      return Result.succeed({
        ...(reason ? { reason } : {}),
        ...(show ? { voices: voices.slice(0, 5) } : {}),
      });
    }),
    repos: Record.filterMap(data.repos, (value) => decodeRepo(value)),
  };
}
