import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import * as NodeStreamConsumers from "node:stream/consumers";
import type { PluginManifest } from "@t3tools/contracts/vibebossPlugins";

export interface WorkerInput {
  code: string;
  checkOnly?: boolean;
  runtime: PluginManifest["runtime"];
  tool: string;
  input: Record<string, unknown>;
  projects: ReadonlyArray<{ id: string; title: string }>;
  projectId?: string;
  storage: ReadonlyArray<{ projectId: string; key: string; value: unknown }>;
  uses: readonly string[];
  callId: string;
  surface: string;
  table?: { root: string; file: string; extensions: readonly string[] };
  response?: { url: string; text: string };
}

const apiSource = `
function makeApi(options,nextRows) {
 const {projects,projectId,storage,uses,callId,response}=options;
 const writes=[];
 function check(id,cap) {
   if(!projects.some(p=>p.id===id)|| !uses.includes(cap)) throw new Error("denied");
 }
 const api={
  projects,projectId,callId,surface:options.surface,today:options.today,
  storage:{
    get(key,id=projectId) {
      check(id,uses.includes("storage.write")?"storage.write":"storage.read");
      return (writes.findLast(e=>e.key===key&&e.projectId===id)??storage.find(e=>e.key===key&&e.projectId===id))?.value;
    },
    set(key,value,id=projectId){
      check(id,"storage.write"); writes.push({projectId:id,key,value});
    }
  },
  table:{*read(file) {
    if(!uses.includes("project.read")||file!==options.file)throw new Error("denied");
    for(;;){const batch=nextRows();if(!batch)break;yield* JSON.parse(batch)}
  }},
  fetch(url){
    if(!uses.includes("network")||!response||url!==response.url)throw new Error("denied");
    return response.text;
  }
 };
 return {api,writes};
}`;

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message === "denied" || message === "invalid_input" || message === "resource_limit")
    return message;
  if (message === "interrupted") return "timeout";
  if (message.includes("out of memory") || message.includes("stack overflow"))
    return "resource_limit";
  return "plugin_error";
}

async function execute(job: WorkerInput) {
  const { code, runtime, table, ...data } = job;
  let batches: Iterator<unknown> | undefined;
  if (table) {
    const { loadTable } = await import("./PluginTable.ts");
    batches = (await loadTable(table.root, table.file, table.extensions))();
  }

  const options = {
    ...data,
    file: table?.file,
    today: new Intl.DateTimeFormat("sv-SE").format(),
  };
  const nextRows = () => {
    const batch = batches?.next();
    return !batch || batch.done ? "" : JSON.stringify(batch.value);
  };
  if (runtime === "process") {
    let load;
    try {
      load = NodeVM.compileFunction(
        '"use strict";' + apiSource + "\n" + code + "\nreturn {run,makeApi};",
        ["require"],
      );
      // Checking a native plugin must never execute its code.
      if (job.checkOnly) return { output: { text: "" }, writes: [] };
      const functions = load(NodeModule.createRequire(import.meta.url));
      if (typeof functions.run !== "function") return { reason: "load_failed" };
      const { api, writes } = functions.makeApi(options, nextRows);
      return await Promise.resolve()
        .then(() => functions.run(job.tool, job.input, api))
        .then(
          (output) => ({ output, writes }),
          () => ({ reason: "plugin_error" }),
        );
    } catch {
      return { reason: "load_failed" };
    }
  }
  const [{ newQuickJSWASMModuleFromVariant }, { default: variant }] = await Promise.all([
    import("quickjs-emscripten-core"),
    import("@jitl/quickjs-singlefile-cjs-release-sync"),
  ]);
  const engine = await newQuickJSWASMModuleFromVariant(variant.default);
  const runtimeJS = engine.newRuntime();
  runtimeJS.setMemoryLimit(32 * 1024 * 1024);
  runtimeJS.setMaxStackSize(512 * 1024);
  const ctx = runtimeJS.newContext();
  let until = performance.now() + 1000;
  const maxRss = (table ? 256 : 128) * 1024 * 1024;
  let overMemory = false;
  runtimeJS.setInterruptHandler(() => {
    if (process.memoryUsage.rss() > maxRss) overMemory = true;
    return overMemory || performance.now() > until;
  });
  let loaded = false;
  try {
    const next = ctx.newFunction("nextRows", () => {
      const start = performance.now();
      try {
        return ctx.newString(nextRows());
      } finally {
        until += performance.now() - start;
      }
    });
    ctx.setProp(ctx.global, "nextRows", next);
    next.dispose();
    const encoded = ctx.newString(JSON.stringify(options));
    ctx.setProp(ctx.global, "payload", encoded);
    encoded.dispose();
    const entry = ctx.unwrapResult(
      ctx.evalCode(code + "\n;typeof run === 'function'", "tools.js", { type: "global" }),
    );
    const valid = ctx.dump(entry) === true;
    entry.dispose();
    if (!valid) return { reason: "load_failed" };
    if (job.checkOnly) return { output: { text: "" }, writes: [] };
    loaded = true;
    const promise = ctx.unwrapResult(
      ctx.evalCode(`(async()=>{
     ${apiSource}
     const job=JSON.parse(payload);
     const {api,writes}=makeApi(job,nextRows);
     const output=await run(job.tool,job.input,api);
     return JSON.stringify({output,writes});
   })()`),
    );
    try {
      while (runtimeJS.hasPendingJob()) {
        if (performance.now() > until) return { reason: "timeout" };
        const result = runtimeJS.executePendingJobs(100);
        if (result.error) {
          result.error.dispose();
          return { reason: "plugin_error" };
        }
      }
      const state = ctx.getPromiseState(promise);
      if (state.type === "pending") return { reason: "plugin_error" };
      const value = ctx.unwrapResult(state);
      try {
        return JSON.parse(ctx.getString(value));
      } finally {
        value.dispose();
      }
    } finally {
      promise.dispose();
    }
  } catch (error) {
    const reason = overMemory ? "resource_limit" : failure(error);
    return { reason: !loaded && reason === "plugin_error" ? "load_failed" : reason };
  } finally {
    ctx.dispose();
    runtimeJS.dispose();
  }
}

export async function runPluginWorker() {
  let result;
  try {
    result = JSON.stringify(
      await execute(JSON.parse(await NodeStreamConsumers.text(process.stdin))),
    );
  } catch (error) {
    result = JSON.stringify({ reason: failure(error) });
  }
  if (Buffer.byteLength(result) > 1024 * 1024) result = '{"reason":"resource_limit"}';
  process.stdout.write(result);
}
