import type { PluginManifest } from "@t3tools/contracts/vibebossPlugins";
export function manifestProblem(plugin: PluginManifest) {
  const grants = new Set(plugin.permissions.map((p) => p.kind));
  if (grants.size !== plugin.permissions.length)
    return { field: "permissions", hint: "同一权限只声明一次。" };
  if (grants.has("program") !== (plugin.runtime === "process"))
    return { field: "runtime", hint: "直接运行程序必须声明 program，普通插件请移除 program。" };
  if (
    plugin.permissions.some(
      (p) => p.kind === "network" && p.hosts.some((h) => !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/u.test(h)),
    )
  )
    return { field: "permissions.hosts", hint: "请逐个填写不含协议和通配符的域名。" };
  const names = new Set<string>();
  for (const [i, t] of plugin.tools.entries()) {
    const field = "tools." + i + ".";
    if (names.has(t.name)) return { field: field + "name", hint: "工具名不能重复。" };
    names.add(t.name);
    if (!t.from.every((source) => plugin.places.includes(source === "agent" ? "tool" : source)))
      return { field: field + "from", hint: "请在 places 声明对应入口，agent 对应 tool。" };
    if (t.view && (!plugin.places.includes("chat") || !t.from.includes("agent")))
      return { field: field + "view", hint: "出卡需要 chat 位置和 agent 来源。" };
    if (
      !t.uses.every((u) =>
        grants.has(u === "storage.read" || u === "storage.write" ? "storage" : u),
      )
    )
      return { field: field + "uses", hint: "请在 permissions 声明所需的权限，或去掉多余用途。" };
    if (
      t.inputSchema.type !== "object" ||
      !t.inputSchema.properties ||
      t.inputSchema.additionalProperties !== false
    )
      return {
        field: field + "inputSchema",
        hint: "使用 object，提供 properties 并设置 additionalProperties 为 false。",
      };
  }
  if (plugin.places.includes("tool") && !plugin.tools.some((t) => t.from.includes("agent")))
    return { field: "tools", hint: "请至少提供一个 from 包含 agent 的工具。" };
  return undefined;
}
