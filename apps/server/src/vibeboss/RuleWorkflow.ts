// @effect-diagnostics nodeBuiltinImport:off - stable SHA-256 identifiers and atomic file names.
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import { WorkflowGraph, type VibeBossConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Config from "../config.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import * as Generation from "../textGeneration/TextGeneration.ts";
import { forkParked } from "../serverActivation.ts";
import { smallModelAsk } from "./ProjectMemoryTidyWorker.ts";
import * as Versions from "./RulesVersions.ts";
import * as VibeBoss from "./VibeBoss.ts";

const Stored = Schema.Struct({ hash: Schema.String, at: Schema.String, graph: WorkflowGraph });
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Stored));
const source = (cfg: VibeBossConfig) => ({
  leadRules: cfg.leadRules,
  members: cfg.members.map(({ id, name }) => ({ id, name })),
});
import * as NodeCrypto from "node:crypto";
const hash = (cfg: VibeBossConfig) =>
  NodeCrypto.createHash("sha256")
    .update(encodeJson(source(cfg)))
    .digest("hex");
const running = new Map<string, string>();
const read = Effect.fn("RuleWorkflow.read")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  return yield* fs.readFileString(path.join(root, "lead-workflow.json")).pipe(
    Effect.map((text) => Option.getOrNull(decode(text))),
    Effect.orElseSucceed(() => null),
  );
});
function valid(graph: typeof WorkflowGraph.Type, cfg: VibeBossConfig) {
  const lanes = new Set(graph.lanes.map((l) => l.id)),
    nodes = new Set(graph.nodes.map((n) => n.id)),
    members = new Set(cfg.members.map((m) => m.id));
  return (
    nodes.size > 0 &&
    nodes.size < 30 &&
    graph.edges.length < 90 &&
    nodes.size === graph.nodes.length &&
    lanes.size === graph.lanes.length &&
    graph.nodes.every(
      (n) =>
        n.kind !== "memory" &&
        (!n.lane || lanes.has(n.lane)) &&
        (!n.memberId || members.has(n.memberId)) &&
        (n.kind !== "member" || !!n.memberId),
    ) &&
    graph.edges.every((e) => !e.kind && nodes.has(e.from) && nodes.has(e.to))
  );
}
export const workflow = Effect.fn("RuleWorkflow.get")(function* (
  root: string,
  cfg: VibeBossConfig,
  enabled: boolean,
) {
  const stored = yield* read(root),
    key = hash(cfg),
    stale = stored?.hash !== key;
  if (stale) Versions.onChange.get(root)?.(cfg);
  let graph = stored?.graph ?? null;
  if (enabled && graph) {
    let id = "taste-memory";
    while (graph.nodes.some((n) => n.id === id)) id += "-";
    const lead = graph.nodes.find((n) => n.kind === "lead") ?? graph.nodes[0];
    if (lead && graph.nodes.length < 30 && graph.edges.length < 90)
      graph = {
        ...graph,
        nodes: [...graph.nodes, { id, kind: "memory" }],
        edges: [...graph.edges, { from: id, to: lead.id, kind: "memory" }],
      };
  }
  return { graph, stale, generating: running.has(root), generatedAt: stored?.at ?? null };
});
export const saveGenerated = Effect.fn("RuleWorkflow.saveGenerated")(function* (
  root: string,
  cfg: VibeBossConfig,
  graph: typeof WorkflowGraph.Type,
) {
  if (!valid(graph, cfg)) return yield* Versions.error("工作流图引用无效。");
  const key = hash(cfg);
  if (hash(yield* VibeBoss.readConfig()) !== key) return;
  yield* Versions.atomic(
    (yield* Path.Path).join(root, "lead-workflow.json"),
    encodeJson({ hash: key, at: DateTime.formatIso(yield* DateTime.now), graph }),
  );
}, Versions.serialized);
export const start = Effect.fn("RuleWorkflow.start")(function* () {
  const gen = yield* Effect.serviceOption(Generation.TextGeneration);
  if (Option.isNone(gen)) return;
  const root = (yield* VibeBoss.resolvePaths).dir,
    config = yield* Config.ServerConfig;
  const ask = smallModelAsk({
    textGeneration: gen.value,
    providers: yield* Providers.ProviderRegistry,
    settings: yield* Settings.ServerSettingsService,
    cwd: config.stateDir,
  });
  const next = yield* generationQueue(root, ask);
  yield* forkParked(Effect.forever(next));
});
export const generationQueue = Effect.fn("RuleWorkflow.generationQueue")(function* (
  root: string,
  ask: ReturnType<typeof smallModelAsk>,
) {
  const clock = yield* Clock.Clock;
  let failure: { key: string; retryAt: number } | undefined;
  const pending = yield* Queue.sliding<VibeBossConfig>(1);
  Versions.onChange.set(root, (cfg) => {
    const key = hash(cfg);
    if (
      running.get(root) === key ||
      (failure?.key === key && clock.currentTimeMillisUnsafe() < failure.retryAt)
    )
      return;
    running.set(root, key);
    Queue.offerUnsafe(pending, cfg);
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      Versions.onChange.delete(root);
      running.delete(root);
    }),
  );
  return Effect.gen(function* () {
    const cfg = yield* Queue.take(pending),
      key = hash(cfg);
    const generate = Effect.gen(function* () {
      if ((yield* read(root))?.hash === key) return;
      const graph = yield* ask(
        'Represent the given rules as a workflow. Return only JSON {lanes:[{id,title}],nodes:[{id,lane?,kind:"user"|"lead"|"member"|"gate",memberId?,title,note?}],edges:[{from,to,label?}]}. Member nodes must use known memberId. Edge labels are optional and at most 12 characters. At most 29 nodes, 89 edges. Use the language of the rules.\n' +
          encodeJson(source(cfg)),
      ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(WorkflowGraph))));
      yield* saveGenerated(root, cfg, graph);
    });
    const result = yield* Effect.result(generate);
    failure =
      result._tag === "Failure"
        ? { key, retryAt: clock.currentTimeMillisUnsafe() + 60_000 }
        : undefined;
    if (running.get(root) === key) running.delete(root);
  });
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
