// oxlint-disable effecttsgo/node-builtin-import -- execute the shipped Python script with an isolated CLI.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { it as effectIt } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Config from "../../config.ts";
import * as Settings from "../../serverSettings.ts";
import * as Agent from "./LarkAgent.ts";
import * as Today from "./Today.ts";
import * as Insight from "./TodayInsight.ts";
import * as Mac from "./MacCalendar.ts";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { LARK_FETCH_SCRIPT } from "./LarkFetchScript.ts";
import { type Facts, humanMessages } from "./TodayLogic.ts";

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const fakeLark = `#!/usr/bin/env python3
import json, sys
args = sys.argv
with open("calls.jsonl","a") as out:
    print(json.dumps(args[1:]), file=out)
with open("responses.json") as f:
    responses = json.load(f)
if "+get-user" in args:
    print(json.dumps(responses.get("self", {})))
    sys.exit(0)
scope = ("pinned" if "+feed-shortcut-list" in args else "chat" if "+chat-messages-list" in args
         else "at_me" if "--is-at-me" in args else "p2p")
code, stdout, stderr = responses[scope]
print(stdout)
print(stderr, file=sys.stderr)
sys.exit(code)
`;
const ok = (data: unknown) => [0, JSON.stringify({ ok: true, data }), ""];
const mention = {
  message_id: "om_mention",
  chat_id: "oc_group",
  content: "@我 请确认",
  create_time: "2026-01-02 09:00",
  sender: { sender_type: "user" },
};
const ordinary = { ...mention, message_id: "om_other", content: "闲聊" };

async function fixtures(dir: string, responses: Record<string, unknown>) {
  await NodeFSP.writeFile(NodePath.join(dir, "lark-cli"), fakeLark, { mode: 0o700 });
  await NodeFSP.writeFile(
    NodePath.join(dir, "responses.json"),
    JSON.stringify({
      pinned: ok({
        shortcuts: [
          {
            type: 1,
            feed_card_id: "oc_group",
            detail: { chat_id: "oc_group", name: "组", chat_mode: "group" },
          },
        ],
      }),
      chat: ok({ messages: [mention, ordinary] }),
      at_me: ok({ messages: [mention] }),
      p2p: ok({ messages: [] }),
      ...responses,
    }),
  );
}

