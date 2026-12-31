// oxlint-disable-next-line effecttsgo/node-builtin-import -- Keep native identifiers out of file names.
import * as NodeCrypto from "node:crypto";
import {
  isDelegatedAppThread,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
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
import { IsSuperAgent } from "./superAgent/Identity.ts";

const receipt = Schema.fromJsonString(
  Schema.Struct({
    nativeThreadId: Schema.NullOr(Schema.String),
    compactionId: Schema.NullOr(Schema.String),
    resetRunId: Schema.NullOr(Schema.String),
    attemptId: Schema.String,
    commonHash: Schema.optional(Schema.String),
    sections: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    leadHash: Schema.optional(Schema.String),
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

type RuleThread = Pick<OrchestrationV2AppThread, "id" | "projectId" | "lineage" | "delegatedFrom">;
type InlineRules =
  | { sections: Record<string, string>; reminder: string; recent: string; steer?: boolean }
  | { providers: readonly ServerProvider[]; target: RuleTarget }
  | { common: string; lead: string };
type Delivery = { inline?: InlineRules; nativeLead?: string };

const isLeadSession = Effect.fn("RuleDelivery.isLeadSession")(function* (
  instanceId: string,
  leadInstanceId: string,
  thread: RuleThread,
) {
  return (
    instanceId === leadInstanceId &&
    thread.lineage.parentThreadId === null &&
    !isDelegatedAppThread(thread) &&
    !(yield* (yield* IsSuperAgent)({ threadId: thread.id, projectId: thread.projectId }))
  );
});

export const forInstance = Effect.fn("RuleDelivery.forInstance")(
  function* (
    instanceId: string,
    providers: readonly ServerProvider[],
    settings: Settings.ServerSettingsService["Service"],
    thread: RuleThread,
  ) {
    const current = yield* settings.getSettings;
    const target = Targets.resolve(providers, "", current).find((t) =>
      t.providerInstanceIds.includes(instanceId),
    );
    if (!target) return;
    if (!(yield* Rules.LeadRulesBySession)) {
      return target.delivery === "firstMessage" ? { inline: { providers, target } } : undefined;
    }
    const config = yield* Rules.readConfig();
    const lead = (yield* isLeadSession(instanceId, config.lead.providerInstanceId, thread))
      ? Rules.renderLeadRules(config, providers)
      : "";
    if (target.id === "claude" || target.id === "codex") {
      return lead ? { nativeLead: lead } : undefined;
    }
    const common =
      target.delivery === "firstMessage"
        ? Rules.renderRuleBody(config, target.id, false, providers)
        : "";
    return common || lead ? { inline: { common, lead } } : undefined;
  },
  Effect.map((delivery): Delivery | undefined => delivery),
  Effect.orElseSucceed(() => undefined),
);

const fingerprint = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

export const prepare = Effect.fn("RuleDelivery.prepare")(
  function* (
    input: InlineRules,
    destination: Destination,
    session: NoteTarget,
    recovered: boolean,
  ) {
    const file = yield* fileFor(destination);
    const previous = yield* read(file);
    const sameSession =
      !recovered &&
      previous &&
      (previous.nativeThreadId === null || previous.nativeThreadId === session.nativeThreadId) &&
      previous.resetRunId === session.resetRunId &&
      previous.compactionId === session.compactionId;
    if ("sections" in input) {
      const env = yield* Effect.context<
        FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
      >();
      const sections: Record<string, string> = {};
      const notes: string[] = [];
      for (const [key, value] of Object.entries(input.sections)) {
        sections[key] = fingerprint(value);
        if (
          (!sameSession || previous.sections?.[key] !== sections[key]) &&
          (!input.steer || (sameSession && key !== "role"))
        ) {
          if (value) notes.push(value);
          else if (sameSession && previous.sections?.[key])
            notes.push(key === "tools" ? "任务卡工具已恢复。" : "该段已清空：" + key);
        }
      }
      if (!input.steer && !sameSession && input.recent) notes.push(input.recent);
      notes.push(input.reminder);
      return {
        note: notes.join("\n\n"),
        accepted:
          input.steer && !sameSession
            ? Effect.void
            : atomic(file, encode({ ...session, sections })).pipe(
                Effect.provide(env),
                Effect.ignore,
              ),
        dropped: drop(destination, [session.attemptId]).pipe(Effect.provide(env)),
      };
    }
    const hashes =
      "common" in input
        ? { commonHash: fingerprint(input.common), leadHash: fingerprint(input.lead) }
        : undefined;
    const commonSent = sameSession && previous.commonHash === hashes?.commonHash;
    const leadSent = sameSession && previous.leadHash === hashes?.leadHash;
    if (commonSent && leadSent) {
      if (previous.nativeThreadId === null && session.nativeThreadId !== null)
        yield* atomic(file, encode({ ...previous, nativeThreadId: session.nativeThreadId }));
      return undefined;
    }
    let body: string;
    if ("common" in input) {
      body = [commonSent ? "" : input.common, leadSent ? "" : input.lead]
        .filter(Boolean)
        .join("\n\n");
      if (!body) return;
    } else {
      const config = yield* Rules.readConfig();
      const isLead = input.target.providerInstanceIds.includes(config.lead.providerInstanceId);
      body = Rules.renderRuleBody(config, input.target.id, isLead, input.providers);
    }
    const env = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
    >();
    return {
      note: `<global_rules>\n${body}\n</global_rules>`,
      accepted: atomic(file, encode({ ...session, ...hashes })).pipe(
        Effect.provide(env),
        Effect.ignore,
      ),
      dropped: drop(destination, [session.attemptId]).pipe(Effect.provide(env)),
    };
  },
  Effect.orElseSucceed(() => undefined),
);
