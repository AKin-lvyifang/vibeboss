import { McpServerName, suggestMcpServerName } from "@t3tools/contracts/agentTools";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import { PluginError } from "@t3tools/contracts/vibebossPlugins";
import {
  ServicePluginError,
  ServiceCatalogEntry,
  type ServiceListing,
  type ServiceInstalled,
} from "@t3tools/contracts/vibebossServicePlugins";
import type { CommunityPolicySnapshot } from "@t3tools/contracts/vibebossCommunity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as McpGateway from "../../mcp/McpGateway.ts";
import * as Settings from "../../serverSettings.ts";
import * as Policy from "../CommunityPolicy.ts";
import type { Catalog } from "./PluginPackages.ts";
import type { Client } from "./PluginStore.ts";
import { makeGitHub } from "./ServiceGitHub.ts";
import { makeKeys } from "./ServiceKeys.ts";
import { makeLogin } from "./ServiceLogin.ts";
import { routeKey } from "./ServiceRoutes.ts";

const record = Schema.Struct({
  plugin: ServiceCatalogEntry,
  serverName: McpServerName,
  enabled: Schema.Boolean,
  credentialVersion: Schema.String,
  hasKey: Schema.optionalKey(Schema.Boolean),
  login: Schema.optionalKey(Schema.Literals(["signed-in", "expired", "login-required"])),
  blockedReason: Schema.optionalKey(Schema.String),
});
export type Installation = typeof record.Type;
type Selection = { id: string; digest: string };
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(record));
const encode = Schema.encodeSync(Schema.fromJsonString(record));
const target = ({ id, version, digest }: ServiceListing) => ({
  item: "plugin:" + id,
  version,
  digest,
});
const changed = () => new PluginError({ reason: "changed" });
const authFailure = () => new ServicePluginError({ reason: "failed" });
const failed = () => new PluginError({ reason: "write_failed" });

// Copy only at the API boundary. Installation, consent and routing always retain the signed rules.
function forClient(
  plugin: ServiceListing,
  detailId?: string,
  operations?: ServiceInstalled["operations"],
): ServiceListing {
  const { read, write, always } = plugin.actions;
  const actionCounts = operations
    ? { read: 0, write: 0, always: 0 }
    : { read: read.length, write: write.length, always: always.length };
  if (operations) for (const { level } of operations) actionCounts[level]++;
  return {
    ...plugin,
    actionCounts,
    actions: plugin.id === detailId ? plugin.actions : { read: [], write: [], always: [] },
  };
}

