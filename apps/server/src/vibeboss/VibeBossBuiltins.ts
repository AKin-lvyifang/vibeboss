import {
  type VibeBossAgentKind,
  type VibeBossBuiltins,
  VibeBossError,
  type VibeBossInstallBuiltinInput,
} from "@t3tools/contracts/vibeboss";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  homes,
  type Homes,
  readJson,
  readJsonStrict,
  readText,
  tomlTableNames,
  writeJson,
  writeWithBackup,
} from "./VibeBossCapabilities.ts";

const KINDS = ["claude", "codex", "agy"] as const satisfies ReadonlyArray<VibeBossAgentKind>;

const LARK_MCP = "lark-mcp";

const fail = (detail: string) => (cause?: unknown) => new VibeBossError({ detail, cause });
const isVibeBossError = Schema.is(VibeBossError);

const tomlString = (value: string) => JSON.stringify(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A Lark MCP server already set up under any name counts as the user's own. */
const larkMcpState = Effect.fn("VibeBossBuiltins.larkMcpState")(function* (
  h: Homes,
  kind: VibeBossAgentKind,
) {
  const serverKeys = (json: Record<string, unknown>) =>
    Object.keys(isRecord(json.mcpServers) ? json.mcpServers : {});
  const names =
    kind === "codex"
      ? tomlTableNames(
          Option.getOrElse(yield* readText(h.codexConfig), () => ""),
          "mcp_servers",
        )
      : serverKeys(yield* readJson(kind === "claude" ? h.claudeJson : h.agyMcp));
  if (names.includes(LARK_MCP)) return "installed" as const;
  return names.some((name) => /lark|feishu/i.test(name)) ? ("own" as const) : ("missing" as const);
});

export const listBuiltins = Effect.fn("VibeBossBuiltins.list")(function* () {
  const h = yield* homes;
  const installs = yield* Effect.forEach(KINDS, (kind) =>
    larkMcpState(h, kind).pipe(Effect.map((state) => ({ kind, state }))),
  );
  const result: VibeBossBuiltins = {
    larkCli: false,
    items: [
      {
        id: LARK_MCP,
        section: "mcpServers",
        description: "",
        recommended: false,
        needs: "mcp-url",
        installs,
      },
    ],
  };
  return result;
});

const installLarkMcp = Effect.fn("VibeBossBuiltins.installLarkMcp")(function* (
  h: Homes,
  kind: VibeBossAgentKind,
  url: string | undefined,
) {
  if ((yield* larkMcpState(h, kind)) !== "missing") return;
  if (url === undefined || !/^https:\/\/\S+$/.test(url.trim())) {
    return yield* fail("请粘贴飞书生成的 MCP 地址（https 开头）")();
  }
  const address = url.trim();
  if (kind === "claude") {
    const config = yield* readJsonStrict(h.claudeJson);
    const servers = isRecord(config.mcpServers) ? config.mcpServers : {};
    yield* writeJson(h, h.claudeJson, {
      ...config,
      mcpServers: { ...servers, [LARK_MCP]: { type: "http", url: address } },
    });
  } else if (kind === "codex") {
    const text = Option.getOrElse(yield* readText(h.codexConfig), () => "").replace(/\n+$/, "");
    yield* writeWithBackup(
      h,
      h.codexConfig,
      `${text}\n\n[mcp_servers.${LARK_MCP}]\nurl = ${tomlString(address)}\n`,
    );
  } else {
    const config = yield* readJsonStrict(h.agyMcp);
    const servers = isRecord(config.mcpServers) ? config.mcpServers : {};
    yield* writeJson(h, h.agyMcp, {
      ...config,
      mcpServers: { ...servers, [LARK_MCP]: { serverUrl: address } },
    });
  }
});

/** Installs built-ins into one agent; never touches a same-named item the user set up. */
export const installBuiltin = Effect.fn("VibeBossBuiltins.install")(function* (
  input: VibeBossInstallBuiltinInput,
) {
  if (!input.ids.length) return yield* listBuiltins();
  if (input.ids.some((id) => id !== LARK_MCP))
    return yield* fail("请更新 VibeBoss 后在开发者社区安装技能")();
  const h = yield* homes;
  if (h.previewOnly) return yield* fail("开发模式不改智能体的真实配置")();
  yield* installLarkMcp(h, input.kind, input.mcpUrl).pipe(
    Effect.mapError((cause) => (isVibeBossError(cause) ? cause : fail("安装内置项失败")(cause))),
  );
  return yield* listBuiltins();
});
