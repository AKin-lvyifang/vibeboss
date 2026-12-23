import { beijingActivityDay, VibeBossDailyActivity } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { dailyActivityMac, dailyActivityPath } from "@t3tools/shared/VibeBossTunnelProof";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";

const receipt = Schema.Struct({
  ...VibeBossDailyActivity.fields,
  sessionTag: Schema.optionalKey(Schema.String),
});
const stored = Schema.fromJsonString(
  Schema.Struct({
    installId: Schema.String.check(Schema.isUUID(4)),
    sent: Schema.optionalKey(receipt),
  }),
);
const decode = Schema.decodeEffect(stored);
const encode = Schema.encodeEffect(stored);
const ack = HttpClientResponse.schemaBodyJson(
  Schema.Struct({ day: VibeBossDailyActivity.fields.day, authenticated: Schema.Boolean }),
);

export class DailyActivity extends Context.Service<
  DailyActivity,
  {
    readonly focus: () => void;
    readonly sessionChanged: (session: string | undefined) => void;
    readonly backendChanged: (id: string, url: URL | null, secret?: string) => void;
  }
>()("@t3tools/desktop/vibeboss/DailyActivity") {}

const disabled = DailyActivity.of({
  focus: () => {},
  sessionChanged: () => {},
  backendChanged: () => {},
});
export const layerDisabled = Layer.succeed(DailyActivity, disabled);

const make = Effect.gen(function* () {
  const env = yield* DesktopEnvironment.DesktopEnvironment;
  const vars = yield* HostProcess.Environment;
  if (
    !env.isPackaged ||
    env.isDevelopment ||
    vars.CI ||
    vars.GITHUB_ACTIONS ||
    (env.platform !== "darwin" && env.platform !== "win32")
  )
    return disabled;
  const policy = yield* DesktopManagedPolicy.DesktopManagedPolicy;
  const permitted = yield* policy.read.pipe(
    Effect.map((found) => found?.document.limits?.telemetry !== false),
    Effect.orElseSucceed(() => false),
  );
  if (!permitted) return disabled;

  const http = yield* HttpClient.HttpClient;
  const mac = yield* Mac.Mac;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(env.stateDir, "vibeboss-daily-activity.json");
  const clock = yield* Clock.Clock;
  const today = () => beijingActivityDay(clock.currentTimeMillisUnsafe());
  const changes = yield* Queue.sliding<void>(1);
  const sources = new Map<string, { origin: string; secret: string }>();
  const refresh = yield* Queue.sliding<void>(1);
  let session: string | undefined;
  let active: typeof VibeBossDailyActivity.Type | undefined;
  let state: typeof stored.Type | undefined;
  const save = Effect.fnUntraced(function* (value: typeof stored.Type) {
    yield* writeFileStringAtomically({ filePath, contents: yield* encode(value) }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  });
  const load = Effect.gen(function* () {
    if (yield* fileSystem.exists(filePath))
      return yield* decode(yield* fileSystem.readFileString(filePath));
    const initial = { installId: yield* random.uuidV4() };
    yield* save(initial);
    return initial;
  });
  const signal = (used = false, phone = false) => {
    const day = today();
    const prior = active?.day === day ? active : undefined;
    active = { day, used: used || !!prior?.used, phone: phone || !!prior?.phone };
    Queue.offerUnsafe(changes, undefined);
  };
  const readSource = Effect.fnUntraced(
    function* ([id, source]: [string, { origin: string; secret: string }]) {
      const timestamp = String(yield* Clock.currentTimeMillis);
      const signature = yield* dailyActivityMac(source.secret, timestamp).pipe(
        Effect.provideService(Mac.Mac, mac),
      );
      const response = yield* http.execute(
        HttpClientRequest.post(source.origin + dailyActivityPath).pipe(
          HttpClientRequest.setHeader("x-vibeboss-time", timestamp),
          HttpClientRequest.setHeader("x-vibeboss-local", signature),
        ),
      );
      if (response.status !== 200) return;
      const flags = yield* HttpClientResponse.schemaBodyJson(VibeBossDailyActivity)(response);
      return sources.get(id) === source ? flags : undefined;
    },
    Effect.scoped,
    Effect.timeout("3 seconds"),
    Effect.orElseSucceed(() => undefined),
  );

  const send = Effect.gen(function* () {
    const day = today();
    if (active?.day !== day) return;
    state ??= yield* load;
    const { installId } = state;
    const previous = state.sent?.day === day ? state.sent : undefined;
    const token = session;
    // Match a restored session across restarts without writing the bearer to disk.
    const sessionTag = token
      ? Base64Url.encode(
          yield* digest.digest(Digest.sha256, new TextEncoder().encode(installId + day + token)),
        )
      : undefined;
    const used = active.used || !!previous?.used;
    const phone = active.phone || !!previous?.phone;
    if (
      previous &&
      previous.used === used &&
      previous.phone === phone &&
      (!sessionTag || previous.sessionTag === sessionTag)
    )
      return;
    if (today() !== day || token !== session) return;
    const request = HttpClientRequest.post("https://vibeboss.io/api/vb/active").pipe(
      HttpClientRequest.bodyJsonUnsafe({
        installId,
        version: env.appVersion,
        platform: env.platform === "darwin" ? "mac" : "win",
        used,
        phone,
      }),
    );
    const response = yield* http.execute(
      token ? HttpClientRequest.bearerToken(request, token) : request,
    );
    if (response.status !== 200) return;
    const result = yield* ack(response);
    // A revoked token is an anonymous success. Only a new session can promote it.
    const tag = sessionTag ?? previous?.sessionTag;
    state = {
      installId,
      sent: { day: result.day, used, phone, ...(tag ? { sessionTag: tag } : {}) },
    };
    yield* save(state);
  }).pipe(Effect.scoped, Effect.timeout("10 seconds"), Effect.ignore);

  const watch = Effect.gen(function* () {
    while (true) {
      const pending = yield* Effect.forEach([...sources], readSource);
      const day = today();
      const used = pending.some((flags) => flags?.day === day && flags.used);
      const phone = pending.some((flags) => flags?.day === day && flags.phone);
      if (used || phone) signal(used, phone);
      yield* Queue.take(refresh).pipe(Effect.timeoutOption("15 seconds"));
    }
  });
  const deliver = Effect.forever(Queue.take(changes).pipe(Effect.andThen(send)));
  yield* Effect.all([watch, deliver], { concurrency: 2, discard: true }).pipe(
    Effect.withTracerEnabled(false),
    Effect.forkScoped,
  );
  return DailyActivity.of({
    focus: () => signal(),
    sessionChanged: (value) => {
      if (session === value) return;
      session = value;
      if (value && active?.day === today()) Queue.offerUnsafe(changes, undefined);
    },
    backendChanged: (id, url, secret) => {
      if (!url || !secret) sources.delete(id);
      else sources.set(id, { origin: url.origin, secret });
      Queue.offerUnsafe(refresh, undefined);
    },
  });
});
export const layer = Layer.effect(DailyActivity, make);
