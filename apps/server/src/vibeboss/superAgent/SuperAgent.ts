import { TaskCardSize } from "@t3tools/contracts/vibebossTaskCards";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { SuperAgentDriver, SuperAgentHost } from "@t3tools/contracts/vibebossSuperAgent";
import * as DateTime from "effect/DateTime";
import * as Semaphore from "effect/Semaphore";
import * as Identity from "./Identity.ts";
import { earlierThreads } from "./EarlierThreads.ts";
import type * as Profile from "./Profile.ts";
import {
  DEFAULT_SUPER_AGENT_AUTO_START,
  NEW_SUPER_AGENT_SETUP,
  SUPER_AGENT_METHODS as M,
  SuperAgentError,
  SuperAgentState,
  superAgentLevel,
  type superAgentRpcs,
} from "@t3tools/contracts/vibebossSuperAgent";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as SqlClient from "effect/sql/SqlClient";
import type { Store } from "../taskCards/TaskCardStore.ts";

const SchemaEquivalence = Schema.toEquivalence(SuperAgentState.fields.drivers);
const Stored = Schema.Struct(Struct.omit(SuperAgentState.fields, ["level", "finishedCards"]));
const decodeFinished = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(TaskCardSize)));
const decode = Schema.decodeEffect(Schema.fromJsonString(Stored));
const encode = Schema.encodeEffect(Schema.fromJsonString(Stored));
const failed = () => new SuperAgentError({ code: "failed", detail: "Super Agent 状态读写失败。" });
const unavailable = () =>
  Effect.fail(new SuperAgentError({ code: "unavailable", detail: "此操作尚未接入。" }));
const initial: typeof Stored.Type = {
  revision: 0,
  host: null,
  threadId: null,
  projectId: null,
  drivers: [],
  modelSelection: null,
  robot: "crown",
  robotChosen: false,
  autoStart: DEFAULT_SUPER_AGENT_AUTO_START,
};

