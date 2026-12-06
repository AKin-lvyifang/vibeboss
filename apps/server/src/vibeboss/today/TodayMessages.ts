// @effect-diagnostics globalDate:off globalDateInEffect:off - retention and Lark's local minute precision follow the host clock.
import { VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Doubao from "./TodayDoubao.ts";
import { LARK_FETCH_SCRIPT } from "./LarkFetchScript.ts";
import { Facts } from "./TodayLogic.ts";

const Cache = Schema.Struct({
  version: Schema.Literal(1),
  owner: Schema.NullOr(Schema.String),
  chats: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, mode: Schema.String }),
  ),
  messages: Facts.fields.messages,
  sources: Schema.Record(
    Schema.String,
    Schema.Struct({
      covered: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int])),
      gaps: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int, Schema.String])),
      ids: Schema.Array(Schema.String),
    }),
  ),
});
const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(Cache));
const Output = Schema.Struct({
  ...Facts.fields,
  issues: Schema.optional(
    Schema.Array(
      Schema.Tuple([Schema.String, Schema.Int, Schema.Int, Schema.NullOr(Schema.String)]),
    ),
  ),
});
const decodeFacts = Schema.decodeUnknownOption(Schema.fromJsonString(Output));
const encodeRequest = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const minute = (at: string) => Math.floor(Date.parse(at) / 60_000);

function usableCache(raw: string) {
  const decoded = decodeCache(raw);
  if (decoded._tag === "None") return false;
  const ids = new Set(decoded.value.messages.map((m) => m.id));
  return (
    decoded.value.messages.every((m) => Number.isFinite(Date.parse(m.at))) &&
    Object.values(decoded.value.sources).every(
      (s) =>
        s.ids.every((id) => ids.has(id)) &&
        s.covered.every(([a, b], i) => a < b && (!i || s.covered[i - 1]![1] < a)) &&
        s.gaps.every(([a, b]) => a < b),
    )
  );
}

const readOptional = Effect.fn("TodayMessages.readOptional")(function* (file: string) {
  return yield* (yield* FileSystem.FileSystem)
    .readFileString(file)
    .pipe(Effect.orElseSucceed(() => ""));
});

interface Request {
  start: string;
  end: string;
  skip: readonly string[];
  key: string;
  sealed: boolean;
}

const cutoffSeconds = () => Math.floor(Date.now() / 60_000) * 60 - 7 * 86400;

const isRecent = (start: string, cutoff: number) => minute(start) * 60 >= cutoff;

const fetch = Effect.fn("TodayMessages.fetch")(function* (
  root: string,
  request: Request,
  model?: Doubao.RunModel,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fail = (cause: unknown) => new VibeBossError({ detail: "无法保存本轮飞书消息", cause });
  yield* fs.makeDirectory(root, { recursive: true }).pipe(Effect.mapError(fail));
  const dir = yield* fs
    .makeTempDirectoryScoped({ directory: root, prefix: "sync-" })
    .pipe(Effect.mapError(fail));
  const file = (name: string) => path.join(dir, name);
  const cacheFile = path.join(root, "messages.json");
  request.sealed = true;
  const { start, end, skip } = request;
  const cutoff = cutoffSeconds();
  const recent = isRecent(start, cutoff);
  const raw = recent ? yield* readOptional(cacheFile) : "";
  const cache = !!raw && usableCache(raw);
  if (cache) yield* fs.writeFileString(file("cache.json"), raw).pipe(Effect.mapError(fail));
  yield* fs
    .writeFileString(
      file("request.json"),
      encodeRequest({ cache, skip, retainFrom: recent ? cutoff : null }),
    )
    .pipe(Effect.mapError(fail));
  yield* fs.writeFileString(file("fetch.py"), LARK_FETCH_SCRIPT).pipe(Effect.mapError(fail));
  const result = yield* Doubao.ask(
    dir,
    "fetch",
    `在当前目录运行这条命令，不要做任何别的事，运行完只回复它输出的最后一行：python3 fetch.py '${start}' '${end}'`,
    undefined,
    model,
  );
  const facts = decodeFacts(yield* readOptional(file("facts.json")));
  if (facts._tag === "None" || facts.value.start !== start || facts.value.end !== end)
    return yield* new VibeBossError({
      detail: result.error ?? (result.text.slice(0, 200) || "取到的飞书消息格式或时间范围不对"),
    });
  if (recent && (yield* fs.exists(file("updated.json")).pipe(Effect.mapError(fail))))
    yield* fs.rename(file("updated.json"), cacheFile).pipe(Effect.mapError(fail));
  return facts.value;
}, Effect.scoped);

interface Sync {
  lock: Semaphore.Semaphore;
  users: number;
  request: Request;
  last?: { key: string; output: typeof Output.Type };
}

function snapshot(output: typeof Output.Type, start: string, end: string): Facts | undefined {
  const { issues, ...facts } = output;
  const left = minute(start),
    right = minute(end);
  if (!facts.start || !facts.end || minute(facts.start) > left || minute(facts.end) < right)
    return undefined;
  if (minute(facts.start) === left && minute(facts.end) === right) return { ...facts, start, end };
  if (!issues && (facts.gaps.length || facts.skippedChatIds?.length)) return undefined;
  const intersects = (issues ?? []).filter(([, a, b]) => a < right * 60 && b > left * 60);
  return {
    ...facts,
    start,
    end,
    messages: facts.messages.filter((m) => left <= minute(m.at) && minute(m.at) < right),
    gaps: facts.gaps.filter((g) =>
      intersects.some(([key, , , err]) => key === (g.chatId ?? g.scope) && err === g.error),
    ),
    skippedChatIds: facts.skippedChatIds?.filter((id) =>
      intersects.some(([key, , , err]) => key === id && err === null),
    ),
  };
}

// Concurrent consumers announce their windows before the script starts. Later arrivals reuse the
// finished range under the lock; a still-missing range goes through the per-source coverage check.
const active = new Map<string, Sync>();
export const sync = Effect.fn("TodayMessages.sync")(function* (
  root: string,
  start: string,
  end: string,
  skip: readonly string[],
  model?: Doubao.RunModel,
) {
  const key = encodeRequest(skip);
  const own = { start, end, skip, key, sealed: false };
  const run: Sync = active.get(root) ?? { lock: Semaphore.makeUnsafe(1), users: 0, request: own };
  active.set(root, run);
  run.users++;
  const job = run.request;
  const cutoff = cutoffSeconds();
  if (
    !job.sealed &&
    job.key === key &&
    isRecent(job.start, cutoff) === isRecent(start, cutoff) &&
    minute(start) <= minute(job.end) &&
    minute(end) >= minute(job.start)
  ) {
    if (Date.parse(start) < Date.parse(job.start)) job.start = start;
    if (Date.parse(end) > Date.parse(job.end)) job.end = end;
  }
  return yield* Effect.gen(function* () {
    const shared = run.last?.key === key && snapshot(run.last.output, start, end);
    if (shared) return shared;
    const request =
      !job.sealed &&
      job.key === key &&
      minute(job.start) <= minute(start) &&
      minute(job.end) >= minute(end)
        ? job
        : own;
    run.request = request;
    const output = yield* fetch(root, request, model);
    run.last = { key, output };
    return snapshot(output, start, end)!;
  }).pipe(
    run.lock.withPermits(1),
    Effect.ensuring(
      Effect.sync(() => {
        if (--run.users === 0) active.delete(root);
      }),
    ),
  );
});
