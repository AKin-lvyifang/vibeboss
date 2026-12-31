import * as Schema from "effect/Schema";

const length = Schema.Finite.check(Schema.isGreaterThan(0));
const position = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

/** An area of an app window, in the CSS pixels of the page that asks. */
export const VibeBossWindowCaptureInput = Schema.Struct({
  area: Schema.Struct({ x: position, y: position, width: length, height: length }),
  /** The thread pop-out to look at; the main window when omitted. */
  threadPopoutName: Schema.optionalKey(Schema.String),
});
export type VibeBossWindowCaptureInput = typeof VibeBossWindowCaptureInput.Type;
