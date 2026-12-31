import {
  SERVICE_METHODS as S,
  ServiceInstalled,
  ServiceListing,
  serviceSelection,
  serviceAuthRpcs,
} from "./vibebossServicePlugins.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  ForwardCompatibleArray,
  ProjectId,
  ThreadId,
  TurnItemId,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString as Text,
} from "./baseSchemas.ts";
import { MarketDigest, MarketText } from "./vibebossMarket.ts";

export const PluginId = Text.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,38}\.[a-z0-9][a-z0-9-]{0,99}$/u),
);
const ToolName = Text.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/u));
const ObjectData = Schema.Record(Schema.String, Schema.Unknown);
const Surface = Schema.Literals(["side", "panel", "chat"]);
const Reason = { reason: MarketText };
export const PluginPermission = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("storage"), ...Reason }),
  Schema.Struct({
    kind: Schema.Literal("project.read"),
    extensions: Schema.NonEmptyArray(Schema.Literals(["csv", "xlsx"])),
    ...Reason,
  }),
  Schema.Struct({ kind: Schema.Literal("network"), hosts: Schema.NonEmptyArray(Text), ...Reason }),
  Schema.Struct({
    kind: Schema.Literal("program"),
    programs: Schema.NonEmptyArray(Text),
    ...Reason,
  }),
]);
export const PluginManifest = Schema.Struct({
  format: Schema.Literal(1),
  api: Schema.Literal(1),
  id: PluginId,
  version: Text.check(Schema.isPattern(/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/u)),
  name: MarketText,
  summary: MarketText,
  example: MarketText,
  category: Schema.Literals(["project", "canvas", "data", "office", "video", "design"]),
  tags: Schema.optionalKey(Schema.Array(MarketText)),
  features: Schema.optionalKey(Schema.Array(MarketText)),
  runtime: Schema.Literals(["quickjs", "process"]),
  places: Schema.NonEmptyArray(Schema.Literals(["side", "panel", "chat", "tool"])).check(
    Schema.isUnique(),
  ),
  permissions: Schema.Array(PluginPermission),
  tools: Schema.Array(
    Schema.Struct({
      name: ToolName,
      description: MarketText,
      from: Schema.NonEmptyArray(Schema.Literals(["agent", "side", "panel", "chat"])),
      uses: Schema.Array(
        Schema.Literals(["storage.read", "storage.write", "project.read", "network", "program"]),
      ),
      inputSchema: ObjectData,
      view: Schema.optionalKey(Schema.Literal("chat")),
    }),
  ),
});
export type PluginManifest = typeof PluginManifest.Type;
export const PluginListing = Schema.Struct({
  ...PluginManifest.fields,
  digest: MarketDigest,
  bytes: PositiveInt,
  author: Text,
  label: Schema.Literals(["official", "verified", "community", "trial"]),
  detail: MarketText,
  changes: Schema.optionalKey(MarketText),
  distribution: Schema.optionalKey(Schema.Literal("community")),
  commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u))),
  repoId: Schema.optionalKey(PositiveInt),
  ownerId: Schema.optionalKey(PositiveInt),
  licenseText: Schema.optionalKey(Schema.String),
  license: Text,
  updatedAt: Text,
  source: Text,
  icon: Schema.optionalKey(Text),
  cover: Schema.optionalKey(Text),
  screenshots: Schema.Array(Schema.Struct({ url: Text, caption: Schema.optionalKey(MarketText) })),
});
export type PluginListing = typeof PluginListing.Type;

