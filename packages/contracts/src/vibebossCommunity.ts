import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { MarketDate } from "./vibebossMarket.ts";
import { VibeBossProfile } from "./vibebossMobileAccess.ts";

export const CommunityItem = Schema.String.check(
  Schema.isPattern(/^(?:skill|plugin):[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/u),
);
const highlightText = TrimmedNonEmptyString.check(Schema.isMaxLength(1000));
const bilingual = Schema.Struct({ zh: highlightText, en: highlightText });
export const CommunityVoice = Schema.Struct({
  source: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  date: MarketDate,
  url: Schema.String.check(
    Schema.isMaxLength(2048),
    Schema.isPattern(/^https:\/\/[^\s]+$/u),
    Schema.makeFilter((value) => {
      const url = URL.parse(value);
      return !!url && url.protocol === "https:" && !url.username && !url.password;
    }),
  ),
  text: bilingual,
});
export type CommunityVoice = typeof CommunityVoice.Type;
export const CommunityHighlight = Schema.Struct({
  reason: Schema.optionalKey(bilingual),
  voices: Schema.optionalKey(
    Schema.Array(CommunityVoice).check(Schema.isMinLength(3), Schema.isMaxLength(5)),
  ),
});
export type CommunityHighlight = typeof CommunityHighlight.Type;
export const CommunityHighlights = Schema.Struct({
  format: Schema.Literal(1),
  updatedAt: IsoDateTime,
  items: Schema.Record(CommunityItem, CommunityHighlight),
  repos: Schema.Record(
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/u)),
    Schema.Struct({ stars: NonNegativeInt }),
  ),
});
export type CommunityHighlights = typeof CommunityHighlights.Type;

const Digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const Score = Schema.NullOr(Schema.Number);
const Stars = Schema.Literals([1, 2, 3, 4, 5]);
const Stat = Schema.Struct({
  total: NonNegativeInt,
  week: NonNegativeInt,
  count: NonNegativeInt,
  score: Score,
  version: Schema.String,
  digest: Digest,
});
export const CommunityStats = Schema.Struct({
  asOf: NonNegativeInt,
  items: Schema.Record(CommunityItem, Stat),
});
export type CommunityStats = typeof CommunityStats.Type;
export const CommunityReview = Schema.Struct({
  id: PositiveInt,
  alias: Schema.String,
  anonymous: Schema.optionalKey(Schema.Boolean),
  avatarUrl: Schema.optionalKey(VibeBossProfile.fields.avatarUrl),
  color: Schema.optionalKey(VibeBossProfile.fields.color),
  stars: Stars,
  text: Schema.String,
  updated: NonNegativeInt,
  rev: PositiveInt,
});
export type CommunityReview = typeof CommunityReview.Type;
const Rating = {
  score: Score,
  count: NonNegativeInt,
  stars: Schema.Tuple([
    NonNegativeInt,
    NonNegativeInt,
    NonNegativeInt,
    NonNegativeInt,
    NonNegativeInt,
  ]),
};
export const CommunityReviewsInput = Schema.Struct({
  item: CommunityItem,
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(20))),
});
export type CommunityReviewsInput = typeof CommunityReviewsInput.Type;
export const CommunityReviews = Schema.Struct({
  ...Rating,
  rows: Schema.Array(CommunityReview),
  nextCursor: Schema.NullOr(Schema.String),
});
export type CommunityReviews = typeof CommunityReviews.Type;
export const CommunityPolicyEntry = Schema.Struct({
  item: CommunityItem,
  version: Schema.String,
  digest: Schema.optionalKey(Digest),
  action: Schema.Literals(["delist", "disable"]),
  reason: Schema.String,
});
export type CommunityPolicyEntry = typeof CommunityPolicyEntry.Type;
export const CommunityPolicySnapshot = Schema.Struct({
  revision: NonNegativeInt,
  entries: Schema.Array(CommunityPolicyEntry),
});
export type CommunityPolicySnapshot = typeof CommunityPolicySnapshot.Type;
export const CommunityPolicyResult = Schema.Struct({
  ...CommunityPolicySnapshot.fields,
  online: Schema.Boolean,
});
export type CommunityPolicyResult = typeof CommunityPolicyResult.Type;

