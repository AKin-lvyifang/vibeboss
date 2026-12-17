import type * as NodeSqlite from "node:sqlite";
import type { Turn } from "./sample.ts";

type SignalTurn = Pick<Turn, "thread" | "run" | "ordinal" | "id" | "startedAt">;

export type Signals = {
  designMember: boolean;
  demoOpenSelf: boolean;
  netOp: boolean;
  previousNetOp: boolean;
};
export type SignalRows = Record<string, Signals>;
export type SignalSnapshot = { schemaVersion: 2; fingerprint: string; rows: SignalRows };

export function checkSnapshot(snapshot: SignalSnapshot, fingerprint: string) {
  if (snapshot.schemaVersion !== 2 || snapshot.fingerprint !== fingerprint)
    throw Error("Stale signal snapshot. Replay offline in a fresh directory with the same sample.");
}

function external(address: string) {
  try {
    if (/[$`]/u.test(address)) return false;
    const url = new URL(address);
    if (!/^(?:https?|ssh|git|ftps?):$/u.test(url.protocol)) return false;
    const host = url.hostname.replace(/\.$/u, "");
    return (
      !!host &&
      !/(?:^|\.)(?:localhost|local)$/iu.test(host) &&
      !/^(?:127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1?\]$|\[(?:f[cd]|fe[89ab]))/iu.test(
        host,
      )
    );
  } catch {
    return false;
  }
}

function remoteGit(args: string[], output: string) {
  while (args[0]?.startsWith("-")) {
    const option = args.shift()!;
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(option)) args.shift();
  }
  const action = args.shift();
  if (!action || !["fetch", "pull", "push", "clone", "ls-remote"].includes(action)) return false;
  if (args.includes("--get-url")) return false;
  while (args[0]?.startsWith("-")) {
    const option = args.shift()!;
    if (
      [
        "-b",
        "-o",
        "--branch",
        "--depth",
        "--filter",
        "--origin",
        "--upload-pack",
        "--receive-pack",
        "--jobs",
        "-j",
      ].includes(option)
    )
      args.shift();
  }
  const remote = args[0];
  const networkAddress = (s: string) =>
    external(s) ||
    (/^(?:[\w.-]+@)?[\w.-]+:.+/u.test(s) &&
      !s.includes("://") &&
      !/^[a-z]:[\\/]/iu.test(s) &&
      external("ssh://" + s.slice(0, s.indexOf(":"))));
  if (remote && networkAddress(remote)) return true;
  if (action === "clone" || (remote && /[/:\\]/u.test(remote))) return false;
  // A named remote can point to a local checkout. Require evidence from this command.
  return [...output.matchAll(/^(?:From|To)\s+(\S+)/gmu)].some((m) => networkAddress(m[1]!));
}

function command(words: string[], output: string) {
  while (words[0] && /^(?:\w+=|(?:env|command|exec|sudo)$)/u.test(words[0])) words.shift();
  const program = words.shift()?.split("/").at(-1);
  if (words.some((w) => ["--help", "--version", "-h", "-V", "--dry-run"].includes(w))) return false;
  if (program === "git") return remoteGit(words, output);
  if (program === "curl" || program === "wget") {
    // A URL used as a header, proxy or output file doesn't establish the request target.
    for (let i = 0; i < words.length; i++) {
      const arg = words[i]!;
      if (
        /^(?:-H|-o|-O|-e|-A|-d|-x|--header|--output|--referer|--user-agent|--data|--proxy|--output-document)$/u.test(
          arg,
        ) &&
        !(program === "curl" && arg === "-O")
      ) {
        i++;
        continue;
      }
      if (external(arg.replace(/^--url=/u, ""))) return true;
    }
    return false;
  }
  if (program === "gh") {
    while (words[0] === "-R" || words[0] === "--repo") words.splice(0, 2);
    const [group, action] = words;
    if (group === "status") return true;
    if (!action || action.startsWith("-")) return false;
    if (group === "api") return !action.includes("://") || external(action);
    if (group === "search") return /^(?:code|commits|issues|prs|repos)$/u.test(action);
    return (
      /^(?:pr|issue|repo|run|release|workflow|project|gist|cache|secret|variable|label|ruleset)$/u.test(
        group ?? "",
      ) &&
      /^(?:list|view|status|create|edit|delete|merge|close|reopen|checkout|comment|diff|checks|review|ready|update-branch|lock|unlock|clone|fork|sync|watch|download|upload|rerun|cancel|run|enable|disable|archive|unarchive|set)$/u.test(
        action,
      )
    );
  }
  return (
    !!program &&
    words.includes("--online") &&
    /^(?:node|bun|pnpm|npm|npx|vp|tsx|python3?|bash|sh|taste-memory)$/u.test(program) &&
    [program, ...words].some((w) => /(?:^|\/)(?:taste-memory|evals?)(?:\/|$)/u.test(w))
  );
}

// Only recognize simple executed commands. Stop at opaque control flow or a heredoc,
// and keep quoted arguments intact across lines so examples never become commands.
export function networkCommand(input: string, output = ""): boolean {
  const wrapped = /^\s*(?:\/\S+\/)?(?:ba|z|da)?sh\s+-[a-z]*c\s+(['"])([\s\S]*)\1\s*$/u.exec(input);
  let text = wrapped?.[2] ?? input;
  if (wrapped?.[1] === "'") text = text.replaceAll("'\\''", "'").replaceAll(`'"'"'`, "'");
  if (wrapped?.[1] === '"') text = text.replace(/\\(["$\\])/gu, "$1");
  let quote = "",
    word = "",
    skip = false;
  let words: string[] = [];
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? "\n";
    if (ch === "\\" && quote !== "'") {
      const escaped = text[++i];
      if (escaped && escaped !== "\n") word += escaped;
    } else if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
    } else if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    else if (!word && ch === "#") {
      const end = text.indexOf("\n", i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (text.startsWith("<<", i) || ch === "(" || ch === ")") return false;
    else if (/[\s;&|]/u.test(ch)) {
      if (word) words.push(word);
      word = "";
      if (!words.length || /[ \t\r]/u.test(ch)) continue;
      const head = words[0]!;
      if (/^(?:if|then|else|for|while|until|case|function|exit|return|\{)$/u.test(head))
        return false;
      if (!skip && command(words, output)) return true;
      if (text.startsWith("&&", i) || text.startsWith("||", i)) {
        // Without exit codes for individual commands, only follow simple setup steps.
        skip = skip || ch === "|" || !["cd", "true", "export", "set", "mkdir"].includes(head);
        i++;
      } else skip = false;
      words = [];
    } else word += ch;
  }
  return false;
}

type ToolEvent = { run: string; tool: string; input: string; output: string };
function object(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  return undefined;
}

export function demoRuns(events: ToolEvent[], binding?: string) {
  const runs = new Set<string>();
  const ownDrafts = new Set<string>(binding ? [binding] : []);
  const ownSlots = new Set<number>();
  let progressed = false;
  for (const event of events) {
    const input = object(event.input);
    const output = object(event.output);
    if (!input || !output || output.isError) continue;
    const receipt = output.structuredContent ?? output;
    if (!receipt || typeof receipt !== "object") continue;
    if (/(?:^|\.|__)demo_open$/u.test(event.tool)) {
      if (!("page" in receipt) || !receipt.page) continue;
      if (input.newRound) ownSlots.clear();
      const slot = "slot" in receipt ? receipt.slot : null;
      if (input.agent || input.waiting) {
        if (typeof slot === "number") ownSlots.delete(slot);
        continue;
      }
      if ("draftId" in receipt && typeof receipt.draftId === "string")
        ownDrafts.add(receipt.draftId);
      if (typeof slot === "number") ownSlots.add(slot);
      runs.add(event.run);
    } else if (
      /(?:^|\.|__)demo_progress$/u.test(event.tool) &&
      !progressed &&
      "progress" in receipt &&
      typeof receipt.progress === "number"
    ) {
      // A parent can report progress for a child's draft. Explicit IDs override slots.
      // Without an ID, a successful bound member call resolves to its own draft.
      const mine =
        input.draftId !== undefined
          ? typeof input.draftId === "string" && ownDrafts.has(input.draftId)
          : !!binding || (typeof input.slot === "number" && ownSlots.has(input.slot));
      if (!mine) continue;
      progressed = true;
      runs.add(event.run);
    }
  }
  return runs;
}

export function signalRows(db: NodeSqlite.DatabaseSync, turns: SignalTurn[]): SignalRows {
  const binding = db.prepare(`SELECT d.task_id AS draft,
    json_type(t.payload_json,'$.delegatedFrom') = 'object' AS remote
    FROM orchestration_v2_projection_threads t LEFT JOIN vibeboss_demo_reservations d
      ON d.child_id=t.thread_id AND d.parent_id=json_extract(t.payload_json,'$.lineage.parentThreadId')
      AND json_extract(t.payload_json,'$.lineage.relationshipToParent')='subagent'
    WHERE t.thread_id=?`);
  const demos =
    db.prepare(`SELECT i.run_id AS run,json_extract(i.payload_json,'$.toolName') AS tool,
    json_extract(i.payload_json,'$.input') AS input, json_extract(i.payload_json,'$.output') AS output
    FROM orchestration_v2_projection_turn_items i JOIN orchestration_v2_projection_runs r
      ON r.thread_id=i.thread_id AND r.run_id=i.run_id
    WHERE i.thread_id=? AND i.type='dynamic_tool' AND i.status='completed' AND i.parent_item_id IS NULL
      AND r.ordinal<=? AND (tool LIKE '%demo_open' OR tool LIKE '%demo_progress') ORDER BY r.ordinal,i.ordinal`);
  const commands = db.prepare(`SELECT updated_at, json_extract(payload_json,'$.input') AS cmd,
    CASE WHEN instr(json_extract(payload_json,'$.input'),'git')>0 THEN json_extract(payload_json,'$.output') END AS result
    FROM orchestration_v2_projection_turn_items WHERE thread_id=? AND run_id=?
      AND type='command_execution' AND parent_item_id IS NULL AND status IN ('completed','failed','interrupted') ORDER BY updated_at`);
  const previous = db.prepare(`SELECT run_id FROM orchestration_v2_projection_runs
    WHERE thread_id=? AND ordinal<? ORDER BY ordinal DESC LIMIT 1`);
  const network = new Map<string, string | null>();
  function net(thread: string, run: string, before?: string) {
    const key = thread + "\0" + run;
    if (!network.has(key)) {
      let found = null;
      for (const row of commands.iterate(thread, run)) {
        if (
          typeof row.cmd === "string" &&
          networkCommand(row.cmd, typeof row.result === "string" ? row.result : "")
        ) {
          found = String(row.updated_at);
          break;
        }
      }
      network.set(key, found);
    }
    const at = network.get(key);
    return !!at && (before === undefined || at <= before);
  }
  const result: SignalRows = {};
  for (const [thread, group] of Object.entries(Object.groupBy(turns, (t) => t.thread))) {
    const owner = binding.get(thread);
    const local = owner && !owner.remote;
    const draft = typeof owner?.draft === "string" ? owner.draft : undefined;
    const opened = local
      ? demoRuns(demos.all(thread, Math.max(...group!.map((t) => t.ordinal))) as ToolEvent[], draft)
      : new Set<string>();
    for (const t of group!) {
      const prior = previous.get(thread, t.ordinal)?.run_id;
      result[t.id] = {
        designMember: !!local && !!draft && t.ordinal === 1,
        demoOpenSelf: opened.has(t.run),
        netOp: !!local && net(thread, t.run),
        previousNetOp:
          !!local && typeof prior === "string" && !!t.startedAt && net(thread, prior, t.startedAt),
      };
    }
  }
  return result;
}

export function signalCounts(rows: SignalRows, ids: string[]) {
  const values = ids.map((id) => {
    const row = rows[id];
    if (
      !row ||
      [row.designMember, row.demoOpenSelf, row.netOp, row.previousNetOp].some(
        (v) => typeof v !== "boolean",
      )
    )
      throw Error("Incomplete signal data.");
    return row;
  });
  const network = values.filter((s) => s.netOp);
  const known = network.filter((s) => s.previousNetOp).length;
  return {
    turns: values.length,
    designMember: values.filter((s) => s.designMember).length,
    demoOpenSelf: values.filter((s) => s.demoOpenSelf).length,
    netOp: network.length,
    netOpKnownAtStart: {
      numerator: known,
      denominator: network.length,
      value: network.length ? known / network.length : null,
    },
  };
}
