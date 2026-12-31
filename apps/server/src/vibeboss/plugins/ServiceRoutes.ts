import type {
  AgentToolsMcpServer,
  ThreadToolOverrides,
  ResolvedMcpServer,
} from "@t3tools/contracts/agentTools";
import type * as Effect from "effect/Effect";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import { ServiceApprovals } from "./ServiceApprovals.ts";
import type { GitHubRoute } from "./ServiceGitHub.ts";
import type { KeyRoute } from "./ServiceKeys.ts";
import type { McpGatewayUpstream } from "../../mcp/McpGateway.ts";

type Thread = { projectId: ProjectId | null; toolOverrides?: ThreadToolOverrides | undefined };
export type ServiceOAuth = {
  server: ResolvedMcpServer;
  expired: () => Effect.Effect<void>;
};
export type ServiceRoute = {
  signIn?: { name: ServiceListing["name"]; pause: (threadId: ThreadId) => void };
  key?: KeyRoute;
  github?: GitHubRoute;
  oauth?: ServiceOAuth;
  id: string;
  digest: string;
  credentialVersion: string;
};
export type ServiceTools = McpProviderSessionTools & { serviceNames?: readonly string[] };

// The prefix cannot occur in a configured MCP server name, even after an uninstall.
export const routeKey = (name: string) => "@" + name;

function switches(settings: ServerSettings, thread: Thread, name: string) {
  const local =
    thread.projectId === null
      ? undefined
      : settings.projectSettingsOverrides[thread.projectId]?.mcpServers?.[name];
  if (Object.hasOwn(settings.mcpServers, name) || local?.transport) return undefined;
  const settingsEnabled = local?.enabled ?? true;
  return { settingsEnabled, enabled: thread.toolOverrides?.mcpServers?.[name] ?? settingsEnabled };
}

export class ServiceRoutes {
  readonly approvals = new ServiceApprovals();
  private readonly routes = new Map<string, McpGatewayUpstream>();

  update(
    name: string,
    plugin: ServiceListing | undefined,
    credentialVersion: string,
    oauth?: ServiceOAuth,
    key?: KeyRoute,
    github?: GitHubRoute,
    pause?: (threadId: ThreadId) => void,
  ) {
    this.approvals.reset(name, plugin);
    const signIn =
      !oauth && !github && !key && pause && plugin ? { name: plugin.name, pause } : undefined;
    if (
      !plugin ||
      (plugin.auth.type !== "none" && !oauth && !key && !github && !signIn) ||
      (plugin.auth.type === "github" &&
        (plugin.connection.type !== "http" ||
          URL.parse(plugin.connection.url)?.origin !== "https://api.githubcopilot.com"))
    ) {
      this.routes.delete(name);
      return;
    }
    this.routes.set(name, {
      name,
      transport: {
        type: "http",
        url: plugin.connection.type === "http" ? plugin.connection.url : "stdio:" + name,
        headers:
          plugin.connection.type === "http"
            ? Object.entries(plugin.connection.headers ?? {}).map(([name, value]) => ({
                name,
                value,
                sensitive: false,
              }))
            : [],
      },
      service: {
        id: plugin.id,
        digest: plugin.digest,
        credentialVersion,
        ...(signIn ? { signIn } : {}),
        ...(oauth ? { oauth } : {}),
        ...(github ? { github } : key ? { key } : {}),
      },
    });
  }

  list(settings: ServerSettings, thread: Thread): AgentToolsMcpServer[] {
    const servers: AgentToolsMcpServer[] = [];
    for (const [name, entry] of this.routes) {
      const flags = switches(settings, thread, name);
      if (flags && entry.service)
        servers.push({ name, summary: entry.service.id, definedBy: "settings", ...flags });
    }
    return servers;
  }

  configure(
    tools: McpProviderSessionTools,
    settings: ServerSettings,
    thread: Thread,
  ): ServiceTools {
    const serviceNames = [...this.routes.keys()]
      .filter((name) => switches(settings, thread, name)?.enabled)
      .sort();
    if (!serviceNames.length) return tools;
    const versions = serviceNames.map((name) => {
      const service = this.routes.get(name)?.service;
      return [name, service?.id, service?.digest, service?.credentialVersion];
    });
    return { ...tools, serviceNames, fingerprint: JSON.stringify([tools.fingerprint, versions]) };
  }

  get(name: string) {
    return this.routes.get(name);
  }

  allows(settings: ServerSettings, thread: Thread | null, upstream: McpGatewayUpstream) {
    const entry = this.routes.get(upstream.name);
    return (
      thread !== null &&
      switches(settings, thread, upstream.name)?.enabled === true &&
      entry?.service !== undefined &&
      entry.service.id === upstream.service?.id &&
      entry.service.digest === upstream.service.digest &&
      entry.service.credentialVersion === upstream.service.credentialVersion &&
      entry.transport.url === upstream.transport.url
    );
  }
}