const boundedText = (limit: number) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) => {
        const size = Array.from(value.trim()).length;
        return size > 0 && size <= limit;
      },
      { expected: "nonempty text within the character limit" },
    ),
  );
const report = {
  type: Schema.Literal("report"),
  item: CommunityItem,
  category: Schema.Literals(["security", "spam", "abuse", "other"]),
  reason: boundedText(500),
};
export const CommunityCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("mine"),
    item: CommunityItem,
    reviewIds: Schema.Array(PositiveInt).check(Schema.isMaxLength(20)),
  }),
  Schema.Struct({
    type: Schema.Literal("review"),
    item: CommunityItem,
    stars: Stars,
    text: boundedText(300),
    anonymous: Schema.optionalKey(Schema.Boolean),
    expectedRevision: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("remove"),
    item: CommunityItem,
    expectedRevision: NonNegativeInt,
  }),
  Schema.Struct({
    ...report,
    targetType: Schema.Literal("review"),
    reviewId: PositiveInt,
    revision: PositiveInt,
  }),
  Schema.Struct({ ...report, targetType: Schema.Literal("item"), revision: Digest }),
]);
export type CommunityCommand = typeof CommunityCommand.Type;
const profile = Schema.Literal("profile");
export const DesktopCommunityCommand = Schema.Union([
  CommunityCommand,
  Schema.Struct({ type: profile, action: Schema.Literal("nickname"), nickname: Schema.String }),
  Schema.Struct({ type: profile, action: Schema.Literal("avatar"), png: Schema.Uint8Array }),
  Schema.Struct({ type: profile, action: Schema.Literal("reset") }),
]);
export type DesktopCommunityCommand = typeof DesktopCommunityCommand.Type;
export const CommunityInputError = Schema.Literals([
  "NICKNAME_INVALID",
  "NICKNAME_REQUIRED",
  "AVATAR_INVALID",
  "BODY_TOO_LARGE",
]);
const Mine = {
  review: Schema.NullOr(CommunityReview),
  revision: NonNegativeInt,
  hidden: Schema.Boolean,
};
export const CommunityReply = Schema.Union([
  Schema.Struct({ type: profile, profile: VibeBossProfile }),
  Schema.Struct({
    type: Schema.Literal("mine"),
    ...Mine,
    reportedItem: Schema.Boolean,
    reportedReviews: Schema.Array(PositiveInt),
  }),
  Schema.Struct({ type: Schema.Literals(["review", "remove"]), ...Mine, ...Rating }),
  Schema.Struct({
    type: Schema.Literal("report"),
    status: Schema.Literals(["pending", "resolved", "dismissed"]),
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    code: Schema.optionalKey(CommunityInputError),
    reason: Schema.Literals([
      "offline",
      "login",
      "invalid",
      "forbidden",
      "not_found",
      "conflict",
      "rate_limit",
    ]),
    retryAfter: Schema.optionalKey(NonNegativeInt),
  }),
]);
export type CommunityReply = typeof CommunityReply.Type;
export class CommunityUnavailable extends Schema.TaggedError<CommunityUnavailable>()(
  "CommunityUnavailable",
  {},
) {}
export const COMMUNITY_METHODS = {
  vibebossCommunityHighlights: "vibeboss.community.highlights",
  vibebossCommunityStats: "vibeboss.community.stats",
  vibebossCommunityReviews: "vibeboss.community.reviews",
  vibebossCommunityPolicy: "vibeboss.community.policy",
} as const;
const error = Schema.Union([CommunityUnavailable, EnvironmentAuthorizationError]);
export const communityRpcs = [
  Rpc.make(COMMUNITY_METHODS.vibebossCommunityHighlights, {
    payload: Schema.Struct({}),
    success: CommunityHighlights,
    error,
  }),
  Rpc.make(COMMUNITY_METHODS.vibebossCommunityStats, {
    payload: Schema.Struct({}),
    success: CommunityStats,
    error,
  }),
  Rpc.make(COMMUNITY_METHODS.vibebossCommunityReviews, {
    payload: CommunityReviewsInput,
    success: CommunityReviews,
    error,
  }),
  Rpc.make(COMMUNITY_METHODS.vibebossCommunityPolicy, {
    payload: Schema.Struct({ refresh: Schema.optionalKey(Schema.Boolean) }),
    success: CommunityPolicyResult,
    error,
  }),
] as const;
