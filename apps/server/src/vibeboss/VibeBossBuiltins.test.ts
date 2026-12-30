// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- points HOME at a scratch folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import { vi } from "vite-plus/test";
import { listCapabilities } from "./VibeBossCapabilities.ts";

import * as ServerConfig from "../config.ts";
import builtinSkillFiles from "./builtinSkills.json" with { type: "json" };
import { bundleVersion, installBuiltin, listBuiltins } from "./VibeBossBuiltins.ts";

const inHome = <A, E>(
  files: Record<string, string>,
  effect: Effect.Effect<A, E, ServerConfig.ServerConfig | NodeServices.NodeServices>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.HOME;
      const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vb-builtin-home-"));
      for (const [file, text] of Object.entries(files)) {
        NodeFS.mkdirSync(NodePath.dirname(NodePath.join(home, file)), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(home, file), text);
      }
      process.env.HOME = home;
      return { previous, home };
    }),
    ({ home }) => effect.pipe(Effect.map((result) => ({ result, home }))),
    ({ previous }) =>
      Effect.sync(() => {
        process.env.HOME = previous;
      }),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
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
  assert.notInclude(Object.keys(builtinSkillFiles), "write-a-prd");
  assert.include(Object.keys(builtinSkillFiles), "video-director");
  assert.notInclude(Object.keys(builtinSkillFiles["human-doc-writing"]), "user/preferences.md");
});

it.effect(
  "installs a bundled skill, leaves the user's same-named skill alone, and flags updates",
  () =>
    Effect.gen(function* () {
      const { result, home } = yield* inHome(
        { ".agents/skills/video-script/SKILL.md": "mine" },
        Effect.gen(function* () {
          const before = yield* listBuiltins();
          yield* installBuiltin({ ids: ["video-script", "human-doc-writing"], kind: "codex" });
          const after = yield* installBuiltin({ ids: ["video-script"], kind: "claude" });
          NodeFS.writeFileSync(
            NodePath.join(
              process.env.HOME ?? "",
              ".claude/skills/video-script/.vibeboss-builtin.json",
            ),
            JSON.stringify({ id: "video-script", version: "old" }),
          );
          const stale = yield* listBuiltins();
          return { before, after, stale };
        }),
      );
      assert.strictEqual(stateOf(result.before, "video-script", "codex"), "own");
      assert.strictEqual(stateOf(result.before, "video-script", "claude"), "missing");
      assert.strictEqual(stateOf(result.after, "video-script", "claude"), "installed");
      assert.strictEqual(stateOf(result.after, "human-doc-writing", "codex"), "installed");
      const read = (file: string) => NodeFS.readFileSync(NodePath.join(home, file), "utf8");
      assert.strictEqual(read(".agents/skills/video-script/SKILL.md"), "mine");
      assert.strictEqual(
        read(".claude/skills/video-script/SKILL.md"),
        builtinSkillFiles["video-script"]["SKILL.md"],
      );
      assert.isTrue(
        NodeFS.existsSync(NodePath.join(home, ".agents/skills/human-doc-writing/user")),
      );
      assert.strictEqual(stateOf(result.stale, "video-script", "claude"), "outdated");
      assert.notStrictEqual(bundleVersion(builtinSkillFiles["video-script"]), "old");
    }),
);

it.live("lists and installs the Lark pack before, during and after the meeting skill merge", () =>
  Effect.gen(function* () {
    const common = [
      "lark-shared",
      "lark-im",
      "lark-doc",
      "lark-calendar",
      "lark-task",
      "lark-wiki",
      "lark-sheets",
      "lark-base",
      "lark-drive",
      "lark-mail",
    ];
    const legacy = [...common, "lark-vc", "lark-minutes"];
    const current = [...common, "lark-meeting"];
    for (const [available, expected] of [
      [legacy, legacy],
      [[...legacy, "lark-meeting"], current],
      [current, current],
    ] as const) {
      yield* inHome(
        {
          "lark-cli.cmd": '@node "%~dp0lark-cli" %*',
          "lark-cli": `#!/usr/bin/env node
if (!process.env.HOME?.includes("vb-builtin-home-")) process.exit(1);
const [, , , action, path] = process.argv;
const names = ${JSON.stringify([...available, "lark-approval"])};
if (!path) console.log(JSON.stringify({ skills: names.map(name => ({ name, version: String(names.length) })) }));
else if (action === "list") console.log(JSON.stringify({ entries: [{ path: path + "/SKILL.md", is_dir: false }] }));
else console.log(path);
`,
        },
        Effect.gen(function* () {
          const home = process.env.HOME!;
          vi.stubEnv("USERPROFILE", home);
          vi.stubEnv("PATH", `${home}${NodePath.delimiter}${process.env.PATH}`);
          NodeFS.chmodSync(NodePath.join(home, "lark-cli"), 0o755);
          const before = yield* listBuiltins();
          assert.isTrue(before.larkCli);
          const ids = before.items
            .filter((item) => item.needs === "lark-cli")
            .map((item) => item.id);
          assert.deepStrictEqual(ids, expected);
          const after = yield* installBuiltin({ kind: "agy", ids });
          for (const id of ids) assert.strictEqual(stateOf(after, id, "agy"), "installed");
        }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs()))),
      );
    }
  }),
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
      assert.equal(stateOf(builtins, "video-script", "claude"), "own");
      assert.deepEqual(
        capabilities.skills.map((skill) => skill.name),
        ["video-script"],
      );
      for (const paths of [builtinReads, builtinStats, reads, stats]) {
        assert.lengthOf(paths, new Set(paths).size);
      }
    }),
  ),
);
