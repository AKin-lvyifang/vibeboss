import {
  MarketTargetKind as Kind,
  type MarketDelistedSkill,
  VibeBossAgentKind,
} from "@t3tools/contracts/vibeboss";
import { marketAgentGroups } from "@t3tools/shared/VibeBossMarketTargets";
import {
  MarketBuiltinId,
  MarketError,
  type MarketAgentResult,
  type MarketInstallInput,
  type MarketInstallResult,
  type MarketInstallState,
  type MarketListInput,
  type MarketListResult,
  type MarketReadInput,
  type MarketReadResult,
  type MarketRemoveInput,
  type MarketRemoveResult,
  type MarketSkill,
  type MarketUndoRemoveInput,
  type MarketUndoRemoveResult,
} from "@t3tools/contracts/vibebossMarket";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Digest from "effect/crypto/Digest";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Policy from "./CommunityPolicy.ts";
import { json } from "./SyncStore.ts";
import * as Files from "./SkillMarketFiles.ts";
import type { Index as LarkIndex } from "./SkillMarketLark.ts";
import { readGuide } from "./SkillMarketGuides.ts";
import { now } from "./SyncStore.ts";

export class SkillMarket extends Context.Service<
  SkillMarket,
  {
    readonly delistedSkills: Effect.Effect<readonly MarketDelistedSkill[]>;
    readonly list: (input: MarketListInput) => Effect.Effect<MarketListResult, MarketError>;
    readonly read: (input: MarketReadInput) => Effect.Effect<MarketReadResult, MarketError>;
    readonly install: (
      input: MarketInstallInput,
    ) => Effect.Effect<MarketInstallResult, MarketError>;
    readonly remove: (input: MarketRemoveInput) => Effect.Effect<MarketRemoveResult, MarketError>;
    readonly undoRemove: (
      input: MarketUndoRemoveInput,
    ) => Effect.Effect<MarketUndoRemoveResult, MarketError>;
  }
>()("t3/vibeboss/SkillMarket") {}

const allowsTarget = (skill: MarketSkill, kind: Kind) =>
  !skill.agents || skill.agents.some((allowed) => allowed === kind);
const missing = new MarketError({ reason: "not_found" });
const isMarketError = Schema.is(MarketError);
const isBuiltin = Schema.is(MarketBuiltinId);
const diskError = (e: unknown) =>
  isMarketError(e) ? e : new MarketError({ reason: "write_failed" });
const makeCatalog = Effect.gen(function* () {
  const Packages = yield* Effect.promise(() => import("./SkillMarketPackages.ts"));
  const Lark = yield* Effect.promise(() => import("./SkillMarketLark.ts"));
  function members(skill: MarketSkill | undefined, lark: LarkIndex): Files.Member[] {
    if (!skill) return [];
    if (skill.via === "lark-cli") return Lark.members(skill, lark);
    return Packages.archives(skill).map((member) => ({
      folder: member.folder,
      sha256: member.package.sha256,
      ...(member.legacyVersion !== undefined ? { legacyVersion: member.legacyVersion } : {}),
    }));
  }

  return { packages: yield* Packages.make, members, Lark };
});

