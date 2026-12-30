import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { NonNegativeInt, PositiveInt } from "./baseSchemas.ts";

export const CommunityItem = Schema.String.check(
  Schema.isPattern(/^(?:skill|plugin):[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/u),
);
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
  action: Schema.Literals(["hold", "delist", "disable"]),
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
const Mine = {
  review: Schema.NullOr(CommunityReview),
  revision: NonNegativeInt,
  hidden: Schema.Boolean,
};
export const CommunityReply = Schema.Union([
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
  vibebossCommunityStats: "vibeboss.community.stats",
  vibebossCommunityReviews: "vibeboss.community.reviews",
  vibebossCommunityPolicy: "vibeboss.community.policy",
} as const;
const error = Schema.Union([CommunityUnavailable, EnvironmentAuthorizationError]);
export const communityRpcs = [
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
