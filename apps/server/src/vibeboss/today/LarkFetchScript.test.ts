// @effect-diagnostics nodeBuiltinImport:off - execute the shipped Python script with an isolated CLI.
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
import * as Agent from "./LarkAgent.ts";
import * as Today from "./Today.ts";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { LARK_FETCH_SCRIPT } from "./LarkFetchScript.ts";
import type { Facts } from "./TodayLogic.ts";

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const fakeLark = `#!/usr/bin/env python3
import json, sys
args = sys.argv
if "auth" in args:
    print("{}")
    sys.exit(0)
scope = ("pinned" if "+feed-shortcut-list" in args else "chat" if "+chat-messages-list" in args
         else "at_me" if "--is-at-me" in args else "p2p")
with open("responses.json") as f:
    code, stdout, stderr = json.load(f)[scope]
print(stdout)
print(stderr, file=sys.stderr)
sys.exit(code)
`;
const ok = (data: unknown) => [0, JSON.stringify({ ok: true, data }), ""];
const mention = {
  message_id: "om_mention",
  chat_id: "oc_group",
  content: "@我 请确认",
  sender: { sender_type: "user" },
};
const ordinary = { ...mention, message_id: "om_other", content: "闲聊" };

async function fetchWith(responses: Record<string, unknown>) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "today-lark-fetch-"));
  onTestFinished(() => NodeFSP.rm(dir, { recursive: true, force: true }));
  await NodeFSP.writeFile(NodePath.join(dir, "lark-cli"), fakeLark, { mode: 0o700 });
  await NodeFSP.writeFile(NodePath.join(dir, "fetch.py"), LARK_FETCH_SCRIPT);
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
  await run("python3", [NodePath.join(dir, "fetch.py"), "start", "end"], {
    cwd: dir,
    env: { ...process.env, PATH: dir + NodePath.delimiter + process.env.PATH },
  });
  return JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "facts.json"), "utf8")) as Facts;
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
      expect(prompts[0]).toContain("[om_mention]");
      expect(prompts[0]).toContain("[om_other]");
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
