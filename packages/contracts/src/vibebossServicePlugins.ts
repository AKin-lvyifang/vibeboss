import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { McpServerName } from "./agentTools.ts";
import {
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString as Text,
} from "./baseSchemas.ts";
import { MarketDigest, MarketText } from "./vibebossMarket.ts";

const ServiceId = Text.check(Schema.isPattern(/^vibeboss\.[a-z0-9][a-z0-9-]{0,99}$/u));
const names = Schema.Array(Text).check(Schema.isUnique());
const connection = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("http"),
    url: Text,
    headers: Schema.optionalKey(Schema.Record(Text, Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("stdio"),
    command: Schema.Literals(["npx", "uvx"]),
    args: Schema.NonEmptyArray(Text),
    env: Schema.optionalKey(Schema.Record(Text, Schema.String)),
  }),
]);
const field = Schema.Struct({
  id: Text,
  label: MarketText,
  helpUrl: Text,
  placement: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("header"),
      name: Text,
      prefix: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({ type: Schema.Literal("query"), name: Text }),
    Schema.Struct({ type: Schema.Literal("env"), name: Text }),
  ]),
});
const auth = Schema.Union([
  Schema.Struct({ type: Schema.Literal("none") }),
  Schema.Struct({
    type: Schema.Literal("oauth"),
    clientId: Schema.optionalKey(Text),
    callbackPort: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(65535))),
    scopes: Schema.optionalKey(names),
    resource: Schema.optionalKey(Text),
  }),
  Schema.Struct({ type: Schema.Literal("key"), fields: Schema.NonEmptyArray(field) }),
  // Until a GitHub app is configured, saveKey accepts the personal access token in values.token.
  Schema.Struct({ type: Schema.Literal("github") }),
]);

export const ServiceManifest = Schema.Struct({
  id: ServiceId,
  version: Text.check(Schema.isPattern(/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/u)),
  name: MarketText,
  summary: MarketText,
  example: MarketText,
  about: MarketText,
  author: Text,
  icon: Schema.optionalKey(Text),
  category: Schema.Literals([
    "project",
    "canvas",
    "data",
    "office",
    "video",
    "design",
    "know",
    "dev",
    "map",
    "biz",
  ]),
  connection,
  auth,
  actions: Schema.Struct({ read: names, write: names, always: names }),
});
export type ServiceManifest = typeof ServiceManifest.Type;
export const ServiceCatalogEntry = Schema.Struct({
  ...ServiceManifest.fields,
  digest: MarketDigest,
});
// Only generated for clients. It is not part of a signed manifest or its digest.
export const ServiceListing = Schema.Struct({
  ...ServiceCatalogEntry.fields,
  actionCounts: Schema.optionalKey(
    Schema.Struct({ read: NonNegativeInt, write: NonNegativeInt, always: NonNegativeInt }),
  ),
});
export type ServiceListing = typeof ServiceListing.Type;

const operation = Schema.Struct({
  name: Text,
  level: Schema.Literals(["read", "write", "always"]),
  description: Schema.optionalKey(Schema.String),
});
export const ServiceInstalled = Schema.Struct({
  plugin: ServiceListing,
  serverName: McpServerName,
  enabled: Schema.Boolean,
  blockedReason: Schema.optionalKey(Text),
  delisted: Schema.optionalKey(Schema.Boolean),
  status: Schema.Literals([
    "no-login",
    "login-required",
    "signing-in",
    "signed-in",
    "expired",
    "key-required",
    "key-saved",
    "missing-program",
    "unavailable",
  ]),
  missingProgram: Schema.optionalKey(Schema.Literals(["npx", "uvx"])),
  hasKey: Schema.Boolean,
  operations: Schema.Array(operation),
});
export type ServiceInstalled = typeof ServiceInstalled.Type;

export class ServicePluginError extends Schema.TaggedError<ServicePluginError>()(
  "ServicePluginError",
  {
    reason: Schema.Literals([
      "not_implemented",
      "invalid_input",
      "unavailable",
      "failed",
      "expired",
      "denied",
      "port_busy",
      "invalid_key",
    ]),
  },
) {}
export const SERVICE_METHODS = {
  vibebossServicePrepare: "vibeboss.service.prepare",
  vibebossServiceInstall: "vibeboss.service.install",
  vibebossServiceSetEnabled: "vibeboss.service.setEnabled",
  vibebossServiceRemove: "vibeboss.service.remove",
  vibebossServiceSignInStart: "vibeboss.service.signInStart",
  vibebossServiceSignInStatus: "vibeboss.service.signInStatus",
  vibebossServiceSignInComplete: "vibeboss.service.signInComplete",
  vibebossServiceSignInCancel: "vibeboss.service.signInCancel",
  vibebossServiceSignOut: "vibeboss.service.signOut",
  vibebossServiceSaveKey: "vibeboss.service.saveKey",
  vibebossServiceRemoveKey: "vibeboss.service.removeKey",
} as const;

export const serviceSelection = { id: ServiceId, digest: MarketDigest };
const selection = Schema.Struct(serviceSelection);
const attempt = { ...serviceSelection, attemptId: Text };
const result = Schema.Struct({
  state: Schema.Literals(["pending", "succeeded", "cancelled", "expired", "failed"]),
  connected: Schema.Boolean,
});
const error = Schema.Union([ServicePluginError, EnvironmentAuthorizationError]);
const response = { error, success: ServiceInstalled };
export const serviceAuthRpcs = [
  Rpc.make(SERVICE_METHODS.vibebossServiceSignInStart, {
    payload: Schema.Struct({ ...serviceSelection, threadId: Schema.optionalKey(ThreadId) }),
    error,
    success: Schema.Struct({ attemptId: Text, authorizationUrl: Text, expiresAt: NonNegativeInt }),
  }),
  Rpc.make(SERVICE_METHODS.vibebossServiceSignInStatus, {
    payload: Schema.Struct(attempt),
    error,
    success: result,
  }),
  Rpc.make(SERVICE_METHODS.vibebossServiceSignInComplete, {
    payload: Schema.Struct({ ...attempt, callbackUrl: Text }),
    error,
    success: result,
  }),
  Rpc.make(SERVICE_METHODS.vibebossServiceSignInCancel, {
    payload: Schema.Struct(attempt),
    error,
    success: Schema.Void,
  }),
  Rpc.make(SERVICE_METHODS.vibebossServiceSignOut, { payload: selection, ...response }),
  Rpc.make(SERVICE_METHODS.vibebossServiceSaveKey, {
    payload: Schema.Struct({ ...serviceSelection, values: Schema.Record(Text, Text) }),
    ...response,
  }),
  Rpc.make(SERVICE_METHODS.vibebossServiceRemoveKey, { payload: selection, ...response }),
] as const;
