import { IsoDateTime, NonNegativeInt, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SuperAgentAutoStart, type SuperAgentState } from "@t3tools/contracts/vibebossSuperAgent";
import { TaskCardPriority } from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Actions, Result } from "../taskCards/TaskCardActions.ts";
import * as Model from "../taskCards/TaskCardModel.ts";
import type { Local } from "./Replica.ts";

type Host = Pick<Local, "admission"> & {
  store: Pick<Local["store"], "list" | "changes" | "get">;
  agent: Pick<Local["agent"], "state">;
  local: { environmentId: EnvironmentId };
};
const Candidate = Schema.Struct({
  id: Schema.String,
  priority: TaskCardPriority,
  at: IsoDateTime,
  failedNight: Schema.optionalKey(Schema.String),
});
export const Summary = Schema.Struct({
  running: NonNegativeInt,
  pending: NonNegativeInt,
  candidates: Schema.Array(Candidate),
});
type Summary = typeof Summary.Type;
export type Owner = { summary: Summary; launch: (id: string, when: string) => Result<boolean> };
type Peers = (epoch: number) => Result<readonly Owner[]>;

export function summary(cards: readonly Model.State[]): Summary {
  let running = 0,
    pending = 0;
  const candidates: (typeof Candidate.Type)[] = [];
  for (const c of cards) {
    if (c.stage === "active") {
      if (c.meta?.automatic) running++;
      if (Model.toCard(c).status !== "running") pending++;
    }
    if (c.stage === "waiting" && c.waiting?.autoStart)
      candidates.push({
        id: c.id,
        priority: c.idea?.priority ?? "medium",
        at: c.meta?.queuedAt ?? c.updatedAt,
        ...(c.meta?.failedNight ? { failedNight: c.meta.failedNight } : {}),
      });
  }
  return { running, pending, candidates };
}

// Use the host's calendar even when the owner is in a different time zone.
export const LocalMinute = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/),
);
const localNow = DateTime.now.pipe(
  Effect.map((now) => DateTime.setZone(now, DateTime.zoneMakeLocal())),
);
const minute = localNow.pipe(Effect.map((now) => DateTime.formatIsoOffset(now).slice(0, 16)));
function slot(config: SuperAgentAutoStart, when: string) {
  const { enabled, fromHour: from, toHour: to, keepQuotaPercent } = config;
  const hour = Number(when.slice(11, 13));
  if (!enabled || !(from > to ? hour >= from || hour < to : hour >= from && hour < to)) return;
  const date = when.slice(0, 10);
  const night =
    hour < from
      ? DateTime.formatIsoDateUtc(DateTime.subtract(DateTime.makeUnsafe(date), { days: 1 }))
      : date;
  return { night, time: when.slice(11, 16), keepQuotaPercent };
}
/** Tasks of one round share a provider's answer for as long as dispatch accepts it. */
export const refreshUsageOnce = <Id extends string>(
  refresh: (id: Id) => Effect.Effect<unknown>,
) => {
  const asked = new Map<Id, number>();
  return Effect.fn("AutoStart.refreshUsage")(function* (id: Id) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const last = asked.get(id);
    if (last !== undefined && now - last <= 5 * 60_000) return;
    asked.set(id, now);
    yield* refresh(id);
  });
};
export const key = (id: string, when: string) => "auto:" + when.slice(0, 13) + ":" + id;
export const launch = Effect.fn("AutoStart.launch")(function* (
  host: Host,
  executor: Actions,
  config: SuperAgentAutoStart,
  id: string,
  when: string,
) {
  const auto = slot(config, when);
  if (!auto) return false;
  const request = key(id, when);
  const card = yield* host.store.get(id);
  // Dispatch writes its own failure on the card. Other candidates may still qualify.
  return yield* executor.dispatch(card, request, undefined, auto).pipe(
    Effect.map((c) => c.stage === "active" && !!c.meta?.automatic),
    Effect.orElseSucceed(() => false),
    Effect.uninterruptible,
  );
});
function active(state: SuperAgentState, self: EnvironmentId) {
  return (
    state.autoStart.enabled &&
    !state.hostUncertain &&
    state.handover?.phase !== "preparing" &&
    state.host?.environmentId === self
  );
}
const sameConfig = Schema.toEquivalence(SuperAgentAutoStart);
const priority = { high: 0, medium: 1, low: 2 };
export const tick = Effect.fn("AutoStart.tick")(function* (
  host: Host,
  executor: Actions,
  peers?: Peers,
) {
  const self = host.local.environmentId;
  const state = yield* host.agent.state;
  if (!state.host || !active(state, self)) return;
  const when = yield* minute;
  const current = slot(state.autoStart, when);
  if (!current) return;
  // Never hold admission while exchanging copies. Acceptance uses the same lock.
  const owners: Owner[] = peers ? [...(yield* peers(state.host.epoch))] : [];
  const valid = host.agent.state.pipe(
    Effect.map(
      (s) =>
        active(s, self) &&
        s.host?.epoch === state.host?.epoch &&
        sameConfig(s.autoStart, state.autoStart),
    ),
  );
  owners.push({
    summary: summary(yield* host.store.list(undefined)),
    launch: (id, time) =>
      host.admission(
        Effect.flatMap(valid.pipe(Effect.orElseSucceed(() => false)), (ok) =>
          ok ? launch(host, executor, state.autoStart, id, time) : Effect.succeed(false),
        ),
      ),
  });
  let slots: number = state.autoStart.maxAtOnce;
  let pending = 0;
  for (const owner of owners) {
    slots -= owner.summary.running;
    pending += owner.summary.pending;
  }
  if (slots <= 0 || pending > state.autoStart.pauseWhenWaitingForUser) return;
  const candidates = owners.flatMap((owner) =>
    owner.summary.candidates.map((c) => ({ ...c, launch: owner.launch })),
  );
  candidates.sort(
    (a, b) =>
      priority[a.priority] - priority[b.priority] ||
      a.at.localeCompare(b.at) ||
      a.id.localeCompare(b.id),
  );
  for (const task of candidates) {
    if (task.failedNight === current.night) continue;
    const time = yield* minute;
    if (time.slice(0, 13) !== when.slice(0, 13) || !(yield* valid)) return;
    if (yield* task.launch(task.id, time)) slots--;
    if (!slots) return;
  }
});

export const start = Effect.fn("AutoStart.start")(function* (
  host: Host,
  executor: Actions,
  peers?: Peers,
) {
  const changes = yield* PubSub.subscribe(host.store.changes);
  const enabled = host.agent.state.pipe(
    Effect.map((s) => active(s, host.local.environmentId)),
    Effect.orElseSucceed(() => false),
  );
  const run = tick(host, executor, peers);
  const loop = Effect.gen(function* () {
    const { minute, second, millisecond } = DateTime.toParts(yield* localNow);
    yield* Effect.sleep(3600000 - minute * 60000 - second * 1000 - millisecond);
    yield* run.pipe(Effect.catchCause(Effect.logWarning));
  }).pipe(Effect.forever);
  yield* Stream.concat(
    Stream.fromEffect(enabled),
    Stream.fromSubscription(changes).pipe(
      Stream.filter((e) => !!e.agent),
      Stream.mapEffect(() => enabled),
    ),
  ).pipe(
    Stream.changes,
    Stream.switchMap((on) => (on ? Stream.fromEffect(loop) : Stream.empty)),
    Stream.runDrain,
    Effect.forkScoped,
  );
  return run;
});