async function replayCache() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "today-lark-fetch-"));
  onTestFinished(() => NodeFSP.rm(dir, { recursive: true, force: true }));
  const file = (name: string) => NodePath.join(dir, name);
  await NodeFSP.writeFile(file("fetch.py"), LARK_FETCH_SCRIPT);
  let cache = false;
  return async (
    responses: Record<string, unknown>,
    skip: readonly string[] = [],
    start = "2026-01-01T00:00:00",
    end = "2026-01-03T00:00:00",
  ) => {
    await fixtures(dir, responses);
    await NodeFSP.writeFile(file("calls.jsonl"), "");
    await NodeFSP.writeFile(file("request.json"), JSON.stringify({ cache, skip, retainFrom: 0 }));
    await run("python3", [file("fetch.py"), start, end], {
      cwd: dir,
      env: { ...process.env, PATH: dir + NodePath.delimiter + process.env.PATH },
    });
    await NodeFSP.rename(file("updated.json"), file("cache.json"));
    cache = true;
    const calls = (await NodeFSP.readFile(file("calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    const facts: Facts = JSON.parse(await NodeFSP.readFile(file("facts.json"), "utf8"));
    return { facts, calls };
  };
}

async function fetchWith(responses: Record<string, unknown>, skip: readonly string[] = []) {
  const read = await replayCache();
  return (await read(responses, skip)).facts;
}

effectIt.effect(
  "sends a pinned mention to extraction when the mention search exits with only stderr",
  () =>
    Effect.gen(function* () {
      const facts = yield* Effect.promise(() => fetchWith({ at_me: [1, "", "网络出错"] }));
      const paths = yield* Today.files;
      yield* Today.writeText(paths.goals, "关注排期");
      const prompts: string[] = [];
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, options) => {
        const prompt = options.input!;
        const window = prompt.match(/fetch.py '([^']+)' '([^']+)'/);
        let result = "[]";
        if (window)
          await NodeFSP.writeFile(
            NodePath.join(options.cwd!, "facts.json"),
            JSON.stringify({ ...facts, start: window[1], end: window[2] }),
          );
        else if (prompt.includes("【群名和最近消息】"))
          result = '[{"id":"G1","kind":"skipOther","reason":"无关"}]';
        else prompts.push(prompt);
        return { code: 0, timedOut: false, stdout: JSON.stringify({ result }), stderr: "" };
      });
      yield* Today.extract();
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("@我 请确认");
      expect(prompts[0]).toContain("闲聊");
      expect(facts.messages.find((m) => m.id === "om_mention")?.at_me).toBeUndefined();
      expect(facts.gaps.map((g) => g.scope)).toEqual(["at_me"]);
      expect((yield* Today.readStore()).lastRun).toMatchObject({ messages: 2, error: null });
    }).pipe(
      Effect.provide(
        Layer.merge(
          NodeServices.layer,
          Config.layerTest(".", { prefix: "today-lark-at-me-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    ),
);

it.each(["pinned", "chat", "at_me", "p2p"])(
  "distinguishes malformed, failed, and genuinely empty %s results",
  async (scope) => {
    const empty = scope === "pinned" ? { shortcuts: [] } : { messages: [] };
    for (const response of [
      [1, JSON.stringify({ ok: true, data: empty }), ""],
      ok({ unexpected: [] }),
      [0, "", ""],
      [0, '{"ok":false,"error":{}}', ""],
    ]) {
      const facts = await fetchWith({ [scope]: response });
      expect(facts.gaps.map((g) => g.scope)).toEqual([scope]);
      expect(facts.gaps[0]?.error).toBeTruthy();
      if (scope === "chat") expect(facts.gaps[0]?.chatId).toBe("oc_group");
    }
    expect((await fetchWith({ [scope]: ok(empty) })).gaps).toEqual([]);
  },
);

it("retains confirmed rows from partial pages and flags a search that returned only IDs", async () => {
  const facts = await fetchWith({
    chat: [
      0,
      JSON.stringify({
        ok: true,
        data: { messages: [mention, ordinary] },
        meta: { pagination: { complete: false } },
      }),
      "",
    ],
    at_me: ok({ messages: [mention], has_more: true }),
    p2p: ok({ message_ids: ["om_private"], note: "failed to fetch message details" }),
  });
  expect(facts.selfIdentityKnown).toBe(false);
  expect(facts.messages.every((message) => message.fromSelf === undefined)).toBe(true);
  expect(facts.gaps.map((g) => g.scope)).toEqual(["chat", "at_me", "p2p"]);
  expect(facts.messages.find((m) => m.id === "om_mention")).toMatchObject({
    pinned: true,
    at_me: true,
  });
  expect(facts.messages.map((m) => m.id)).toContain("om_other");
});

it("marks the user's own messages, and refetches without them when the lookup fails or the account changes", async () => {
  const read = await replayCache();
  const self = { ok: true, data: { user: { open_id: "ou_self" } } };
  const mine = { ...ordinary, sender: { sender_type: "user", id: "ou_self" } };
  const theirs = { ...mention, sender: { sender_type: "user", id: "ou_other" } };
  const first = await read({ self, chat: ok({ messages: [mine, theirs] }) });
  expect(first.calls[0]).toEqual(["contact", "+get-user", "--as", "user", "--format", "json"]);
  expect(first.facts.selfIdentityKnown).toBe(true);
  expect(first.facts.messages.map((m) => [m.id, m.fromSelf])).toEqual(
    expect.arrayContaining([
      ["om_other", true],
      ["om_mention", false],
    ]),
  );

  const later = { ...mine, message_id: "om_later", create_time: "2026-01-03 12:00" };
  const next = [[], "2026-01-01T00:00:00", "2026-01-04T00:00:00"] as const;
  const failed = await read({ self: { ok: false }, chat: ok({ messages: [later] }) }, ...next);
  // The cache may belong to another account once the lookup fails, so it is refetched, not trusted.
  expect(failed.facts.selfIdentityKnown).toBe(false);
  expect(failed.facts.messages.find((m) => m.id === "om_later")?.fromSelf).toBeUndefined();
  expect(failed.facts.messages.map((m) => m.id)).not.toContain("om_other");

  const other = { ok: true, data: { user: { open_id: "ou_next" } } };
  const switched = await read({ self: other, chat: ok({ messages: [later] }) }, ...next);
  expect(switched.facts.messages.find((m) => m.id === "om_later")?.fromSelf).toBe(false);
  expect(switched.facts.messages.map((m) => m.id)).not.toContain("om_other");
});

const sources = ["chat", "at_me", "p2p"] as const;

it.each(sources)(
  "merges partial %s retries with the other sources by message field",
  async (retry) => {
    const read = await replayCache();
    const self = { ok: true, data: { user: { open_id: "ou_self" } } };
    const peers = sources.filter((source) => source !== retry);
    const sparse = peers.map((id) => ({ message_id: id, create_time: mention.create_time }));
    const full = sparse.map((row, i) => ({
      ...mention,
      ...row,
      sender: { sender_type: "user", name: "甲", id: "ou_self" },
      message_app_link: "https://example.test/" + row.message_id,
      deleted: i === 1,
    }));
    await read({
      self,
      [retry]: [1, "", "offline"],
      ...Object.fromEntries(peers.map((key, i) => [key, ok({ messages: [full[i]] })])),
    });
    const partial = await read({ self, [retry]: ok({ messages: sparse, has_more: true }) });
    expect(partial.calls.filter((args) => args.includes("--start"))).toHaveLength(1);
    expect(humanMessages(partial.facts).map((m) => m.id)).toEqual([peers[0]]);
    for (const [i, id] of peers.entries()) {
      expect(partial.facts.messages.find((m) => m.id === id)).toMatchObject({
        text: mention.content,
        senderType: "user",
        sender: "甲",
        fromSelf: true,
        link: full[i]!.message_app_link,
        deleted: i === 1,
        [retry === "chat" ? "pinned" : retry]: true,
      });
    }

    const updated = await read({
      self,
      [retry]: ok({
        messages: [
          { ...sparse[1], content: "已修改", sender: { id: "ou_other" }, deleted: false },
          sparse[1],
          { ...sparse[0], deleted: true },
        ],
        has_more: true,
      }),
    });
    expect(humanMessages(updated.facts)).toMatchObject([
      { id: peers[1], text: "已修改", senderType: "user", fromSelf: false, deleted: false },
    ]);
    const complete = await read({ self, [retry]: ok({ messages: [] }) });
    expect(complete.facts.gaps).toEqual([]);
    expect(complete.facts.messages).toHaveLength(2);
    if (retry !== "chat") expect(complete.facts.messages.every((m) => !m[retry])).toBe(true);
  },
);

it("limits a cold extraction followed by a wider report to one query per source and keeps proven coverage on failure", async () => {
  const read = await replayCache();
  const todo = ["2026-01-02T08:30:00Z", "2026-01-02T10:00:00Z"] as const;
  const report = ["2026-01-01T22:50:00Z", "2026-01-02T11:00:00Z"] as const;
  const mid = { ...mention, create_time: "2026-01-02T09:00:00Z" };
  const data = {
    chat: ok({ messages: [mid, { ...mid, message_id: "only-chat" }] }),
    at_me: ok({ messages: [mid] }),
  };
  const first = await read(data, [], ...todo);
  const wider = await read(
    { ...data, chat: ok({ messages: [mid], has_more: true }) },
    [],
    ...report,
  );
  const argsBySource = wider.calls.filter((args) => args.includes("--start"));
  expect(wider.calls).toHaveLength(first.calls.length);
  expect(
    argsBySource
      .map((args) =>
        args.includes("--chat-id") ? "chat" : args.includes("--is-at-me") ? "at_me" : "p2p",
      )
      .sort(),
  ).toEqual([...sources].sort());
  for (const args of argsBySource) {
    expect(["--start", "--end"].map((flag) => Date.parse(args[args.indexOf(flag) + 1]!))).toEqual(
      report.map((time) => Date.parse(time)),
    );
  }
  expect(wider.facts.gaps.map((g) => g.scope)).toEqual(["chat"]);
  const middle = await read(data, [], ...todo);
  expect(middle.calls.filter((args) => args.includes("--start"))).toHaveLength(0);
  expect(middle.facts.gaps).toEqual([]);
  expect(middle.facts.messages).toHaveLength(2);
  expect(middle.facts.messages).toEqual(first.facts.messages);
  const recovered = await read(data, [], ...report);
  expect(recovered.calls.filter((args) => args.includes("--start"))).toHaveLength(1);
  const direct = await (await replayCache())(data, [], ...report);
  expect(recovered.facts).toEqual(direct.facts);
});

it.each([
  ["complete", {}, true],
  ["failed mentions", { at_me: [1, "", "offline"] }, false],
  ["incomplete mentions", { at_me: ok({ messages: [mention], has_more: true }) }, false],
  [
    "partial roster",
    { pinned: ok({ shortcuts: [{ chat_id: "oc_group", chat_mode: "group" }], has_more: true }) },
    false,
  ],
] as const)(
  "only omits a group when its mentions and the roster are complete (%s)",
  async (_case, responses, omitted) => {
    const facts = await fetchWith(responses, ["oc_group"]);
    expect(facts.skippedChatIds).toEqual(omitted ? ["oc_group"] : []);
    expect(facts.messages.map((m) => m.id)).toContain("om_mention");
    expect(facts.messages.some((m) => m.id === "om_other")).toBe(!omitted);
  },
);

effectIt.effect(
  "shares a simultaneous extraction and report, backfills each source, and preserves live coverage for historical reports",
  () =>
    Effect.gen(function* () {
      vi.setSystemTime(Date.parse("2026-01-03T10:30:37+00:00"));
      onTestFinished(() => {
        vi.useRealTimers();
      });
      using _events = vi.spyOn(Mac, "events").mockResolvedValue({ status: "ok", value: [] });
      using _connected = vi.spyOn(Mac, "connected").mockResolvedValue(false);
      const paths = yield* Today.files;
      const windows: string[][][] = [];
      const row = (id: string, at: string) => ({
        ...ordinary,
        message_id: id,
        create_time: "2026-01-02T" + at + "+00:00",
      });
      const rows = [
        row("prefix", "07:00:58"),
        row("left", "08:13:01"),
        row("body", "09:05:00"),
        row("tail", "10:59:59"),
        row("end", "11:00:02"),
      ];
      let limited = false;
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, opt) => {
        const match = opt.input!.match(/fetch.py '([^']+)' '([^']+)'/);
        if (!match)
          return {
            code: 0,
            stdout: JSON.stringify({
              result: opt.input!.includes("给用户写今天的工作洞察") ? '{"lead":"报告"}' : "[]",
            }),
            stderr: "",
            timedOut: false,
          };
        const dir = opt.cwd!;
        await fixtures(dir, {
          chat: ok({ messages: rows }),
          at_me: ok({ messages: [] }),
          p2p: ok({ messages: [], has_more: limited }),
        });
        await run("python3", [NodePath.join(dir, "fetch.py"), match[1]!, match[2]!], {
          cwd: dir,
          env: { ...process.env, PATH: dir + NodePath.delimiter + process.env.PATH },
        });
        const log = await NodeFSP.readFile(NodePath.join(dir, "calls.jsonl"), "utf8");
        windows.push(
          log
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[]),
        );
        return { code: 0, stdout: '{"result":"done"}', stderr: "", timedOut: false };
      });
      yield* Effect.all([Today.extract(), Insight.writeReport("2026-01-03")], {
        concurrency: "unbounded",
      });
      expect(windows).toHaveLength(1);
      expect((yield* Today.readStore()).lastRun?.messages).toBe(5);
      expect((yield* Insight.insights("2026-01-03")).report?.read.messages).toBe(5);
      const file = NodePath.join(paths.dir, "messages.json");
      yield* Today.writeText(file, "{");
      const at = (time: string) => "2026-01-02T" + time + "+00:00";
      const read = (a: string, b: string, skip: readonly string[] = []) =>
        Today.fetchFacts(paths.work, at(a), at(b), undefined, skip);
      const ids = (f: Facts) => f.messages.map((m) => m.id);
      const ranges = () =>
        windows
          .at(-1)!
          .filter((c) => c.includes("--start"))
          .map((c) => [
            c.includes("--chat-id") ? "chat" : c.includes("--is-at-me") ? "at_me" : "p2p",
            Date.parse(c[c.indexOf("--start") + 1]!),
            Date.parse(c[c.indexOf("--end") + 1]!),
          ]);
      const range = (source: string, a: string, b: string) => [
        source,
        Date.parse(at(a)),
        Date.parse(at(b)),
      ];
      const { goalsId, now } = yield* Today.groupPlan("重点 A");
      yield* Today.modifyStore((s) => ({
        ...s,
        groupDecisions: {
          oc_group: {
            kind: "skipWork",
            name: "组",
            reason: "无关",
            goalsId: goalsId!,
            judgedAt: now,
            windowEnd: at("10:00:15"),
          },
        },
      }));
      limited = true;
      const first = yield* read("08:13:45", "10:00:15", (yield* Today.groupPlan("重点 A")).skip);
      expect(first.skippedChatIds).toEqual(["oc_group"]);
      expect(first.gaps.map((g) => g.scope)).toEqual(["p2p"]);
      limited = false;
      const reconsidered = yield* read(
        "08:13:45",
        "10:00:15",
        (yield* Today.groupPlan("重点 B")).skip,
      );
      expect(ids(reconsidered)).toEqual(["left", "body"]);
      expect(ranges()).toEqual(["p2p", "chat"].map((k) => range(k, "08:13:00", "10:00:00")));
      const next = yield* read("08:13:45", "11:00:25");
      expect(ranges()).toEqual(
        ["at_me", "p2p", "chat"].map((k) => range(k, "09:50:00", "11:00:00")),
      );
      expect(ids(next)).toEqual(["left", "body", "tail"]);
      expect(next.gaps).toEqual([]);
      const extended = yield* read("07:00:51", "11:00:25");
      expect(ranges()).toEqual(
        ["at_me", "p2p", "chat"].map((k) => range(k, "07:00:00", "08:13:00")),
      );
      expect(ids(extended)).toEqual(["prefix", "left", "body", "tail"]);
      const cached = yield* Today.readText(file);
      vi.setSystemTime(Date.parse("2026-02-01T10:00:00Z"));
      const direct = yield* read("07:00:51", "11:00:25");
      expect(ids(direct)).toEqual(ids(extended));
      expect(direct.gaps).toEqual(extended.gaps);
      yield* Insight.writeReport("2026-01-02");
      expect((yield* Insight.insights("2026-01-02")).report?.date).toBe("2026-01-02");
      expect(yield* Today.readText(file)).toBe(cached);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Settings.layerTest({}),
          Config.layerTest(".", { prefix: "today-incremental-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    ),
);