export function driver(
  providerInstanceId: ProviderInstanceId,
  kind: string,
  label: string,
  ready: boolean,
  config: unknown,
): SuperAgentDriver {
  const external =
    kind === "opencode" &&
    config !== null &&
    typeof config === "object" &&
    "serverUrl" in config &&
    typeof config.serverUrl === "string" &&
    config.serverUrl.trim();
  const note = external
    ? "使用外部服务器时无法接入任务卡工具。"
    : kind === "grok"
      ? "Grok Build 暂不支持审批回调。"
      : !ready
        ? "智能体尚未安装或启用。"
        : undefined;
  return { providerInstanceId, driver: kind, label, available: !note, ...(note ? { note } : {}) };
}
export type Host = {
  environmentId: EnvironmentId;
  label: Effect.Effect<string>;
  choices: Effect.Effect<
    { drivers: readonly SuperAgentDriver[]; modelSelection: ModelSelection | null },
    SuperAgentError
  >;
  ensure: (selection: ModelSelection) => Effect.Effect<void, SuperAgentError>;
  /** Gives the conversation this model, unless a newer choice comes first. */
  follow: (selection: ModelSelection) => Effect.Effect<void, SuperAgentError>;
};
const notHost = () => new SuperAgentError({ code: "not_host", detail: "主电脑不在线。" });
export const make = Effect.fn("SuperAgent.make")(function* (store: Store) {
  const sql = yield* SqlClient.SqlClient;
  const read = Effect.gen(function* () {
    const [row] = yield* sql<{ body: string }>`SELECT body FROM vibeboss_super_agent WHERE id=1`;
    return row ? yield* decode(row.body) : initial;
  });
  const state = sql
    .withTransaction(
      Effect.gen(function* () {
        const config = yield* read;
        const groups = [{ peer: service?.host.environmentId ?? "", sizes: yield* store.finished }];
        const peers = yield* sql<{
          peer: string;
          sizes: string;
        }>`SELECT peer,json_extract(replica,'$.finished') AS sizes FROM vibeboss_super_agent_peer WHERE linked_at IS NOT NULL AND json_extract(replica,'$.finished') IS NOT NULL`;
        for (const row of peers)
          groups.push({
            peer: row.peer,
            sizes: [...(yield* decodeFinished(row.sizes))],
          });
        const finished = groups
          .sort((a, b) => a.peer.localeCompare(b.peer))
          .flatMap((g) => g.sizes);
        return {
          ...config,
          setup: config.setup ?? NEW_SUPER_AGENT_SETUP,
          revision: config.revision + finished.length,
          finishedCards: finished.length,
          level: superAgentLevel(finished),
        };
      }),
    )
    .pipe(Effect.mapError(failed));
  const update = (edit: (current: typeof Stored.Type) => typeof Stored.Type) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const previous = yield* read;
          const body = yield* encode({ ...edit(previous), revision: previous.revision + 1 });
          yield* sql`INSERT INTO vibeboss_super_agent(id,body) VALUES(1,${body}) ON CONFLICT(id) DO UPDATE SET body=excluded.body`;
        }),
      )
      .pipe(
        Effect.mapError(failed),
        Effect.tap(() => store.notify({ agent: true })),
        Effect.andThen(state),
      );
  const serial = (yield* Semaphore.make(1)).withPermits(1);
  type Service = {
    host: Host;
    profile: Effect.Success<ReturnType<typeof Profile.make>>;
    setup: (action: "start" | "enter") => Effect.Effect<SuperAgentState, SuperAgentError>;
  };
  let service: Service | undefined;
  type Remote = {
    tasks?: import("./PeerCards.ts").Bridge;
    notifyLinked?: Effect.Effect<boolean>;
    names?: Effect.Effect<readonly { environmentId: EnvironmentId; label: string }[]>;
    claim: (request: {
      expectedEpoch: number;
      takeover: boolean;
    }) => Effect.Effect<SuperAgentState, SuperAgentError>;
    refresh: Effect.Effect<void>;
    elect: (candidate: SuperAgentHost) => Effect.Effect<SuperAgentHost, SuperAgentError>;
    cards: Effect.Effect<
      readonly {
        environmentId?: string;
        label: string;
        cards: readonly import("./Replica.ts").Card[];
      }[]
    >;
  };
  let remote: Remote | undefined;
  const open = (host: Host) =>
    serial(
      Effect.gen(function* () {
        if (remote && !(yield* state).host) yield* remote.refresh;
        const config = yield* state;
        if (config.host && config.host.environmentId !== host.environmentId)
          return yield* notHost();
        const { drivers, modelSelection: preferred } = yield* host.choices;
        const selection =
          config.modelSelection &&
          drivers.some(
            (d) => d.available && d.providerInstanceId === config.modelSelection?.instanceId,
          )
            ? config.modelSelection
            : preferred;
        if (!selection)
          return yield* new SuperAgentError({
            code: "unavailable",
            detail: "请先添加可用的智能体。",
          });
        const created = Identity.isSuperAgent(config);
        if (!created) yield* host.ensure(selection);
        if (created && SchemaEquivalence(config.drivers, drivers) && config.modelSelection !== null)
          return config;
        const claimedAt = DateTime.formatIso(yield* DateTime.now);
        const label = config.host?.label ?? (yield* host.label);
        const candidate = { environmentId: host.environmentId, label, claimedAt, epoch: 1 };
        const elected = config.host ?? (remote ? yield* remote.elect(candidate) : candidate);
        if (elected.environmentId !== host.environmentId) {
          yield* update((current) => ({
            ...current,
            host: current.host ?? elected,
            firstOpenedAt: current.firstOpenedAt ?? elected.claimedAt,
          }));
          return yield* notHost();
        }
        const result = yield* update((current) =>
          current.host && current.host.environmentId !== host.environmentId
            ? current
            : {
                ...current,
                firstOpenedAt: current.firstOpenedAt ?? elected.claimedAt,
                host: current.host ?? elected,
                projectId: Identity.projectId,
                threadId: Identity.threadId,
                drivers,
                modelSelection: current.modelSelection ?? selection,
              },
        );
        if (result.host?.environmentId !== host.environmentId) return yield* notHost();
        return result;
      }),
    );
  const handlers = {
    [M.vibebossSuperAgentSubscribe]: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const changes = yield* PubSub.subscribe(store.changes);
          if (remote) yield* remote.refresh.pipe(Effect.forkScoped);
          return Stream.concat(
            Stream.fromEffect(state),
            Stream.fromSubscription(changes).pipe(
              Stream.filter((e) => !!(e.agent || e.level)),
              Stream.mapEffect(() => state),
            ),
          ).pipe(Stream.changesWith((a, b) => a.revision === b.revision));
        }),
      ),
    [M.vibebossSuperAgentSetup]: ({ action }) => service?.setup(action) ?? unavailable(),
    [M.vibebossSuperAgentConfigure]: Effect.fn("SuperAgent.configure")(function* (input) {
      if (service) {
        const config = yield* state;
        if (config.host && config.host.environmentId !== service.host.environmentId)
          return yield* notHost();
        if (
          input.modelSelection &&
          !(yield* service.host.choices).drivers.some(
            (d) => d.available && d.providerInstanceId === input.modelSelection?.instanceId,
          )
        )
          return yield* unavailable();
      }
      const next = yield* update((current) => ({
        ...current,
        ...input,
        robotChosen: current.robotChosen || input.robot !== undefined,
      }));
      if (input.modelSelection) yield* service?.host.follow(input.modelSelection) ?? Effect.void;
      return next;
    }),
    [M.vibebossSuperAgentOpen]: () => (service ? open(service.host) : unavailable()),
    [M.vibebossSuperAgentClaimHost]: (input) => remote?.claim(input) ?? unavailable(),
    [M.vibebossSuperAgentReleaseHost]: unavailable,
    [M.vibebossSuperAgentEarlierThreads]: (input) =>
      earlierThreads(sql, input).pipe(Effect.mapError(failed)),
    [M.vibebossSuperAgentProfile]: () => service?.profile.get ?? unavailable(),
    [M.vibebossSuperAgentSavePassage]: (input) => service?.profile.save(input) ?? unavailable(),
    [M.vibebossSuperAgentProfileHistory]: () => service?.profile.history ?? unavailable(),
    [M.vibebossSuperAgentUndoPassage]: (input) => service?.profile.undo(input) ?? unavailable(),
    [M.vibebossSuperAgentCitation]: ({ id }) => service?.profile.citation(id) ?? unavailable(),
  } satisfies RpcGroup.HandlersFrom<(typeof superAgentRpcs)[number]>;
  return {
    state,
    update,
    handlers,
    open,
    // A competing local open and an incoming first claim use the same lock.
    reserve: (candidate: SuperAgentHost) =>
      serial(
        Effect.gen(function* () {
          const current = yield* state;
          if (current.host) return current.host;
          const next = yield* update((s) => ({
            ...s,
            host: s.host ?? candidate,
            firstOpenedAt: s.firstOpenedAt ?? candidate.claimedAt,
          }));
          return next.host!;
        }),
      ),
    attach: (r: Remote) => {
      remote = r;
    },
    peerTasks: () => remote?.tasks,
    /** Agents read computers by name and sometimes pass that name where the ID belongs. */
    environmentNamed: Effect.fn("SuperAgent.environmentNamed")(function* (value: EnvironmentId) {
      const linked = yield* remote?.names ?? Effect.succeed([]);
      const own = service
        ? [{ environmentId: service.host.environmentId, label: yield* service.host.label }]
        : [];
      const called = [...own, ...linked].filter((e) => e.label === value);
      return called.length === 1 ? called[0]!.environmentId : value;
    }),
    notifyLinked: () => remote?.notifyLinked ?? Effect.succeed(false),
    remoteCards: Effect.suspend(() => remote?.cards ?? Effect.succeed([])),
    connect: (services: Service) => {
      service = services;
    },
  };
});
