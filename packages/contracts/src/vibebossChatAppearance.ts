import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Tint = Schema.NullOr(Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/i))).pipe(
  Schema.withDecodingDefault(Effect.succeed(null)),
);
const Emphasis = Schema.Literals(["theme", "plain", "marker", "solid", "dashed", "wavy"]).pipe(
  Schema.withDecodingDefault(Effect.succeed("theme" as const)),
);

// Only the key is a preference. The photo stays in this client's image store.
const ChatAppearance = Schema.Struct({
  background: Schema.Literals(["theme", "glow", "dots", "grid", "image"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("theme" as const)),
  ),
  wallpaperId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  intensity: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 35 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(15)),
  ),
  border: Schema.Literals(["theme", "none", "solid", "dashed", "dotted"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("theme" as const)),
  ),
  borderWidth: Schema.Literals([1, 2]).pipe(Schema.withDecodingDefault(Effect.succeed(1 as const))),
  radius: Schema.NullOr(Schema.Literals([0, 8, 16, 24])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  fontFamily: Schema.String.check(Schema.isMaxLength(200)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  fontSize: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 12, maximum: 24 }))).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  lineSpacing: Schema.Literals(["compact", "default", "relaxed"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("default" as const)),
  ),
  bubbleColor: Tint,
  bold: Emphasis,
  boldColor: Tint,
  boldWeight: Schema.NullOr(Schema.Literals([600, 700, 800, 900])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  italic: Emphasis,
  italicColor: Tint,
  underline: Emphasis,
  underlineColor: Tint,
  notification: Schema.Literals(["theme", "soft", "outline", "sticker"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("theme" as const)),
  ),
  motion: Schema.Literals(["theme", "subtle", "spring", "none"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("theme" as const)),
  ),
});

export const VibeBossChatAppearance = ChatAppearance.pipe(
  Schema.withDecodingDefault(Effect.succeed(Schema.decodeSync(ChatAppearance)({}))),
);
