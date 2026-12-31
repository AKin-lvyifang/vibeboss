import {
  DEFAULT_SUPER_AGENT_AUTO_START,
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

const Stored = Schema.Struct(Struct.omit(SuperAgentState.fields, ["level", "finishedCards"]));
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
        const finished = yield* store.finished;
        return {
          ...config,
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
  const handlers = {
    [M.vibebossSuperAgentSubscribe]: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const changes = yield* PubSub.subscribe(store.changes);
          return Stream.concat(
            Stream.fromEffect(state),
            Stream.fromSubscription(changes).pipe(
              Stream.filter((e) => !!(e.agent || e.level)),
              Stream.mapEffect(() => state),
            ),
          ).pipe(Stream.changesWith((a, b) => a.revision === b.revision));
        }),
      ),
    [M.vibebossSuperAgentConfigure]: (input) =>
      input.autoStart?.enabled
        ? unavailable()
        : update((current) => ({
            ...current,
            ...input,
            robotChosen: current.robotChosen || input.robot !== undefined,
          })),
    [M.vibebossSuperAgentOpen]: unavailable,
    [M.vibebossSuperAgentClaimHost]: unavailable,
    [M.vibebossSuperAgentReleaseHost]: unavailable,
    [M.vibebossSuperAgentProfile]: unavailable,
    [M.vibebossSuperAgentSavePassage]: unavailable,
    [M.vibebossSuperAgentProfileHistory]: unavailable,
    [M.vibebossSuperAgentUndoPassage]: unavailable,
    [M.vibebossSuperAgentCitation]: unavailable,
  } satisfies RpcGroup.HandlersFrom<(typeof superAgentRpcs)[number]>;
  return { state, update, handlers };
});
