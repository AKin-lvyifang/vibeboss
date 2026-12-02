// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off -- points HOME at a scratch folder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { estimateTextTokens } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";

import {
  codexDisabledSkills,
  listCapabilities,
  mergeEntries,
  moveEntry,
  recordMcpToolCounts,
  setCapability,
  setCodexSkillEnabled,
  setTomlTableEnabled,
  skillSummary,
  tomlTableEnabled,
  tomlTableNames,
  withMcpDisabled,
  withPluginsEnabled,
  withSkillOverride,
} from "./VibeBossCapabilities.ts";

it("counts CJK characters as a token each and other text as a quarter", () => {
  assert.strictEqual(estimateTextTokens("写文档"), 3);
  assert.strictEqual(estimateTextTokens("abcdefgh"), 2);
});

it("keeps only the name and description a skill leaves in context, folded lines included", () => {
  const text = [
    "---",
    "name: write-a-prd",
    "description: >",
    "  整理 PRD",
    "  第二行",
    "license: MIT",
    "---",
    "# 正文不算",
  ].join("\n");
  assert.strictEqual(skillSummary(text), "name: write-a-prd\ndescription: >\n  整理 PRD\n  第二行");
  assert.strictEqual(skillSummary("# no frontmatter"), null);
});

const codexConfig = [
  'model = "gpt"',
  "",
  "[mcp_servers.lark]",
  'url = "https://example.com"',
  "",
  "[mcp_servers.chatcut]",
  'command = "chatcut"',
  "enabled = false",
  "",
  "[mcp_servers.chatcut.env]",
  'KEY = "x"',
  "",
  '[plugins."pdf@openai"]',
  "enabled = true",
  "",
].join("\n");

it("reads Codex tables, ignoring sub-tables, and treats a missing enabled as on", () => {
  assert.deepStrictEqual(tomlTableNames(codexConfig, "mcp_servers"), ["lark", "chatcut"]);
  assert.deepStrictEqual(tomlTableNames(codexConfig, "plugins"), ["pdf@openai"]);
  assert.isTrue(tomlTableEnabled(codexConfig, "mcp_servers", "lark"));
  assert.isFalse(tomlTableEnabled(codexConfig, "mcp_servers", "chatcut"));
});

it("flips a Codex table's enabled line in place and leaves the rest alone", () => {
  const off = setTomlTableEnabled(codexConfig, "mcp_servers", ["lark"], false);
  assert.isFalse(tomlTableEnabled(off, "mcp_servers", "lark"));
  assert.include(off, '[mcp_servers.lark]\nenabled = false\nurl = "https://example.com"');
  const on = setTomlTableEnabled(off, "mcp_servers", ["chatcut", "lark"], true);
  assert.isTrue(tomlTableEnabled(on, "mcp_servers", "chatcut"));
  assert.isTrue(tomlTableEnabled(on, "mcp_servers", "lark"));
  assert.include(on, '[mcp_servers.chatcut.env]\nKEY = "x"');
  assert.strictEqual(on.match(/enabled =/g)?.length, 3);
});

it("turns a Codex skill off with a name rule and back on by removing it", () => {
  const off = setCodexSkillEnabled(codexConfig, "pdf", false);
  assert.deepStrictEqual([...codexDisabledSkills(off)], ["pdf"]);
  const twice = setCodexSkillEnabled(off, "pdf", false);
  assert.strictEqual(twice.match(/\[\[skills\.config\]\]/g)?.length, 1);
  const on = setCodexSkillEnabled(twice, "pdf", true);
  assert.deepStrictEqual([...codexDisabledSkills(on)], []);
  assert.notInclude(on, "skills.config");
  assert.include(on, '[plugins."pdf@openai"]\nenabled = true');
});

it("writes Claude skill overrides and drops the key once nothing is off", () => {
  const off = withSkillOverride({ theme: "dark" }, "pdf", false);
  assert.deepStrictEqual(off, { theme: "dark", skillOverrides: { pdf: "off" } });
  assert.deepStrictEqual(withSkillOverride(off, "pdf", true), { theme: "dark" });
});

