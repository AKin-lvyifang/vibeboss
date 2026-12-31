import { makeServicePlugins } from "./ServicePlugins.ts";
import * as Policy from "../CommunityPolicy.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  PluginError,
  type PluginInstalled,
  type PluginListing,
  type PluginSnapshot,
  type PluginOpen,
} from "@t3tools/contracts/vibebossPlugins";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ServerConfig from "../../config.ts";
import * as Clock from "effect/Clock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import type { Files, Catalog } from "./PluginPackages.ts";

const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const nonce = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4()).pipe(
  Effect.provide(SecureRandom.layerWebCrypto),
);
interface Installation extends PluginInstalled {
  previous?: PluginListing;
  removedAt?: number;
}
export interface Client {
  key: string;
  native: boolean;
  readFiles: boolean;
}
type Selection = { id: string; digest: string };
const sqlFailure = () => new PluginError({ reason: "write_failed" });
const changed = () => new PluginError({ reason: "changed" });

export const ensurePluginSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_service_plugins (id TEXT PRIMARY KEY, metadata TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_plugins (id TEXT PRIMARY KEY, metadata TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_plugin_files (id TEXT, digest TEXT, body TEXT NOT NULL, PRIMARY KEY(id,digest))`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_plugin_data (id TEXT, project_id TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY(id,project_id,key))`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_plugin_catalog (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)`;
});

const panelHash = (html: string) =>
  Effect.promise(async () =>
    Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html))).toString(
      "hex",
    ),
  );

const loadPackages = Effect.flatMap(
  Effect.promise(() => import("./PluginPackages.ts")),
  (module) => module.makePackages,
);
export const makeStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const panels = path.join(
    (yield* ServerConfig.ServerConfig).stateDir,
    "vibeboss",
    "plugins",
    "panels",
  );
  const panelPath = (plugin: PluginListing) => path.join(panels, plugin.id, plugin.digest);
  const services = yield* Effect.context<Effect.Services<typeof loadPackages>>();
  const packages = yield* Effect.cached(loadPackages.pipe(Effect.provideContext(services)));
  const runner = yield* Effect.cached(
    Effect.flatMap(
      Effect.promise(() => import("./PluginRunner.ts")),
      (module) => module.makeRunner,
    ),
  );
  const policy = yield* Policy.Runtime;
  const mounts = new Map<string, PluginOpen & { client: string; digest: string }>();
  const lock = Semaphore.makeUnsafe(1).withPermits(1);
  const serial = Semaphore.makeUnsafe(1).withPermits(1);
  const changes = yield* SubscriptionRef.make(0);
  const notify = SubscriptionRef.update(changes, (n) => n + 1);
  const running = new Map<
    string,
    PluginSnapshot["running"][number] & {
      native: boolean;
      controller: AbortController;
      mountId?: string;
    }
  >();
  const consents = new Map<string, { id: string; from: string; to: string; ref: string }>();
  const stopAll = (id?: string, mountId?: string) => {
    if (id) for (const [key, mount] of mounts) if (mount.id === id) mounts.delete(key);
    for (const job of running.values())
      if ((!id || job.id === id) && (!mountId || job.mountId === mountId)) job.controller.abort();
  };
  yield* Effect.addFinalizer(() => Effect.sync(() => stopAll()));
  const read = Effect.fn("PluginStore.read")(function* (id: string) {
    const [row] = yield* sql<{
      metadata: string;
    }>`SELECT metadata FROM vibeboss_plugins WHERE id=${id}`.pipe(Effect.mapError(sqlFailure));
    return row ? (decodeJson(row.metadata) as Installation) : undefined;
  });
  const installed = Effect.fn("PluginStore.installed")(function* (id: string, digest?: string) {
    const current = yield* read(id);
    if (!current || current.removedAt !== undefined)
      return yield* new PluginError({ reason: "not_found" });
    if (digest && current.plugin.digest !== digest) return yield* changed();
    return current;
  });
  const save = (item: Installation) =>
    sql`INSERT OR REPLACE INTO vibeboss_plugins(id,metadata) VALUES(${item.plugin.id},${encodeJson(item)})`.pipe(
      Effect.mapError(sqlFailure),
    );
  const snapshot = Effect.fn("PluginStore.snapshot")(function* (): Effect.fn.Return<
    PluginSnapshot,
    PluginError
  > {
    const rows = yield* sql<{
      metadata: string;
    }>`SELECT metadata FROM vibeboss_plugins WHERE json_extract(metadata,'$.removedAt') IS NULL ORDER BY id`.pipe(
      Effect.mapError(sqlFailure),
    );
    const items = rows.map((row) => {
      const { plugin, revision, enabled, blockedReason, rolledBackFrom, loadFailed } = decodeJson(
        row.metadata,
      ) as Installation;
      return {
        plugin,
        revision,
        enabled,
        ...(blockedReason ? { blockedReason } : {}),
        ...(loadFailed ? { loadFailed } : {}),
        ...(rolledBackFrom ? { rolledBackFrom } : {}),
      };
    });
    return {
      installed: items,
      installedServices: yield* servicePlugins.snapshot(listedIds),
      running: Array.from(running.values())
        .filter((job) => job.native)
        .map(({ id, tool, jobId, startedAt }) => ({
          id,
          tool,
          jobId,
          startedAt,
        })),
    } satisfies PluginSnapshot;
  });
  const cached = Effect.fn("PluginStore.cached")(function* () {
    const [row] = yield* sql<{
      body: string;
    }>`SELECT body FROM vibeboss_plugin_catalog WHERE id=1`.pipe(Effect.mapError(sqlFailure));
    return row
      ? yield* (yield* packages).decodeCatalog(row.body).pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
  });
  const catalogIds = (catalog: Catalog) =>
    new Set([...catalog.plugins, ...(catalog.services ?? [])].map((p) => p.id));
  let listedIds: Set<string> | undefined;
  let appliedRevision = 0;
  const localSnapshot = Effect.fn("PluginStore.localSnapshot")(function* (
    serviceId?: string,
  ): Effect.fn.Return<PluginSnapshot, PluginError> {
    const data = yield* snapshot();
    if (
      !data.installedServices?.length &&
      !data.installed.some(({ plugin }) => plugin.label !== "trial")
    )
      return data;
    const rules = policy ? yield* policy.snapshot() : undefined;
    if (!listedIds) {
      const catalog = yield* cached();
      if (catalog) listedIds = catalogIds(catalog);
    }
    return {
      ...data,
      installedServices: yield* servicePlugins.snapshot(listedIds, serviceId),
      installed: data.installed.map((entry) => {
        const { id, label } = entry.plugin;
        const delisted =
          label !== "trial" &&
          ((listedIds && !listedIds.has(id)) ||
            (rules && Policy.restriction(rules, policyTarget(entry.plugin))?.action === "delist"));
        return delisted ? { ...entry, delisted: true } : entry;
      }),
    };
  });
  const policyTarget = ({ id, version, digest }: PluginListing) => ({
    item: "plugin:" + id,
    version,
    digest,
  });
  const lookup = Effect.fn("PluginStore.lookup")(function* (plugin: PluginListing, fresh = false) {
    if (!policy || plugin.label === "trial") return null;
    const status = yield* policy.lookup(policyTarget(plugin), fresh);
    if (fresh && !status.online) return yield* new PluginError({ reason: "offline" });
    return status.entry;
  });
  const restricted = Effect.fn("PluginStore.restricted")(function* (plugin: PluginListing) {
    return (yield* lookup(plugin))?.action === "disable";
  });
  const managed = Effect.fn("PluginStore.managed")(function* () {
    if (!policy) return;
    const data = yield* snapshot();
    const hasPlugins =
      !!data.installedServices?.length || data.installed.some((i) => i.plugin.label !== "trial");
    yield* policy.setManaged("plugin", hasPlugins);
  });
  const applyPolicy = Effect.fn("PluginStore.applyPolicy")(function* () {
    if (!policy) return;
    const rules = yield* policy.snapshot();
    yield* servicePlugins.applyPolicy(rules);
    const { installed: items, installedServices } = yield* snapshot();
    let dirty =
      rules.revision !== appliedRevision && (items.length > 0 || !!installedServices?.length);
    for (const item of items) {
      if (item.plugin.label === "trial") continue;
      const rule = Policy.restriction(rules, policyTarget(item.plugin));
      const banned = rule?.action === "disable" ? rule.reason || "disabled" : undefined;
      if (banned === item.blockedReason) continue;
      const current = yield* installed(item.plugin.id);
      const { blockedReason: _, ...next } = current;
      yield* save({
        ...next,
        enabled: false,
        revision: current.revision + 1,
        ...(banned ? { blockedReason: banned } : {}),
      });
      stopAll(item.plugin.id);
      dirty = true;
    }
    appliedRevision = rules.revision;
    if (dirty) yield* notify;
  }, lock);
  const refresh = Effect.fn("PluginStore.refresh")(function* () {
    const catalog = yield* (yield* packages).catalog();
    yield* sql`INSERT OR REPLACE INTO vibeboss_plugin_catalog (id,body) VALUES(1,${encodeJson(catalog)})`.pipe(
      Effect.mapError(sqlFailure),
    );
    const previous = listedIds;
    listedIds = catalogIds(catalog);
    if (
      !previous ||
      previous.size !== listedIds.size ||
      [...listedIds].some((id) => !previous.has(id))
    )
      yield* notify;
    return catalog;
  }, serial);
  const servicePlugins = yield* makeServicePlugins({ refresh, notify, managed, nonce });
  if (policy) {
    yield* managed().pipe(Effect.ignore);
    yield* policy.changes.pipe(
      Stream.runForEach(() => applyPolicy().pipe(Effect.ignore)),
      Effect.forkScoped,
    );
  }
  const list = Effect.fn("PluginStore.list")(function* (input: {
    readonly refresh?: boolean;
    readonly serviceId?: string;
  }) {
    const last = yield* cached();
    const online =
      !last || input.refresh ? yield* refresh().pipe(Effect.orElseSucceed(() => undefined)) : last;
    const catalog = online ?? last;
    const plugins = yield* Effect.filter(catalog?.plugins ?? [], (plugin) =>
      lookup(plugin).pipe(Effect.map((rule) => rule === null)),
    );
    return {
      ...(yield* localSnapshot(input.serviceId)),
      plugins,
      services: yield* servicePlugins.list(catalog, input.serviceId),
      offline: !online,
    };
  });
  const files = Effect.fn("PluginStore.files")(function* (plugin: PluginListing) {
    const [row] = yield* sql<{
      body: string;
    }>`SELECT body FROM vibeboss_plugin_files WHERE id=${plugin.id} AND digest=${plugin.digest}`.pipe(
      Effect.mapError(sqlFailure),
    );
    if (!row) return yield* new PluginError({ reason: "load_failed" });
    return decodeJson(row.body) as Files & { panelDigest?: string };
  });
  const target = Effect.fn("PluginStore.target")(function* (
    { id, digest }: Selection,
    catalog: Catalog | undefined,
    fresh = false,
  ) {
    const plugin = catalog?.plugins.find((p) => p.id === id);
    if (!plugin || !catalog) return yield* new PluginError({ reason: "not_found" });
    const restriction = yield* lookup(plugin, fresh);
    if (restriction) return yield* new PluginError(Policy.installFailure(restriction));
    if (plugin.digest !== digest) return yield* changed();
    return plugin;
  });
  const prepare = Effect.fn("PluginStore.prepare")(function* (
    client: Client,
    selection: Selection,
  ) {
    const current = (yield* installed(selection.id)).plugin;
    const plugin = yield* target(selection, yield* refresh(), true);
    const old = yield* files(current);
    const { fileNames, retrieve } = yield* packages;
    const next = yield* retrieve(plugin);
    const panelChanged = old.panelDigest
      ? old.panelDigest !== (yield* panelHash(next["panel.html"]))
      : old["panel.html"] !== next["panel.html"];
    const consentRef = yield* nonce;
    consents.set(client.key, {
      id: selection.id,
      from: current.digest,
      to: plugin.digest,
      ref: consentRef,
    });
    return {
      current,
      target: plugin,
      changedFiles: fileNames.filter((name) =>
        name === "panel.html" ? panelChanged : old[name] !== next[name],
      ),
      consentRef,
    };
  });
  const activate = Effect.fn("PluginStore.activate")(function* (
    client: Client,
    input: Selection & { consentRef?: string },
    plugin: PluginListing,
    bundle: Files,
  ) {
    const trial = plugin.label === "trial";
    let firstInstall = false;
    if (plugin.runtime === "process" && !client.native)
      return yield* new PluginError({ reason: "denied" });
    yield* lock(
      Effect.gen(function* () {
        if (!trial) yield* target(input, yield* cached());
        const current = yield* read(input.id);
        firstInstall = !current;
        const previous = current?.removedAt === undefined ? current?.plugin : undefined;
        if (previous?.digest === input.digest && (!trial || current?.enabled)) return;
        if (previous && !trial) {
          const approval = consents.get(client.key);
          if (
            !approval ||
            approval.id !== input.id ||
            approval.ref !== input.consentRef ||
            approval.from !== previous.digest ||
            approval.to !== input.digest
          )
            return yield* changed();
          consents.delete(client.key);
        } else if (input.consentRef) return yield* changed();
        const html = bundle["panel.html"];
        let stored: Files & { panelDigest?: string } = bundle;
        if (Buffer.byteLength(html) > 256 * 1024) {
          const file = panelPath(plugin);
          const temp = file + "." + (yield* nonce);
          yield* fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.mapError(sqlFailure));
          yield* fs.writeFileString(temp, html, { flag: "wx", mode: 0o600 }).pipe(
            Effect.andThen(fs.rename(temp, file)),
            Effect.onError(() => fs.remove(temp, { force: true }).pipe(Effect.ignore)),
            Effect.mapError(sqlFailure),
          );
          stored = { ...bundle, "panel.html": "", panelDigest: yield* panelHash(html) };
        }
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT OR REPLACE INTO vibeboss_plugin_files(id,digest,body) VALUES(${input.id},${input.digest},${encodeJson(stored)})`;
              yield* sql`DELETE FROM vibeboss_plugin_files WHERE id=${input.id} AND digest NOT IN (${input.digest},${previous?.digest ?? input.digest})`;
              yield* save({
                plugin,
                revision: (current?.revision ?? 0) + 1,
                enabled: trial || (previous ? current!.enabled : true),
                ...(previous && previous.digest !== input.digest ? { previous } : {}),
              });
            }),
          )
          .pipe(Effect.mapError(sqlFailure));
        for (const old of [current?.plugin, current?.previous]) {
          if (old && old.digest !== input.digest && old.digest !== previous?.digest)
            yield* fs.remove(panelPath(old), { force: true }).pipe(Effect.ignore);
        }
        stopAll(input.id);
      }),
    );
    if (!trial && policy) {
      yield* managed();
      if (firstInstall) yield* policy.recordDownload("plugin:" + input.id);
    }
    yield* notify;
    return yield* snapshot();
  });
  const install = Effect.fn("PluginStore.install")(function* (
    client: Client,
    input: Selection & { consentRef?: string },
  ) {
    const plugin = yield* target(input, yield* refresh(), true);
    if (plugin.runtime === "process" && !client.native)
      return yield* new PluginError({ reason: "denied" });
    return yield* activate(client, input, plugin, yield* (yield* packages).retrieve(plugin));
  });
  const setEnabled = Effect.fn("PluginStore.setEnabled")(function* (
    client: Client,
    input: Selection & { enabled: boolean },
  ) {
    if (input.enabled) {
      const item = yield* installed(input.id, input.digest);
      if ((yield* lookup(item.plugin, true))?.action === "disable")
        return yield* new PluginError({ reason: "blocked" });
      if (policy && item.plugin.label !== "trial") yield* applyPolicy();
      if (item.plugin.runtime === "process" && !client.native)
        return yield* new PluginError({ reason: "denied" });
      if (!item.enabled) {
        const code = (yield* files(item.plugin))["tools.js"];
        yield* (yield* runner)(
          {
            checkOnly: true,
            runtime: item.plugin.runtime,
            code,
            tool: "",
            input: {},
            projects: [],
            storage: [],
            uses: [],
            callId: yield* nonce,
            surface: "check",
          },
          yield* Effect.abortSignal,
          ".",
        );
      }
    }
    yield* lock(
      Effect.gen(function* () {
        const current = yield* installed(input.id, input.digest);
        if (input.enabled && (current.blockedReason || (yield* restricted(current.plugin))))
          return yield* new PluginError({ reason: "blocked" });
        const { loadFailed: _, ...next } = current;
        yield* save({ ...next, enabled: input.enabled, revision: current.revision + 1 });
        if (!input.enabled) stopAll(input.id);
      }),
    );
    yield* notify;
    return yield* snapshot();
  });
  const remove = Effect.fn("PluginStore.remove")(function* (input: Selection) {
    const at = yield* Clock.currentTimeMillis;
    const current = yield* installed(input.id, input.digest);
    yield* save({ ...current, removedAt: at, revision: current.revision + 1 });
    stopAll(input.id);
    if (current.plugin.label !== "trial") yield* managed();
    yield* notify;
    return { ...(yield* snapshot()), at };
  }, lock);
  const undoRemove = Effect.fn("PluginStore.undoRemove")(function* (
    client: Client,
    input: { id: string; at: number },
  ) {
    const current = yield* read(input.id);
    if (!current || current.removedAt !== input.at) return yield* changed();
    if (yield* restricted(current.plugin)) return yield* new PluginError({ reason: "blocked" });
    if (current.plugin.runtime === "process" && !client.native)
      return yield* new PluginError({ reason: "denied" });
    const { removedAt: _, ...item } = current;
    yield* save({ ...item, revision: current.revision + 1 });
    if (item.plugin.label !== "trial") yield* managed();
    yield* notify;
    return yield* snapshot();
  }, lock);
  const rollback = Effect.fn("PluginStore.rollback")(function* (plugin: PluginListing) {
    const current = yield* installed(plugin.id, plugin.digest);
    const previous = current.previous;
    if (!previous || (yield* restricted(previous))) {
      yield* save({ ...current, enabled: false, loadFailed: true, revision: current.revision + 1 });
    } else {
      yield* save({
        plugin: previous,
        rolledBackFrom: plugin.version,
        loadFailed: true,
        enabled: current.enabled,
        revision: current.revision + 1,
      });
    }
    stopAll(plugin.id);
    yield* notify;
  }, lock);
  const readStorage = Effect.fn("PluginStore.data")(function* (
    id: string,
    projectId: string | undefined,
  ) {
    const rows = yield* sql<{
      project_id: string;
      key: string;
      value: string;
    }>`SELECT project_id,key,value FROM vibeboss_plugin_data WHERE id=${id} AND (${projectId ?? null} IS NULL OR project_id=${projectId ?? null})`.pipe(
      Effect.mapError(sqlFailure),
    );
    return rows.map((r) => ({
      projectId: r.project_id,
      key: r.key,
      value: decodeJson(r.value) as unknown,
    }));
  });
  const commit = Effect.fn("PluginStore.commit")(function* (
    item: PluginInstalled,
    writes: readonly { projectId: string; key: string; value: unknown }[],
  ) {
    const { id, digest } = item.plugin;
    const current = yield* installed(id, digest);
    if (!current.enabled || current.blockedReason || (yield* restricted(current.plugin)))
      return yield* new PluginError({ reason: "blocked" });
    if (!writes.length) return;
    if (current.revision !== item.revision) return yield* new PluginError({ reason: "conflict" });
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          for (const write of writes)
            yield* sql`INSERT OR REPLACE INTO vibeboss_plugin_data(id,project_id,key,value) VALUES(${id},${write.projectId},${write.key},${encodeJson(write.value)})`;
          yield* save({ ...current, revision: item.revision + 1 });
        }),
      )
      .pipe(Effect.mapError(sqlFailure));
    yield* notify;
  }, lock);
  return {
    list,
    servicePlugins,
    installed,
    files,
    panelPath,
    snapshot,
    refresh,
    prepare,
    install,
    tryLocal: (plugin: PluginListing, files: Files, native: boolean) =>
      activate({ key: plugin.id, native, readFiles: true }, plugin, plugin, files),
    setEnabled,
    remove,
    undoRemove,
    readStorage,
    mounts,
    restricted,
    commit,
    rollback,
    notify,
    running,
    runner,
    stopAll,
    release: (key: string) => {
      consents.delete(key);
      servicePlugins.release(key);
    },
    subscribe: SubscriptionRef.changes(changes).pipe(Stream.mapEffect(() => localSnapshot())),
  };
});