export const makeServicePlugins = Effect.fn("ServicePlugins.make")(function* <R>(store: {
  refresh: () => Effect.Effect<Catalog, PluginError, R>;
  notify: Effect.Effect<void>;
  managed: () => Effect.Effect<void, PluginError>;
  nonce: Effect.Effect<string>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const policy = yield* Policy.Runtime;
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(Settings.ServerSettingsService),
  );
  const gateway = Option.getOrUndefined(yield* Effect.serviceOption(McpGateway.McpGateway));
  const available =
    !!settings && !!gateway && !managedCapabilityDenial(settings.managedPolicy, "mcpGateway");
  const lock = Semaphore.makeUnsafe(1).withPermits(1);
  const items = new Map<string, Installation>();
  const consents = new Map<string, { id: string; from: string; to: string; ref: string }>();
  const keys = yield* makeKeys;
  const github = yield* makeGitHub;
  const route = (item: Installation) => {
    gateway?.servicePlugins.update(
      item.serverName,
      available && item.enabled && !item.blockedReason ? item.plugin : undefined,
      item.credentialVersion,
      login.route(item),
      // An app logout must not silently switch to a previously saved personal token.
      item.plugin.auth.type === "github" && github.enabled()
        ? undefined
        : keys.route(item, (line) => {
            if (items.get(item.plugin.id) === item)
              gateway?.servicePlugins.approvals.observe(item.serverName, line);
          }),
      item.plugin.auth.type === "github" ? github.route(syncGitHub.pipe(Effect.ignore)) : undefined,
      item.plugin.auth.type === "oauth" || (item.plugin.auth.type === "github" && github.enabled())
        ? (threadId) => login.pause(item.plugin.id, threadId)
        : undefined,
    );
  };
  const save = Effect.fn("ServicePlugins.save")(function* (
    item: Installation,
    remove = false,
  ): Effect.fn.Return<void, PluginError> {
    const id = item.plugin.id;
    const previous = items.get(id);
    if (
      previous &&
      (remove ||
        previous.plugin.digest !== item.plugin.digest ||
        (previous.enabled && !item.enabled))
    ) {
      if (previous.hasKey && (remove || previous.plugin.digest !== item.plugin.digest))
        yield* keys.remove(previous).pipe(Effect.mapError(failed));
      yield* login
        .cancel(previous, remove || previous.plugin.digest !== item.plugin.digest)
        .pipe(Effect.mapError(failed));
    }
    if (remove) {
      yield* sql`DELETE FROM vibeboss_service_plugins WHERE id=${id}`.pipe(Effect.mapError(failed));
      items.delete(id);
    } else {
      yield* sql`INSERT OR REPLACE INTO vibeboss_service_plugins(id,metadata) VALUES(${id},${encode(item)})`.pipe(
        Effect.mapError(failed),
      );
      items.set(id, item);
    }
    route(remove ? { ...item, enabled: false } : item);
    if (gateway) yield* gateway.serverChanged(routeKey(item.serverName));
    yield* store.notify;
  }, Effect.uninterruptible);

  const login = yield* makeLogin({
    available,
    notify: store.notify,
    nonce: store.nonce,
    get: (id) => items.get(id),
    change: (item, state) =>
      lock(
        Effect.gen(function* () {
          if (items.get(item.plugin.id) !== item)
            return yield* new ServicePluginError({ reason: "expired" });
          const updated = { ...item, credentialVersion: yield* store.nonce, login: state };
          yield* save(updated).pipe(Effect.mapError(authFailure));
          return updated;
        }),
      ),
    installed: Effect.fn("ServicePlugins.installed")(function* (
      id: string,
    ): Effect.fn.Return<ServiceInstalled, ServicePluginError> {
      const list = yield* snapshot().pipe(Effect.mapError(authFailure));
      const entry = list.find((x) => x.plugin.id === id);
      if (!entry) return yield* new ServicePluginError({ reason: "unavailable" });
      return entry;
    }),
  });
  const applyPolicy = Effect.fn("ServicePlugins.applyPolicy")(function* (
    rules: CommunityPolicySnapshot,
  ) {
    for (const item of items.values()) {
      const rule = Policy.restriction(rules, target(item.plugin));
      const blockedReason = rule?.action === "disable" ? rule.reason || "disabled" : undefined;
      if (item.blockedReason === blockedReason) continue;
      const { blockedReason: _, ...rest } = item;
      yield* save({ ...rest, enabled: false, ...(blockedReason ? { blockedReason } : {}) });
    }
  }, lock);
  const syncGitHub = Effect.gen(function* () {
    const installed = Array.from(items.values()).filter(
      (item) => item.plugin.auth.type === "github",
    );
    if (installed.length && (yield* github.sync)) {
      for (const item of installed) {
        const updated = { ...item, credentialVersion: yield* store.nonce };
        yield* save(updated);
        if (github.signedIn()) yield* login.githubSignedIn(updated);
      }
    }
  }).pipe(lock);
  const changes = settings && gateway ? yield* settings.subscribeChanges : undefined;
  const restore = Effect.gen(function* () {
    const rows = yield* sql<{
      metadata: string;
    }>`SELECT metadata FROM vibeboss_service_plugins ORDER BY id`;
    for (const row of rows) {
      const item = Option.getOrUndefined(decode(row.metadata));
      if (item) items.set(item.plugin.id, item);
    }
    if (policy) yield* applyPolicy(yield* policy.snapshot());
    for (const item of items.values()) {
      if (item.plugin.auth.type === "github") yield* github.sync;
      route(item);
    }
  });
  // Some isolated clients do not open a plugin database until their first query.
  const load = yield* Effect.cached(restore.pipe(Effect.mapError(failed)));
  if (gateway || policy) yield* load.pipe(Effect.orDie);
  if (changes)
    yield* changes.pipe(
      Stream.runForEach(() => syncGitHub.pipe(Effect.ignore)),
      Effect.forkScoped,
    );

  const snapshot = Effect.fn("ServicePlugins.snapshot")(function* (
    listed?: ReadonlySet<string>,
    detailId?: string,
  ): Effect.fn.Return<ServiceInstalled[], PluginError> {
    yield* load;
    const rules = policy && items.size ? yield* policy.snapshot() : undefined;
    return yield* Effect.forEach(
      items.values(),
      Effect.fnUntraced(function* ({
        plugin,
        enabled,
        serverName,
        blockedReason,
        login: loginState,
        hasKey,
      }: Installation): Effect.fn.Return<ServiceInstalled> {
        const missingProgram = yield* keys.missing(plugin);
        const status =
          !available || blockedReason
            ? "unavailable"
            : missingProgram
              ? "missing-program"
              : plugin.auth.type === "none"
                ? "no-login"
                : plugin.auth.type === "oauth"
                  ? login.connecting(plugin.id)
                    ? "signing-in"
                    : (loginState ?? "login-required")
                  : plugin.auth.type === "github"
                    ? github.signedIn()
                      ? "signed-in"
                      : "login-required"
                    : hasKey
                      ? "key-saved"
                      : "key-required";
        const delisted =
          (listed && !listed.has(plugin.id)) ||
          (rules && Policy.restriction(rules, target(plugin))?.action === "delist");
        const full = plugin.id === detailId;
        const approvals = gateway?.servicePlugins.approvals;
        const operations =
          full || approvals?.details.has(serverName)
            ? (approvals?.operations(plugin, serverName) ??
              (["always", "write", "read"] as const).flatMap((level) =>
                plugin.actions[level].map((name) => ({ name, level })),
              ))
            : undefined;
        return {
          plugin: forClient(plugin, detailId, operations),
          enabled,
          serverName,
          status,
          hasKey: hasKey ?? false,
          ...(missingProgram ? { missingProgram } : {}),
          ...(blockedReason ? { blockedReason } : {}),
          ...(delisted ? { delisted: true } : {}),
          operations: full ? (operations ?? []) : [],
        };
      }),
    );
  });
  const list = Effect.fn("ServicePlugins.list")(function* (
    catalog: Catalog | undefined,
    detailId?: string,
  ) {
    const rules = policy ? yield* policy.snapshot() : undefined;
    return (catalog?.services ?? [])
      .filter((entry) => !rules || !Policy.restriction(rules, target(entry)))
      .map((plugin) => forClient(plugin, detailId));
  });
  const check = Effect.fn("ServicePlugins.check")(function* (
    plugin: ServiceListing,
    client: Client,
    installing: boolean,
  ) {
    if (plugin.connection.type === "stdio" && !client.native)
      return yield* new PluginError({ reason: "denied" });
    if (!policy) return;
    const { entry, online } = yield* policy.lookup(target(plugin), true);
    if (!online) return yield* new PluginError({ reason: "offline" });
    if (entry && (installing || entry.action === "disable"))
      return yield* new PluginError(Policy.installFailure(entry));
  });
  const lookup = Effect.fn("ServicePlugins.lookup")(function* (client: Client, input: Selection) {
    yield* load;
    const plugin = (yield* store.refresh()).services?.find(
      (candidate) => candidate.id === input.id,
    );
    if (!plugin) return yield* new PluginError({ reason: "not_found" });
    if (plugin.digest !== input.digest) return yield* changed();
    yield* check(plugin, client, true);
    return plugin;
  });
  const prepare = Effect.fn("ServicePlugins.prepare")(function* (client: Client, input: Selection) {
    const plugin = yield* lookup(client, input);
    const current = items.get(input.id);
    if (!current) return yield* new PluginError({ reason: "not_found" });
    const consentRef = yield* store.nonce;
    consents.set(client.key, {
      id: input.id,
      from: current.plugin.digest,
      to: input.digest,
      ref: consentRef,
    });
    return { current: current.plugin, target: plugin, consentRef };
  });
  const install = Effect.fn("ServicePlugins.install")(function* (
    client: Client,
    input: Selection & { consentRef?: string },
  ) {
    const plugin = yield* lookup(client, input);
    if (!settings) return yield* new PluginError({ reason: "denied" });
    const config = yield* settings.getSettings.pipe(Effect.mapError(failed));
    const previous = items.get(plugin.id);
    if (previous?.plugin.digest === plugin.digest) return;
    if (previous) {
      const consent = consents.get(client.key);
      if (
        !consent ||
        consent.id !== plugin.id ||
        consent.from !== previous.plugin.digest ||
        consent.to !== plugin.digest ||
        consent.ref !== input.consentRef
      )
        return yield* changed();
      consents.delete(client.key);
    } else if (input.consentRef) return yield* changed();
    const names = new Set([
      ...Object.keys(config.mcpServers),
      ...Object.values(config.projectSettingsOverrides).flatMap((project) =>
        Object.keys(project.mcpServers ?? {}),
      ),
      ...Array.from(items.values(), (item) => item.serverName),
    ]);
    const serverName = previous?.serverName ?? suggestMcpServerName(plugin.id, names);
    if (plugin.auth.type === "github") yield* github.sync;
    yield* save({
      plugin,
      serverName,
      enabled: previous?.enabled ?? true,
      credentialVersion: yield* store.nonce,
    });
    yield* store.managed();
    if (!previous && policy) yield* policy.recordDownload("plugin:" + plugin.id);
  }, lock);
  const setEnabled = Effect.fn("ServicePlugins.setEnabled")(function* (
    client: Client,
    input: Selection & { enabled: boolean },
  ) {
    yield* load;
    const item = items.get(input.id);
    if (!item || item.plugin.digest !== input.digest) return yield* changed();
    if (input.enabled) yield* check(item.plugin, client, false);
    if (input.enabled && item.blockedReason) return yield* new PluginError({ reason: "blocked" });
    if (item.enabled !== input.enabled) yield* save({ ...item, enabled: input.enabled });
  }, lock);
  const remove = Effect.fn("ServicePlugins.remove")(function* (input: Selection) {
    yield* load;
    const item = items.get(input.id);
    if (!item || item.plugin.digest !== input.digest) return yield* changed();
    yield* save(item, true);
    yield* store.managed();
  }, lock);
  const updateKey = Effect.fn("ServicePlugins.updateKey")(function* (
    client: Client,
    input: Selection,
    values?: Readonly<Record<string, string>>,
  ) {
    yield* load.pipe(Effect.mapError(authFailure));
    const item = items.get(input.id);
    if (
      !item ||
      item.plugin.digest !== input.digest ||
      !["key", "github"].includes(item.plugin.auth.type)
    )
      return yield* new ServicePluginError({ reason: "invalid_input" });
    if (item.plugin.connection.type === "stdio" && !client.native)
      return yield* new ServicePluginError({ reason: "denied" });
    if (values) {
      if (!available || item.blockedReason || !item.enabled)
        return yield* new ServicePluginError({ reason: "unavailable" });
      if (!(yield* keys.missing(item.plugin))) {
        yield* keys.save(item, values);
        yield* save({ ...item, credentialVersion: yield* store.nonce, hasKey: true }).pipe(
          Effect.mapError(authFailure),
        );
      }
    } else {
      yield* keys.remove(item);
      yield* save({ ...item, credentialVersion: yield* store.nonce, hasKey: false }).pipe(
        Effect.mapError(authFailure),
      );
    }
    const result = (yield* snapshot().pipe(Effect.mapError(authFailure))).find(
      (x) => x.plugin.id === input.id,
    );
    if (!result) return yield* authFailure();
    return result;
  }, lock);
  return {
    list,
    saveKey: (client: Client, input: Selection & { values: Readonly<Record<string, string>> }) =>
      updateKey(client, input, input.values),
    removeKey: (client: Client, input: Selection) => updateKey(client, input),
    signInStart: (input: Parameters<typeof login.signInStart>[0]) => lock(login.signInStart(input)),
    signInStatus: login.signInStatus,
    signInComplete: login.signInComplete,
    signInCancel: login.signInCancel,
    signOut: Effect.fn("ServicePlugins.signOut")(function* (input: Selection) {
      const item = items.get(input.id);
      if (item?.plugin.auth.type !== "github") return yield* login.signOut(input);
      if (item.plugin.digest !== input.digest)
        return yield* new ServicePluginError({ reason: "invalid_input" });
      yield* github.signOut;
      yield* syncGitHub.pipe(Effect.mapError(authFailure));
      const updated = (yield* snapshot().pipe(Effect.mapError(authFailure))).find(
        (entry) => entry.plugin.id === input.id,
      );
      if (!updated) return yield* authFailure();
      return updated;
    }),
    tools: available ? gateway.servicePlugins : undefined,
    snapshot,
    install,
    prepare,
    setEnabled,
    remove,
    applyPolicy,
    release: (key: string) => consents.delete(key),
  };
});
