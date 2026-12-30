// oxlint-disable-next-line effecttsgo/node-builtin-import -- Keep native identifiers out of file names.
import * as NodeCrypto from "node:crypto";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { RuleTarget } from "@t3tools/contracts/vibeboss";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Settings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
import type { NoteTarget } from "./ProjectMemory.ts";
import * as Targets from "./RuleTargets.ts";
import { atomic } from "./RulesVersions.ts";
import * as Rules from "./VibeBoss.ts";

const receipt = Schema.fromJsonString(
  Schema.Struct({
    nativeThreadId: Schema.NullOr(Schema.String),
    compactionId: Schema.NullOr(Schema.String),
    resetRunId: Schema.NullOr(Schema.String),
    attemptId: Schema.String,
  }),
);
const decode = Schema.decodeUnknownOption(receipt);
const encode = Schema.encodeSync(receipt);
interface Destination {
  threadId: string;
  instanceId: string;
  providerThreadId: string;
}
const fileFor = Effect.fn("RuleDelivery.file")(function* (destination: Destination) {
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const key = NodeCrypto.createHash("sha256")
    .update([destination.threadId, destination.instanceId, destination.providerThreadId].join("\0"))
    .digest("hex");
  return path.join(stateDir, "vibeboss", "rule-deliveries", key + ".json");
});

const read = Effect.fn("RuleDelivery.read")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const result = decode(yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => "")));
  return result._tag === "Some" ? result.value : undefined;
});
export const drop = Effect.fn("RuleDelivery.drop")(function* (
  destination: Destination,
  attemptIds: readonly string[],
) {
  const file = yield* fileFor(destination);
  const previous = yield* read(file);
  if (previous && attemptIds.includes(previous.attemptId))
    yield* (yield* FileSystem.FileSystem).remove(file, { force: true }).pipe(Effect.ignore);
});

export const forInstance = Effect.fn("RuleDelivery.forInstance")(
  function* (
    instanceId: string,
    providers: readonly ServerProvider[],
    settings: Settings.ServerSettingsService["Service"],
  ) {
    const current = yield* settings.getSettings;
    const target = Targets.resolve(providers, "", current).find(
      (t) => t.delivery === "firstMessage" && t.providerInstanceIds.includes(instanceId),
    );
    return target ? { providers, target } : undefined;
  },
  Effect.orElseSucceed(() => undefined),
);

export const prepare = Effect.fn("RuleDelivery.prepare")(
  function* (
    input: { providers: readonly ServerProvider[]; target: RuleTarget },
    destination: Destination,
    session: NoteTarget,
    recovered: boolean,
  ) {
    const file = yield* fileFor(destination);
    const previous = yield* read(file);
    if (
      !recovered &&
      previous &&
      (previous.nativeThreadId === null || previous.nativeThreadId === session.nativeThreadId) &&
      previous.resetRunId === session.resetRunId &&
      previous.compactionId === session.compactionId
    ) {
      if (previous.nativeThreadId === null && session.nativeThreadId !== null)
        yield* atomic(file, encode({ ...previous, nativeThreadId: session.nativeThreadId }));
      return undefined;
    }
    const config = yield* Rules.readConfig();
    const isLead = input.target.providerInstanceIds.includes(config.lead.providerInstanceId);
    const body = Rules.renderRuleBody(config, input.target.id, isLead, input.providers);
    const env = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
    >();
    return {
      note: `<global_rules>\n${body}\n</global_rules>`,
      accepted: atomic(file, encode(session)).pipe(Effect.provide(env), Effect.ignore),
      dropped: drop(destination, [session.attemptId]).pipe(Effect.provide(env)),
    };
  },
  Effect.orElseSucceed(() => undefined),
);
