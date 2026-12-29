import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const syncPreviewEnabled = Effect.fn("SyncPreview.enabled")(function* (
  devUrl: URL | undefined,
) {
  if (!devUrl) return false;
  return (
    (yield* Config.String("VIBEBOSS_DEVICE_FILE_SYNC").pipe(
      Config.withDefault(""),
      Effect.orElseSucceed(() => ""),
    )) === "1"
  );
});
