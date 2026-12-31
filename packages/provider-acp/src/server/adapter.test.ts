import { superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
import { superAgentSpawn } from "./AcpSessionRuntime.ts";
import { describe, expect, it } from "vite-plus/test";

import { McpServerName } from "@t3tools/contracts/agentTools";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { acpMcpContext, acpUnnamedTextEndsInsideCode } from "./adapter.ts";

describe("acpMcpContext", () => {
  const endpoint = "http://127.0.0.1:3773/mcp";
  const self = { command: "/usr/bin/t3", entrypoint: undefined };
  const session = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
    providerSessionId: "session",
    providerInstanceId: ProviderInstanceId.make("fx"),
    endpoint,
    authorizationHeader: "Bearer session",
    browserToolsAvailable: false,
    tools: {
      servers: [
        {
          name: McpServerName.make("notes"),
          transport: {
            type: "http",
            url: `${endpoint}/up/notes`,
            headers: [{ name: "Authorization", value: "Bearer session", sensitive: true }],
          },
        },
        {
          name: McpServerName.make("local"),
          transport: {
            type: "stdio",
            command: "local-mcp",
            args: ["--stdio"],
            env: [{ name: "LOCAL_FLAG", value: "1", sensitive: false }],
          },
        },
      ],
      disabledSkills: [],
      fingerprint: "",
    },
  } as const;

  it("reaches gateway-routed servers over the stdio bridge when the agent takes no HTTP", () => {
    const context = acpMcpContext(session, self, true, undefined, undefined);
    const bridged = context.servers.find((server) => server.name === "notes");
    expect(bridged).toMatchObject({
      command: "/usr/bin/t3",
      env: expect.arrayContaining([
        { name: "T3_ACP_MCP_ENDPOINT", value: `${endpoint}/up/notes` },
        { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer session" },
      ]),
    });
    // An agent that takes HTTP gets the gateway address directly.
    expect(context.httpServers.find((server) => server.name === "notes")).toMatchObject({
      type: "http",
      url: `${endpoint}/up/notes`,
    });
  });

  it("passes Windows SystemRoot only to the built-in and gateway stdio bridges", () => {
    const build = (platform: NodeJS.Platform, environment: NodeJS.ProcessEnv) =>
      acpMcpContext(session, self, true, "proxy", undefined, undefined, { platform, environment });
    const host = { sYsTeMrOoT: "D:\\WinOS", OTHER: "host-only" };
    const baseline = acpMcpContext(session, self, true, "proxy", undefined);
    const windows = build("win32", host);
    const root = { name: "SystemRoot", value: host.sYsTeMrOoT };
    expect(windows.servers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "t3-code", env: expect.arrayContaining([root]) }),
        expect.objectContaining({ name: "notes", env: expect.arrayContaining([root]) }),
      ]),
    );
    expect(windows.servers.find((server) => server.name === "local")).toEqual({
      name: "local",
      command: "local-mcp",
      args: ["--stdio"],
      env: [{ name: "LOCAL_FLAG", value: "1" }],
    });
    expect(build("win32", {})).toEqual(baseline);
    expect(build("win32", { SystemRoot: "  " })).toEqual(baseline);
    expect(build("darwin", host)).toEqual(baseline);
    expect(build("linux", host)).toEqual(baseline);
  });
});

describe("acpUnnamedTextEndsInsideCode", () => {
  it("treats closed code and plain text as safe to split", () => {
    expect(acpUnnamedTextEndsInsideCode("Let me check `config.json`.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Use \\`escaped\\` ticks.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho ok\n```\n")).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Checking")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("")).toBe(false);
  });
});

it("isolates the cxb memory flag to the Super Agent process", () => {
  const spawn = { command: "/bin/cxb", args: ["acp"] };
  expect(superAgentSpawn(spawn, superAgentThreadId).args).toEqual(["acp", "--no-memory"]);
  expect(superAgentSpawn(spawn, "ordinary")).toBe(spawn);
  expect(
    superAgentSpawn({ command: "node", args: ["C:/bin/cxb.cjs", "acp"] }, superAgentThreadId).args,
  ).toContain("--no-memory");
  expect(superAgentSpawn({ command: "other", args: ["acp"] }, superAgentThreadId).args).toEqual([
    "acp",
  ]);
});
