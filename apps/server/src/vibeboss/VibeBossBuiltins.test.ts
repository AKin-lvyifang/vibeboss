// oxlint-disable effecttsgo/node-builtin-import -- points HOME at a scratch folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import { vi } from "vite-plus/test";
import { listCapabilities } from "./VibeBossCapabilities.ts";

import * as ServerConfig from "../config.ts";
import builtinSkillFiles from "./builtinSkills.json" with { type: "json" };
import { installBuiltin, listBuiltins } from "./VibeBossBuiltins.ts";

const inHome = <A, E>(
  files: Record<string, string>,
  effect: Effect.Effect<A, E, ServerConfig.ServerConfig | NodeServices.NodeServices>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vb-builtin-home-"));
      for (const [file, text] of Object.entries(files)) {
        NodeFS.mkdirSync(NodePath.dirname(NodePath.join(home, file)), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(home, file), text);
      }
      vi.stubEnv("HOME", home);
      vi.stubEnv("USERPROFILE", home);
      vi.stubEnv("CODEX_HOME", NodePath.join(home, ".codex"));
      vi.stubEnv("CLAUDE_CONFIG_DIR", NodePath.join(home, ".claude"));
      return { home };
    }),
    ({ home }) => effect.pipe(Effect.map((result) => ({ result, home }))),
    () =>
      Effect.sync(() => {
        vi.unstubAllEnvs();
      }),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ConfigProvider.layer(ConfigProvider.fromUnknown({})),
        ServerConfig.layerTest(process.cwd(), { prefix: "vb-builtin-state-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );

const stateOf = (
  list: Effect.Success<ReturnType<typeof listBuiltins>>,
  id: string,
  kind: "claude" | "codex" | "agy",
) => list.items.find((item) => item.id === id)?.installs.find((i) => i.kind === kind)?.state;

it("ships the packed skills exactly as resources/builtin-skills has them", () => {
  const script = NodePath.join(import.meta.dirname, "../../scripts/vibeboss-builtin-skills.ts");
  NodeChildProcess.execFileSync(process.execPath, [script, "--check"]);
  assert.deepEqual(Object.keys(builtinSkillFiles), [
    "vibeboss-create-plugin",
    "vibeboss-create-skill",
  ]);
});
it.effect("does not write old skill requests from cached clients", () =>
  inHome(
    {},
    Effect.gen(function* () {
      const result = yield* Effect.flip(installBuiltin({ ids: ["video-script"], kind: "codex" }));
      assert.include(result.detail, "请更新 VibeBoss");
      assert.isFalse((yield* listBuiltins()).larkCli);
    }),
  ),
);

it.effect("adds the Lark MCP server with the user's address and skips one already set up", () =>
  Effect.gen(function* () {
    const { result, home } = yield* inHome(
      { ".claude.json": JSON.stringify({ mcpServers: { feishu: { url: "x" } } }) },
      Effect.gen(function* () {
        const failed = yield* installBuiltin({ ids: ["lark-mcp"], kind: "codex" }).pipe(
          Effect.flip,
        );
        const after = yield* installBuiltin({
          ids: ["lark-mcp"],
          kind: "codex",
          mcpUrl: " https://mcp.example.com/abc ",
        });
        yield* installBuiltin({ ids: ["lark-mcp"], kind: "claude", mcpUrl: "https://e.com" });
        return { failed, after };
      }),
    );
    assert.include(result.failed.detail, "MCP 地址");
    assert.strictEqual(stateOf(result.after, "lark-mcp", "codex"), "installed");
    assert.strictEqual(stateOf(result.after, "lark-mcp", "claude"), "own");
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(home, file), "utf8");
    assert.include(
      read(".codex/config.toml"),
      '[mcp_servers.lark-mcp]\nurl = "https://mcp.example.com/abc"',
    );
    assert.deepStrictEqual(JSON.parse(read(".claude.json")), {
      mcpServers: { feishu: { url: "x" } },
    });
  }),
);

it.effect("scans each skills directory once per list, including shared plugin paths", () =>
  inHome(
    {
      ".claude/skills/hollow/__pycache__/example": "cache",
      "source/SKILL.md": "linked skill",
      ".claude/skills/plain-file": "ignore",
      ".claude/plugins/installed_plugins.json": "{}",
    },
    Effect.gen(function* () {
      const home = NodeOS.homedir();
      const claude = NodePath.join(home, ".claude");
      NodeFS.symlinkSync(
        NodePath.join(home, "source"),
        NodePath.join(claude, "skills/video-script"),
        "junction",
      );
      NodeFS.writeFileSync(
        NodePath.join(claude, "plugins/installed_plugins.json"),
        JSON.stringify({ plugins: { plugin: [{ installPath: claude }] } }),
      );
      const fs = yield* FileSystem.FileSystem;
      const reads: string[] = [];
      const stats: string[] = [];
      const counted = FileSystem.make({
        ...fs,
        readDirectory: (dir, options) => {
          reads.push(dir);
          return fs.readDirectory(dir, options);
        },
        stat: (path) => {
          stats.push(path);
          return fs.stat(path);
        },
      });
      const builtins = yield* listBuiltins().pipe(
        Effect.provideService(FileSystem.FileSystem, counted),
      );
      const builtinReads = reads.splice(0);
      const builtinStats = stats.splice(0);
      const capabilities = yield* listCapabilities().pipe(
        Effect.provideService(FileSystem.FileSystem, counted),
      );
      assert.isUndefined(stateOf(builtins, "video-script", "claude"));
      assert.deepEqual(
        capabilities.skills.map((skill) => skill.name),
        ["vibeboss-create-skill", "vibeboss-create-plugin", "video-script"],
      );
      for (const paths of [builtinReads, builtinStats, reads, stats]) {
        assert.lengthOf(paths, new Set(paths).size);
      }
    }),
  ),
);