export const make = Effect.gen(function* () {
  const files = yield* Files.make;
  // The policy watcher needs local files at startup. The catalog starts with the first request.
  const services = yield* Effect.context<Effect.Services<typeof makeCatalog>>();
  const catalog = yield* Effect.cached(makeCatalog.pipe(Effect.provideContext(services)));
  const exclusive = (yield* Semaphore.make(1)).withPermits(1);
  const policy = yield* Policy.Runtime;
  const serviceScope = policy ? yield* Effect.scope : undefined;
  const digest = yield* Digest.Digest;
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const targetOf = Effect.fn("SkillMarket.policyTarget")(function* (skill: MarketSkill) {
    const version = skill.displayVersion ?? skill.updatedAt;
    const hash =
      skill.via === "zip"
        ? skill.package.sha256
        : yield* digest.digestHex(
            Digest.sha256,
            Buffer.from(
              json(
                skill.via === "bundle"
                  ? skill.members.map((m) => m.package.sha256)
                  : [skill.id, version, skill.members, skill.renamed],
              ),
            ),
          );
    return { item: "skill:" + skill.id, version, digest: hash };
  });
  if (policy) {
    const settings = Option.getOrUndefined(
      yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
    );
    yield* policy.changes.pipe(
      Stream.runForEach((snapshot) =>
        Effect.gen(function* () {
          const affected = yield* exclusive(files.enforce(snapshot));
          if (!affected.size || !registry) return;
          const providers = yield* registry.getProviders;
          const instances = settings ? (yield* settings.getSettings).providerInstances : {};
          const refresh = new Set(
            marketAgentGroups(providers, instances)
              .filter((group) => group.kind && affected.has(group.kind))
              .flatMap((group) => group.members.flatMap((member) => member.instanceIds)),
          );
          for (const provider of providers) {
            if (!refresh.has(provider.instanceId)) continue;
            yield* registry.refreshInstance(provider.instanceId);
            for (const { cwd } of provider.workspaceSnapshots ?? [])
              yield* registry.refreshWorkspaceSnapshot({
                cwd,
                instanceId: provider.instanceId,
                fresh: true,
              });
          }
        }).pipe(Effect.ignore),
      ),
      Effect.forkScoped,
    );
  }
  let lark: LarkIndex = null;
  const probe = catalog.pipe(
    Effect.flatMap(({ Lark }) => Lark.index),
    Effect.tap((value) =>
      Effect.sync(() => {
        lark = value;
      }),
    ),
  );
  const status = Effect.fn("SkillMarket.status")(function* (
    kind: Kind,
    id: string,
    skill: MarketSkill | undefined,
    preview?: readonly Files.Package[],
  ) {
    const targets = (yield* catalog).members(skill, lark);
    const all = skill?.via === "zip" ? targets : yield* files.originals(kind, id, targets);
    const locations = yield* Effect.forEach(all, (m) => files.locate(kind, id, m), {
      concurrency: 4,
    });
    const managed = locations.filter((loc) => loc.marker && loc.state !== "missing");
    const active = locations.filter((loc) => loc.state !== "own");
    const unknownLark = skill?.via === "lark-cli" && !lark;
    const state =
      locations.length && !active.length
        ? "own"
        : !managed.length
          ? "missing"
          : !unknownLark &&
              (active.some((loc) => loc.state !== "installed") || all.length > targets.length)
            ? "outdated"
            : "installed";
    const marker = managed[0]?.marker;
    const version = marker?.displayVersion ?? marker?.version;
    const codexPrivateOnly =
      kind === "codex" && locations.some((loc, i) => i < targets.length && loc.index === 1);
    const backupCount =
      preview && !codexPrivateOnly
        ? (yield* Effect.forEach(preview, (pkg) => files.plan(kind, id, pkg, "preview"))).reduce(
            (n, plan) => n + (plan?.saved.length ?? 0),
            0,
          )
        : null;
    return {
      kind,
      state,
      ...(codexPrivateOnly ? { codexPrivateOnly: true } : {}),
      backupCount,
      ...(policy && state === "missing" ? yield* files.notice(kind, id) : undefined),
      ...(version ? { installedVersion: version } : {}),
      ...(skill?.via !== "zip" ? { memberIds: managed.map((loc) => loc.marker!.id) } : {}),
    } satisfies MarketInstallState;
  }, Effect.mapError(diskError));
  const prepare = Effect.fn("SkillMarket.prepare")(function* (id: string) {
    const { packages, Lark } = yield* catalog;
    const { cache } = yield* packages.snapshot(false);
    const skill = cache?.index.skills.find((item) => item.id === id);
    if (!cache || !skill) return yield* missing;
    if (skill.via === "lark-cli") return { skill, files: yield* Lark.read(skill, yield* probe) };
    return yield* packages.get(cache.index, skill);
  });
  const list = Effect.fn("SkillMarket.list")(function* (
    input: MarketListInput,
  ): Effect.fn.Return<MarketListResult, MarketError> {
    if (input.refresh && policy && serviceScope)
      yield* policy.snapshot(true).pipe(Effect.forkIn(serviceScope));
    const { packages } = yield* catalog;
    const [{ cache, offline }] = yield* Effect.all(
      [packages.snapshot(input.refresh ?? false), input.refresh ? probe : Effect.void],
      { concurrency: "unbounded" },
    );
    if (!cache) return yield* new MarketError({ reason: "offline" });
    const preview = input.previewId ? yield* prepare(input.previewId) : null;
    const latest = preview ? ((yield* packages.snapshot(false, true)).cache ?? cache) : cache;
    const installs: Record<string, MarketInstallState[]> = Object.create(null);
    const kinds = input.targetVersion === 2 ? Kind.literals : VibeBossAgentKind.literals;
    yield* Effect.forEach(
      latest.index.skills,
      (skill) =>
        Effect.gen(function* () {
          installs[skill.id] = yield* Effect.forEach(
            kinds.filter((kind) => allowsTarget(skill, kind)),
            (kind) =>
              status(
                kind,
                skill.id,
                skill,
                skill.id === input.previewId ? preview?.files : undefined,
              ),
          );
        }),
      { concurrency: 6, discard: true },
    );
    return {
      index: latest.index,
      ...(input.targetVersion === 2 ? { targetVersion: 2 as const } : {}),
      checkedAt: latest.checkedAt,
      offline,
      larkCli: input.refresh || lark ? !!lark : null,
      downloads: null,
      installs,
    };
  });
  const read = Effect.fn("SkillMarket.read")(function* (input: MarketReadInput) {
    if (input.kind === "builtin") {
      const text = readGuide(input.id);
      if (!text) return yield* missing;
      return { files: ["SKILL.md"], path: "SKILL.md", text };
    }
    const { packages } = yield* catalog;
    const { cache } = yield* packages.snapshot(false);
    const skill = cache?.index.skills.find((item) => item.id === input.id);
    if (!cache || !skill || skill.via === "lark-cli") return yield* missing;
    const member = input.memberId ?? (skill.via === "bundle" ? skill.members[0].id : skill.id);
    const { files } = yield* packages.get(cache.index, skill, member);
    const contents = files[0]?.files;
    const path = input.path ?? "SKILL.md";
    const bytes = contents?.get(path);
    if (!bytes || !contents || bytes.includes(0)) return yield* missing;
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf8", { fatal: true }).decode(bytes),
      catch: () => missing,
    });
    return { files: [...contents.keys()], path, text };
  });
  const change = Effect.fn("SkillMarket.change")(function* (
    input: MarketInstallInput,
    skill: MarketSkill | undefined,
    operation: "install" | "remove" | "undo",
    at: string,
    archives: readonly Files.Package[] = [],
  ) {
    const { id } = input;
    let retired = false;
    const results = yield* Effect.forEach(input.kinds, (kind) =>
      Effect.gen(function* () {
        let changed = false,
          savedCount = 0;
        let backupPath: string | undefined;
        const result = yield* Effect.result(
          Effect.gen(function* () {
            if (operation === "install") {
              if (!skill || !allowsTarget(skill, kind)) return yield* missing;
              // Sync identifies both directories by the same skill name. Don't install a partial bundle across them.
              if (kind === "codex" && (yield* status(kind, id, skill)).codexPrivateOnly) return;
              const plans = yield* Effect.forEach(archives, (pkg) => files.plan(kind, id, pkg, at));
              for (const plan of plans) {
                if (!plan) continue;
                yield* plan.apply;
                changed = true;
                if (plan.saved.length) {
                  savedCount += plan.saved.length;
                  backupPath = plan.backupPath;
                }
              }
              if (skill.via !== "zip") {
                for (const old of yield* files.originals(kind, id, [])) {
                  if (archives.some((pkg) => pkg.folder === old.folder)) continue;
                  if (yield* files.remove(kind, id, old, at)) {
                    changed = true;
                    retired = true;
                  }
                }
              }
            } else {
              const targets = yield* files.originals(
                kind,
                id,
                (yield* catalog).members(skill, lark),
                operation === "undo" ? at : undefined,
              );
              for (const member of targets) {
                changed =
                  (yield* (operation === "undo" ? files.undo : files.remove)(
                    kind,
                    id,
                    member,
                    at,
                  )) || changed;
              }
            }
          }).pipe(Effect.mapError(diskError)),
        );
        const after = yield* Effect.result(status(kind, id, skill));
        const failure =
          result._tag === "Failure"
            ? result.failure
            : after._tag === "Failure"
              ? after.failure
              : undefined;
        return {
          ...(after._tag === "Success"
            ? after.success
            : { kind, state: "missing" as const, backupCount: null }),
          changed,
          savedCount,
          ...(failure ? { failure: failure.reason } : {}),
          ...(backupPath ? { backupPath } : {}),
        } satisfies MarketAgentResult;
      }),
    );
    return { results, retired };
  });
  const install = Effect.fn("SkillMarket.install")(function* (input: MarketInstallInput) {
    if (isBuiltin(input.id)) return yield* missing;
    const { packages } = yield* catalog;
    const localIndex = yield* packages.snapshot(false);
    const { cache, offline } = localIndex.offline ? yield* packages.snapshot(true) : localIndex;
    if (offline) return yield* new MarketError({ reason: "offline" });
    const item = cache?.index.skills.find((s) => s.id === input.id);
    if (!item || !input.kinds.some((kind) => allowsTarget(item, kind))) return yield* missing;
    const target = yield* targetOf(item);
    const initial = policy && (yield* policy.lookup(target, true)).entry;
    if (initial) return yield* new MarketError(Policy.installFailure(initial));
    if (input.kinds.length === 1 && input.kinds[0] === "codex") {
      const current = yield* status("codex", item.id, item);
      if (current.codexPrivateOnly)
        return {
          id: item.id,
          results: [{ ...current, changed: false, savedCount: 0 }],
        } satisfies MarketInstallResult;
    }
    const ready = yield* prepare(input.id);
    const selected = yield* targetOf(ready.skill);
    const prepared = ready.files.map((pkg) =>
      ready.skill.via === "zip"
        ? pkg
        : { ...pkg, displayVersion: selected.version, listingDigest: selected.digest },
    );
    return yield* exclusive(
      Effect.gen(function* () {
        if (policy) {
          const current = (yield* policy.lookup(selected)).entry;
          if (current) return yield* new MarketError(Policy.installFailure(current));
          const before = yield* Effect.forEach(Kind.literals, (kind) =>
            status(kind, input.id, ready.skill),
          );
          if (before.some((s) => s.state === "installed" || s.state === "outdated"))
            yield* policy.rememberDownload(selected.item);
        }
        const at = yield* now;
        const { results, retired } = yield* change(input, ready.skill, "install", at, prepared);
        if (policy && results.some((r) => r.changed && !r.failure && r.state === "installed")) {
          yield* policy.recordDownload(selected.item);
          yield* policy.setManaged("skill", true);
        }
        return { id: input.id, results, ...(retired ? { at } : {}) };
      }),
    );
  });
  const local = Effect.fn("SkillMarket.local")(function* (
    input: MarketRemoveInput | MarketUndoRemoveInput,
  ) {
    const { id } = input;
    if (isBuiltin(id)) return yield* missing;
    const { cache } = yield* (yield* catalog).packages.snapshot(false, true);
    const skill = cache?.index.skills.find((item) => item.id === id);
    if (policy && "at" in input) yield* policy.snapshot(true);
    const at = "at" in input ? input.at : yield* now;
    const { results } = yield* change(input, skill, "at" in input ? "undo" : "remove", at);
    if (policy && results.some((r) => r.changed)) {
      yield* policy.rememberDownload("skill:" + id);
      yield* policy.rescan;
    }
    return { id, at, results };
  }, exclusive);
  const delistedSkills = Effect.gen(function* () {
    const inventory = yield* files.inventory();
    if (!inventory.length) return [];
    const { cache } = yield* (yield* catalog).packages.snapshot(false, true);
    const listed = cache && new Set(cache.index.skills.map((skill) => skill.id));
    const rules = policy ? yield* policy.snapshot() : undefined;
    const groups = new Map<string, { id: string; kind: Kind; folders: string[] }>();
    for (const { kind, listing, folder, target } of inventory) {
      const rule = rules && Policy.restriction(rules, target);
      if (rule?.action !== "delist" && (!listed || listed.has(listing))) continue;
      const key = kind + ":" + listing;
      const group = groups.get(key) ?? { id: listing, kind, folders: [] };
      group.folders.push(folder);
      groups.set(key, group);
    }
    return [...groups.values()];
  }).pipe(Effect.orElseSucceed(() => []));
  return SkillMarket.of({ list, read, install, remove: local, undoRemove: local, delistedSkills });
});
