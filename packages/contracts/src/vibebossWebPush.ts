import * as Schema from "effect/Schema";
import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

export const WebPushEndpoint = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter((value) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      url.href !== value ||
      url.pathname === "/"
    )
      return false;
    const host = url.hostname;
    return (
      host.endsWith(".push.apple.com") ||
      host === "fcm.googleapis.com" ||
      host === "updates.push.services.mozilla.com" ||
      host.endsWith(".notify.windows.com")
    );
  }),
);

export const WebPushLookup = Schema.Struct({ endpoint: WebPushEndpoint });
export const WebPushSubscription = Schema.Struct({
  endpoint: WebPushEndpoint,
  keys: Schema.Struct({
    p256dh: Schema.String.check(Schema.isPattern(/^B[A-Za-z0-9_-]{86}$/)),
    auth: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/)),
  }),
  locale: Schema.optionalKey(Schema.Literals(["zh", "en"])),
});
export type WebPushSubscription = typeof WebPushSubscription.Type;

const notification = {
  version: Schema.Literal(1),
  title: Schema.String,
  body: Schema.String,
  tag: Schema.String,
};
export const WebPushPayload = Schema.Union([
  Schema.Struct({ ...notification, kind: Schema.Literal("test") }),
  Schema.Struct({
    ...notification,
    kind: Schema.Literals(["completed", "failed", "approval", "input"]),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
]);
export type WebPushPayload = typeof WebPushPayload.Type;
