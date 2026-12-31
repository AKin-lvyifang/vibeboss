import * as Schema from "effect/Schema";

export const VibeBossProfile = Schema.Struct({
  nickname: Schema.NullOr(Schema.NonEmptyString),
  avatarUrl: Schema.NullOr(
    Schema.String.check(
      Schema.isPattern(/^https:\/\/api\.echoink\.cn\/avatars\/vb-[a-f0-9-]{36}\.webp$/u),
    ),
  ),
  color: Schema.Literals([0, 1, 2, 3]),
});
export type VibeBossProfile = typeof VibeBossProfile.Type;

export const VibeBossAccountView = Schema.Struct({
  state: Schema.Literals([
    "signed-out",
    "pending",
    "unknown",
    "none",
    "trial",
    "active",
    "expiring",
    "expired",
  ]),
  code: Schema.optionalKey(Schema.String),
  authorizationUrl: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
  profile: Schema.optionalKey(VibeBossProfile),
  endsAt: Schema.optionalKey(Schema.Int),
  nextStartsAt: Schema.optionalKey(Schema.Int),
  remainingMinutes: Schema.optionalKey(Schema.Int),
  tickets: Schema.optionalKey(Schema.Int),
  canStart: Schema.optionalKey(Schema.Boolean),
  otherComputer: Schema.optionalKey(Schema.String),
  problem: Schema.optionalKey(
    Schema.Literals(["offline", "authorization", "storage", "trial", "session-expired"]),
  ),
  refreshing: Schema.Boolean,
});
export type VibeBossAccountView = typeof VibeBossAccountView.Type;

export const VibeBossMobileAccessCommand = Schema.Union([
  Schema.Struct({ action: Schema.Literal("status") }),
  Schema.Struct({
    action: Schema.Literals(["login", "cancel-login", "logout", "trial", "refresh"]),
  }),
  Schema.Struct({ action: Schema.Literal("free") }),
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
  account: Schema.optionalKey(VibeBossAccountView),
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
    "subscription-required",
    "device-mismatch",
    "verification-failed",
    "full",
    "retrying",
    "pending-release",
    "unconfigured",
  ]),
});
export type VibeBossMobileAccessState = typeof VibeBossMobileAccessState.Type;

// Agent replies must never carry account identifiers, browser challenges or network addresses.
export const VibeBossLineAction = Schema.Literals(["status", "refresh", "enable", "disable"]);
export type VibeBossLineAction = typeof VibeBossLineAction.Type;
export const VibeBossLineStatus = Schema.Struct({
  account: VibeBossAccountView.fields.state,
  refreshing: Schema.Boolean,
  tickets: VibeBossAccountView.fields.tickets,
  endsAt: VibeBossAccountView.fields.endsAt,
  route: VibeBossMobileAccessState.fields.route,
  enabled: Schema.Boolean,
  phase: VibeBossMobileAccessState.fields.phase,
  customConfigured: Schema.optionalKey(Schema.Boolean),
  canStartTrial: Schema.optionalKey(Schema.Boolean),
  deviceMismatch: Schema.optionalKey(Schema.Boolean),
});
export type VibeBossLineStatus = typeof VibeBossLineStatus.Type;
