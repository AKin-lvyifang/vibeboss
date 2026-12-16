import * as Schema from "effect/Schema";

export const VibeBossMobileAccessCommand = Schema.Union([
  Schema.Struct({ action: Schema.Literal("status") }),
  Schema.Struct({ action: Schema.Literal("free"), invite: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ action: Schema.Literal("disable") }),
  Schema.Struct({ action: Schema.Literal("forget") }),
  Schema.Struct({
    action: Schema.Literal("enable"),
    domain: Schema.String,
    token: Schema.optionalKey(Schema.String),
  }),
]);
export type VibeBossMobileAccessCommand = typeof VibeBossMobileAccessCommand.Type;

export const VibeBossMobileAccessState = Schema.Struct({
  enabled: Schema.Boolean,
  route: Schema.optionalKey(Schema.Literals(["free", "custom"])),
  customDomain: Schema.optionalKey(Schema.String),
  enrolled: Schema.optionalKey(Schema.Boolean),
  domain: Schema.String,
  localUrl: Schema.String,
  phase: Schema.Literals([
    "off",
    "blocked",
    "starting",
    "installing",
    "online",
    "offline",
    "wrong-server",
    "port-changed",
    "storage-error",
    "install-error",
    "process-error",
    "invalid",
    "invite-required",
    "full",
    "retrying",
    "pending-release",
    "unconfigured",
  ]),
});
export type VibeBossMobileAccessState = typeof VibeBossMobileAccessState.Type;
