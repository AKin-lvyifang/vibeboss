import * as Schema from "effect/Schema";

const Page = Schema.Literals(["capabilities", "agents", "usage", "mobile"]);
const Copy = Schema.Struct({
  title: Schema.NonEmptyString,
  body: Schema.optionalKey(Schema.NonEmptyString),
  button: Schema.optionalKey(Schema.NonEmptyString),
});
const Action = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("url"),
    url: Schema.String.check(
      Schema.makeFilter((url) => URL.canParse(url) && new URL(url).protocol === "https:"),
    ),
  }),
  Schema.Struct({ type: Schema.Literal("page"), page: Page }),
  Schema.Struct({ type: Schema.Literal("update") }),
]);

export const VibeBossPublicNotice = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  size: Schema.Literals(["s", "m", "l"]),
  zh: Copy,
  en: Schema.optionalKey(Copy),
  image: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))),
  action: Schema.optionalKey(Action),
  audience: Schema.Literals(["all", "signed-in", "active", "trial", "expiring", "expired", "none"]),
  platform: Schema.Literals(["all", "mac", "win"]),
  version: Schema.optionalKey(
    Schema.Struct({
      op: Schema.Literals(["lt", "gte"]),
      value: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
    }),
  ),
  timing: Schema.Literals(["now", "launch", "idle", "page"]),
  page: Schema.optionalKey(Page),
  repeat: Schema.Literals(["once", "daily"]),
  startsAt: Schema.Int,
  endsAt: Schema.Int,
}).check(
  Schema.makeFilter(
    (n) =>
      n.endsAt > n.startsAt &&
      (n.size === "l") === (n.image !== undefined) &&
      (n.timing === "page") === (n.page !== undefined) &&
      (n.size !== "s" || !(n.zh.body || n.en?.body || n.action)) &&
      Boolean(n.action) === Boolean(n.zh.button) &&
      (!n.en || (Boolean(n.en.button) === Boolean(n.zh.button) && (!n.zh.body || !!n.en.body))),
  ),
);

// Only the desktop host supplies an image URL, built from the same origin as the list.
const VibeBossNotice = Schema.Struct({
  ...VibeBossPublicNotice.fields,
  imageUrl: Schema.optionalKey(Schema.String),
});
export type VibeBossNotice = typeof VibeBossNotice.Type;

export const VibeBossNoticesResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(false) }),
  Schema.Struct({
    ok: Schema.Literal(true),
    serverTimeAt: Schema.Int,
    platform: Schema.Literals(["mac", "win", "other"]),
    version: Schema.String,
    notices: Schema.Array(VibeBossNotice),
  }),
]);
export type VibeBossNoticesResult = typeof VibeBossNoticesResult.Type;
