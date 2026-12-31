// oxlint-disable effecttsgo/node-builtin-import -- A per-call CLI subprocess must own its pipes and terminate its own process group on cancellation.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PluginError, PluginOutput } from "@t3tools/contracts/vibebossPlugins";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { spawnPiped } from "../../process/SpawnWorker.ts";
import type { WorkerInput } from "./PluginWorker.ts";
import { withParserSlot } from "../DocumentParser.ts";

const invalidReply = () => new PluginError({ reason: "plugin_error" });
const isPluginError = Schema.is(PluginError);
const Reply = Schema.Union([
  Schema.Struct({ reason: PluginError.fields.reason }),
  Schema.Struct({
    output: Schema.Struct({ ...PluginOutput.fields, conflict: Schema.optionalKey(Schema.Boolean) }),
    writes: Schema.Array(
      Schema.Struct({
        projectId: Schema.String,
        key: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
        value: Schema.Unknown,
      }),
    ),
  }),
]);

const decodeReply = Schema.decodeEffect(Schema.fromJsonString(Reply));
export const makeRunner = Effect.gen(function* () {
  const executable = yield* HostProcess.ExecutablePath,
    standalone = yield* HostProcess.IsExecutable;
  const env = yield* HostProcess.Environment,
    platform = yield* HostProcess.Platform;
  const entry = NodeURL.fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "../../bin.ts" : "./bin.mjs", import.meta.url),
  );
  const execute = Effect.fn("VibeBossPlugins.run")(function* (
    job: WorkerInput,
    stop: AbortSignal,
    cwd: string,
  ) {
    const run = Effect.tryPromise({
      try: (interrupted) =>
        new Promise<string>((resolve, reject) => {
          const native = job.runtime === "process";
          const windows = platform === "win32";
          const signal = AbortSignal.any([interrupted, stop]);
          if (signal.aborted) return reject(new PluginError({ reason: "stopped" }));
          const args = [...(standalone ? [] : [entry]), "__vibeboss-plugin"];
          const options = {
            cwd,
            windowsHide: true,
            env: {
              ELECTRON_RUN_AS_NODE: "1",
              PATH: env.PATH,
              ...(windows ? { SystemRoot: env.SystemRoot } : {}),
              ...(!native ? { NODE_OPTIONS: "--max-old-space-size=96" } : {}),
            },
          };
          const child = windows
            ? spawnPiped(executable, args, options)
            : NodeChildProcess.spawn(executable, args, {
                ...options,
                detached: native,
                stdio: "pipe",
              });
          const pieces: Buffer[] = [];
          let size = 0,
            error: PluginError | undefined;
          function cancel(reason: PluginError["reason"]) {
            if (error) return;
            error = new PluginError({ reason });
            if (native && !windows && child.pid !== undefined) {
              try {
                process.kill(-child.pid, "SIGKILL");
                return;
              } catch {
                /* The group may already have exited. */
              }
            }
            child.kill("SIGKILL");
          }
          const abort = () => cancel("stopped");
          signal.addEventListener("abort", abort, { once: true });
          const deadline =
            native && !job.checkOnly ? undefined : AbortSignal.timeout(job.table ? 15000 : 3000);
          const onTimeout = () => cancel("timeout");
          deadline?.addEventListener("abort", onTimeout, { once: true });
          child.stdout.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 1024 * 1024) cancel("resource_limit");
            else pieces.push(chunk);
          });
          child.stderr.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 1024 * 1024) cancel("resource_limit");
          });
          child.stdin.on("error", () => {
            /* close reports a worker that exited before consuming the request. */
          });
          child.once("error", () => cancel("plugin_error"));
          child.once("close", (code) => {
            deadline?.removeEventListener("abort", onTimeout);
            signal.removeEventListener("abort", abort);
            if (error || code !== 0) reject(error ?? new PluginError({ reason: "plugin_error" }));
            else resolve(Buffer.concat(pieces).toString("utf8"));
          });
          child.stdin.end(JSON.stringify(job));
        }),
      catch: (cause) =>
        isPluginError(cause) ? cause : new PluginError({ reason: "plugin_error" }),
    });
    const raw = yield* job.table ? withParserSlot(run) : run;
    const result = yield* decodeReply(raw).pipe(Effect.mapError(invalidReply));
    if ("reason" in result) return yield* new PluginError({ reason: result.reason });
    if (result.output.conflict) return yield* new PluginError({ reason: "conflict" });
    return result;
  });
  return execute;
});