export const PluginInstalled = Schema.Struct({
  plugin: PluginListing,
  enabled: Schema.Boolean,
  revision: NonNegativeInt,
  blockedReason: Schema.optionalKey(Text),
  delisted: Schema.optionalKey(Schema.Boolean),
  rolledBackFrom: Schema.optionalKey(Text),
  loadFailed: Schema.optionalKey(Schema.Boolean),
});
export type PluginInstalled = typeof PluginInstalled.Type;
export const PluginSnapshot = Schema.Struct({
  installed: Schema.Array(PluginInstalled),
  installedServices: Schema.optionalKey(ForwardCompatibleArray(ServiceInstalled)),
  running: Schema.Array(
    Schema.Struct({ id: PluginId, jobId: Text, tool: Text, startedAt: NonNegativeInt }),
  ),
});
export type PluginSnapshot = typeof PluginSnapshot.Type;
export const PluginOutput = Schema.Struct({
  text: Schema.String,
  data: Schema.optionalKey(Schema.Unknown),
});
export type PluginOutput = typeof PluginOutput.Type;
export const PluginOpen = Schema.Struct({
  id: PluginId,
  surface: Surface,
  projectId: Schema.optionalKey(ProjectId),
  threadId: Schema.optionalKey(ThreadId),
  itemId: Schema.optionalKey(TurnItemId),
});
export type PluginOpen = typeof PluginOpen.Type;
export const PluginView = Schema.Struct({
  mountId: Text,
  html: Text,
  panelAsset: Schema.optionalKey(Schema.Struct({ relativeUrl: Text, digest: MarketDigest })),
  plugin: PluginListing,
  surface: Surface,
  revision: NonNegativeInt,
  projectId: Schema.optionalKey(ProjectId),
  result: Schema.optionalKey(PluginOutput),
});
export type PluginView = typeof PluginView.Type;
export const PluginInvoke = Schema.Struct({ mountId: Text, tool: ToolName, input: ObjectData });
export type PluginInvoke = typeof PluginInvoke.Type;
export class PluginError extends Schema.TaggedError<PluginError>()("PluginError", {
  reason: Schema.Literals([
    "offline",
    "bad_package",
    "too_large",
    "write_failed",
    "not_found",
    "delist",
    "disable",
    "changed",
    "denied",
    "blocked",
    "incompatible",
    "timeout",
    "resource_limit",
    "conflict",
    "plugin_error",
    "load_failed",
    "stopped",
    "invalid_input",
  ]),
  policyReason: Schema.optionalKey(Schema.String),
}) {}
export const PLUGIN_METHODS = {
  ...S,
  vibebossPluginsList: "vibeboss.plugins.list",
  vibebossPluginsSubscribe: "vibeboss.plugins.subscribe",
  vibebossPluginsPrepare: "vibeboss.plugins.prepare",
  vibebossPluginsInstall: "vibeboss.plugins.install",
  vibebossPluginsSetEnabled: "vibeboss.plugins.setEnabled",
  vibebossPluginsRemove: "vibeboss.plugins.remove",
  vibebossPluginsUndoRemove: "vibeboss.plugins.undoRemove",
  vibebossPluginsOpen: "vibeboss.plugins.open",
  vibebossPluginsInvoke: "vibeboss.plugins.invoke",
  vibebossPluginsClose: "vibeboss.plugins.close",
  vibebossPluginsStop: "vibeboss.plugins.stop",
} as const;

const selection = { id: PluginId, digest: MarketDigest };
const error = Schema.Union([PluginError, EnvironmentAuthorizationError]);
const mutation = { error, success: PluginSnapshot };
export const pluginRpcs = [
  ...serviceAuthRpcs,
  Rpc.make(S.vibebossServicePrepare, {
    payload: Schema.Struct(serviceSelection),
    error,
    success: Schema.Struct({ current: ServiceListing, target: ServiceListing, consentRef: Text }),
  }),
  Rpc.make(S.vibebossServiceInstall, {
    payload: Schema.Struct({ ...serviceSelection, consentRef: Schema.optionalKey(Text) }),
    ...mutation,
  }),
  Rpc.make(S.vibebossServiceSetEnabled, {
    payload: Schema.Struct({ ...serviceSelection, enabled: Schema.Boolean }),
    ...mutation,
  }),
  Rpc.make(S.vibebossServiceRemove, { payload: Schema.Struct(serviceSelection), ...mutation }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsList, {
    payload: Schema.Struct({
      refresh: Schema.optionalKey(Schema.Boolean),
      serviceId: Schema.optionalKey(serviceSelection.id),
    }),
    error,
    success: Schema.Struct({
      plugins: Schema.Array(PluginListing),
      services: Schema.optionalKey(ForwardCompatibleArray(ServiceListing)),
      offline: Schema.Boolean,
      ...PluginSnapshot.fields,
    }),
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsSubscribe, {
    payload: Schema.Struct({}),
    stream: true,
    ...mutation,
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsPrepare, {
    payload: Schema.Struct(selection),
    error,
    success: Schema.Struct({
      current: PluginListing,
      target: PluginListing,
      changedFiles: Schema.Array(Text),
      consentRef: Text,
    }),
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsInstall, {
    payload: Schema.Struct({ ...selection, consentRef: Schema.optionalKey(Text) }),
    ...mutation,
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsSetEnabled, {
    payload: Schema.Struct({ ...selection, enabled: Schema.Boolean }),
    ...mutation,
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsRemove, {
    payload: Schema.Struct(selection),
    error,
    success: Schema.Struct({ ...PluginSnapshot.fields, at: NonNegativeInt }),
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsUndoRemove, {
    payload: Schema.Struct({ id: PluginId, at: NonNegativeInt }),
    ...mutation,
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsOpen, { payload: PluginOpen, error, success: PluginView }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsInvoke, {
    payload: PluginInvoke,
    error,
    success: PluginOutput,
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsClose, {
    payload: Schema.Struct({ mountId: Text }),
    error,
    success: Schema.Void,
  }),
  Rpc.make(PLUGIN_METHODS.vibebossPluginsStop, {
    payload: Schema.Struct({ jobId: Text }),
    error,
    success: Schema.Void,
  }),
] as const;
