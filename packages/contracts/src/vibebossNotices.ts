import * as Schema from "effect/Schema";

const Page = Schema.Literals(["capabilities", "agents", "usage", "mobile"]);
const ImageId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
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
  zh: Schema.optionalKey(Copy),
  en: Schema.optionalKey(Copy),
  image: Schema.optionalKey(ImageId),
  imageEn: Schema.optionalKey(ImageId),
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
  Schema.makeFilter((n) => {
    if (!n.zh && !n.en) return false;
    if (n.size === "l") {
      if (Boolean(n.zh) !== Boolean(n.image)) return false;
      if (n.imageEn && !n.en) return false;
      if (!n.zh && !n.imageEn) return false;
    } else if (n.image || n.imageEn) return false;
    if (n.zh && Boolean(n.zh.button) !== Boolean(n.action)) return false;
    if (n.en && Boolean(n.en.button) !== Boolean(n.action)) return false;
    if (n.zh?.body && n.en && !n.en.body) return false;
    return (
      n.endsAt > n.startsAt &&
      (n.timing === "page") === (n.page !== undefined) &&
      (n.size !== "s" || !(n.zh?.body || n.en?.body || n.action))
    );
  }),
);

// Only the desktop host supplies image URLs, built from the same origin as the list.
const VibeBossNotice = VibeBossPublicNotice.mapFields(
  (fields) => ({
    ...fields,
    imageUrl: Schema.optionalKey(Schema.String),
    imageEnUrl: Schema.optionalKey(Schema.String),
  }),
  { unsafePreserveChecks: true },
);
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
