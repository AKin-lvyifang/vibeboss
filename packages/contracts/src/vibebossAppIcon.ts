import * as Schema from "effect/Schema";

const Center = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

/** The square's size is relative to the source width, its center to each respective axis. */
export const VibeBossAppIconCrop = Schema.Struct({
  centerX: Center,
  centerY: Center,
  size: Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1)),
});
export type VibeBossAppIconCrop = typeof VibeBossAppIconCrop.Type;

export const VibeBossAppIcon = Schema.Struct({
  /** Finished 1024 × 1024 PNG data URL. */
  icon: Schema.String,
  /** Original image data URL for adjusting the crop later on this device. */
  source: Schema.String,
  crop: VibeBossAppIconCrop,
});
export type VibeBossAppIcon = typeof VibeBossAppIcon.Type;
