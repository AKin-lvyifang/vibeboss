import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Tint = Schema.NullOr(Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/i))).pipe(
  Schema.withDecodingDefault(Effect.succeed(null)),
);
const Emphasis = Schema.Literals(["theme", "plain", "marker", "solid", "dashed", "wavy"]).pipe(
  Schema.withDecodingDefault(Effect.succeed("theme" as const)),
);

const FontFamily = Schema.String.check(Schema.isMaxLength(200));
// Theme CSS can reference the font variable, so it must never contain a CSS function or escape.
const ThemeFontFamily = FontFamily.check(Schema.isPattern(/^[^"'\\(){};\r\n]*$/)).pipe(
  Schema.withDecodingDefault(Effect.succeed("")),
);
const FontSize = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 12, maximum: 24 })),
).pipe(Schema.withDecodingDefault(Effect.succeed(null)));
const LineSpacing = Schema.Literals(["compact", "default", "relaxed"]);
const Intensity = Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 35 })).pipe(
  Schema.withDecodingDefault(Effect.succeed(15)),
);

export const ThemeChatStyle = Schema.Struct({
  background: Schema.Literals(["theme", "glow", "dots", "grid"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("theme" as const)),
  ),
  intensity: Intensity,
  border: Schema.Literals(["theme", "none", "solid", "dashed", "dotted"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("theme" as const)),
  ),
  borderWidth: Schema.Literals([1, 2]).pipe(Schema.withDecodingDefault(Effect.succeed(1 as const))),
  radius: Schema.NullOr(Schema.Literals([0, 8, 16, 24])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  fontFamily: ThemeFontFamily,
  fontSize: FontSize,
  lineSpacing: LineSpacing.pipe(Schema.withDecodingDefault(Effect.succeed("default" as const))),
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

export type ThemeChatStyle = typeof ThemeChatStyle.Type;

const ChatTypographyFields = Schema.Struct({
  fontFamily: FontFamily.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  fontSize: FontSize,
  lineSpacing: Schema.NullOr(LineSpacing).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export const ChatTypography = ChatTypographyFields.pipe(
  Schema.withDecodingDefault(Effect.succeed(Schema.decodeSync(ChatTypographyFields)({}))),
);

// Only the key is a preference. The photo stays in this client's image store.
const ChatWallpaperFields = Schema.Struct({
  id: Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  intensity: Intensity,
});
export const ChatWallpaper = ChatWallpaperFields.pipe(
  Schema.withDecodingDefault(Effect.succeed(Schema.decodeSync(ChatWallpaperFields)({}))),
);
