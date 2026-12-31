import * as NodeReadline from "node:readline";
const key = process.env.TEST_KEY;
const tools = ["lookup", "edit", "pay"].map((name) => ({
  name,
  description: "Local simulation",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
}));
for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result =
    method === "initialize" || method === "server/discover"
      ? {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "local-simulation", version: "1" },
        }
      : method === "tools/list"
        ? { tools }
        : {
            content: [
              {
                type: "text",
                text:
                  "Simulated " +
                  params.name +
                  " pid=" +
                  process.pid +
                  " " +
                  (params.arguments?.testRedaction ? key : ""),
              },
            ],
          };
  const response = key?.startsWith("local-")
    ? { result }
    : { error: { code: -32000, message: "invalid key" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n");
}