it("sets every marketplace copy of a Claude plugin", () => {
  assert.deepStrictEqual(withPluginsEnabled({}, ["hud@a", "hud@b"], false), {
    enabledPlugins: { "hud@a": false, "hud@b": false },
  });
});

it("parks a Claude MCP server and restores it unchanged", () => {
  const active = { mcpServers: { figma: { type: "http", url: "u" } }, other: 1 };
  const [left, parked] = moveEntry(active, {}, "mcpServers", "figma");
  assert.deepStrictEqual(left, { mcpServers: {}, other: 1 });
  const [, restored] = moveEntry(parked, left, "mcpServers", "figma");
  assert.deepStrictEqual(restored, active);
  assert.strictEqual(moveEntry(active, {}, "mcpServers", "missing")[0], active);
});

it("marks an Antigravity MCP server disabled and clears the mark", () => {
  const config = { mcpServers: { lark: { command: "x" } } };
  const off = withMcpDisabled(config, "lark", false);
  assert.deepStrictEqual(off, { mcpServers: { lark: { command: "x", disabled: true } } });
  assert.deepStrictEqual(withMcpDisabled(off, "lark", true), config);
});

it("merges agents' copies by name and flags differing contents", () => {
  const install = (kind: "claude" | "codex", enabled = true) => ({
    kind,
    enabled,
    tokens: 10,
    editable: true,
  });
  const result = mergeEntries([
    { section: "skills", name: "pdf", install: install("codex"), content: "a" },
    { section: "skills", name: "pdf", install: install("claude", false), content: "b" },
    { section: "mcpServers", name: "lark", install: install("claude") },
  ]);
  assert.deepStrictEqual(result.skills[0]?.kinds, ["claude", "codex"]);
  assert.isTrue(result.skills[0]?.differs);
  assert.isFalse(result.skills[0]?.installs[0]?.enabled);
  assert.isFalse(result.mcpServers[0]?.differs);
});

const withHome = <A, E>(
  effect: Effect.Effect<A, E, ServerConfig.ServerConfig | NodeServices.NodeServices>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.HOME;
      const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vb-cap-home-"));
      process.env.HOME = home;
      return { previous, home };
    }),
    ({ home }) =>
      Effect.sync(() => {
        const write = (file: string, text: string) => {
          NodeFS.mkdirSync(NodePath.dirname(NodePath.join(home, file)), { recursive: true });
          NodeFS.writeFileSync(NodePath.join(home, file), text);
        };
        write(".claude/skills/pdf/SKILL.md", "---\nname: pdf\ndescription: 读 PDF\n---\n正文");
        write(".claude.json", JSON.stringify({ mcpServers: { figma: { url: "u" } }, keep: 1 }));
        write(".codex/config.toml", '[mcp_servers.lark]\nurl = "u"\n');
      }).pipe(
        Effect.andThen(effect),
        Effect.map((result) => ({ result, home })),
      ),
    ({ previous }) =>
      Effect.sync(() => {
        process.env.HOME = previous;
      }),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ServerConfig.layerTest(process.cwd(), { prefix: "vb-cap-state-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );

it.effect("turns items off and on in each agent's own config files", () =>
  Effect.gen(function* () {
    const { result, home } = yield* withHome(
      Effect.gen(function* () {
        const base = yield* listCapabilities();
        yield* setCapability({ section: "skills", name: "pdf", kind: "claude", enabled: false });
        yield* setCapability({
          section: "mcpServers",
          name: "figma",
          kind: "claude",
          enabled: false,
        });
        const off = yield* setCapability({
          section: "mcpServers",
          name: "lark",
          kind: "codex",
          enabled: false,
        });
        yield* setCapability({
          section: "mcpServers",
          name: "figma",
          kind: "claude",
          enabled: true,
        });
        return { base, off };
      }),
    );
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(home, file), "utf8");
    assert.strictEqual(result.base.skills[0]?.installs[0]?.tokens, 8);
    assert.isFalse(result.off.skills[0]?.installs[0]?.enabled);
    assert.isFalse(
      result.off.mcpServers.find((item) => item.name === "figma")?.installs[0]?.enabled,
    );
    assert.isFalse(
      result.off.mcpServers.find((item) => item.name === "lark")?.installs[0]?.enabled,
    );
    assert.deepStrictEqual(JSON.parse(read(".claude/settings.json")), {
      skillOverrides: { pdf: "off" },
    });
    assert.deepStrictEqual(JSON.parse(read(".claude.json")), {
      mcpServers: { figma: { url: "u" } },
      keep: 1,
    });
    assert.include(read(".codex/config.toml"), "[mcp_servers.lark]\nenabled = false");
  }),
);

it.effect(
  "estimates each agent's own MCP tools and confines Antigravity to regular tool files",
  () =>
    withHome(
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const cache = NodePath.join(stateDir, "vibeboss");
        NodeFS.mkdirSync(cache, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(cache, "mcp-tools.json"),
          JSON.stringify({ codex: { lark: 4 }, claude: { figma: 1 } }),
        );
        const gemini = NodePath.join(NodeOS.homedir(), ".gemini");
        const root = NodePath.join(gemini, "antigravity-cli", "mcp");
        const servers = {
          lark: {},
          filtered: { enabledTools: ["a", "b"], disabledTools: ["b"] },
          none: { disabledTools: ["a", "b", "c"] },
          missing: {},
          instructions: {},
          "../outside": {},
          alias: {},
        };
        for (const name of ["lark", "filtered", "none", "../outside", "instructions"]) {
          const dir = NodePath.join(root, name);
          NodeFS.mkdirSync(NodePath.join(dir, "nested.json"), { recursive: true });
          NodeFS.writeFileSync(NodePath.join(dir, "instructions.md"), "");
          if (name === "instructions") continue;
          for (const tool of ["a", "b", "c"])
            NodeFS.writeFileSync(NodePath.join(dir, tool + ".json"), "{}");
          NodeFS.symlinkSync("a.json", NodePath.join(dir, "link.json"));
        }
        NodeFS.symlinkSync("../outside", NodePath.join(root, "alias"));
        NodeFS.mkdirSync(NodePath.join(gemini, "config"), { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(gemini, "config", "mcp_config.json"),
          JSON.stringify({ mcpServers: servers }),
        );
        const { mcpServers } = yield* listCapabilities();
        const tokens = (name: string, kind: string) =>
          mcpServers
            .find((row) => row.name === name)
            ?.installs.find((install) => install.kind === kind)?.tokens;
        assert.equal(tokens("lark", "codex"), 800);
        assert.equal(tokens("figma", "claude"), 200);
        assert.equal(tokens("lark", "agy"), 600);
        assert.equal(tokens("filtered", "agy"), 200);
        assert.equal(tokens("none", "agy"), 0);
        for (const name of ["missing", "instructions", "../outside", "alias"])
          assert.isNull(tokens(name, "agy"));
      }),
    ),
);

it.effect("merges concurrent counts on disk and retries the same counts after a failed write", () =>
  withHome(
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const cache = NodePath.join(stateDir, "vibeboss");
      const file = NodePath.join(cache, "mcp-tools.json");
      NodeFS.mkdirSync(cache, { recursive: true });
      NodeFS.mkdirSync(file);
      const write = recordMcpToolCounts(stateDir, "codex", { calendar: 3 });
      assert.isTrue(yield* Effect.isFailure(write));
      NodeFS.rmdirSync(file);
      yield* write;
      assert.deepEqual(JSON.parse(NodeFS.readFileSync(file, "utf8")), { codex: { calendar: 3 } });
      yield* Effect.all(
        [
          recordMcpToolCounts(stateDir, "codex", { mail: 2 }),
          recordMcpToolCounts(stateDir, "claude", { mail: 1 }),
        ],
        { concurrency: "unbounded" },
      );
      assert.deepEqual(JSON.parse(NodeFS.readFileSync(file, "utf8")), {
        codex: { calendar: 3, mail: 2 },
        claude: { mail: 1 },
      });
    }),
  ),
);
