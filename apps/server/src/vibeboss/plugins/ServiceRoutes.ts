import type { AgentToolsMcpServer, ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { McpGatewayUpstream } from "../../mcp/McpGateway.ts";

type Thread = { projectId: ProjectId | null; toolOverrides?: ThreadToolOverrides | undefined };
export type ServiceRoute = { id: string; digest: string; credentialVersion: string };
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
  private readonly routes = new Map<string, McpGatewayUpstream>();

  update(name: string, plugin: ServiceListing | undefined, credentialVersion: string) {
    // Only anonymous HTTP is operational until the other credential handlers are connected.
    if (!plugin || plugin.connection.type !== "http" || plugin.auth.type !== "none") {
      this.routes.delete(name);
      return;
    }
    this.routes.set(name, {
      name,
      transport: { type: "http", url: plugin.connection.url, headers: [] },
      service: { id: plugin.id, digest: plugin.digest, credentialVersion },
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
    const versions = serviceNames.map((name) => [name, this.routes.get(name)?.service]);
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

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ method: Schema.String })),
);
export function serviceRequestStatus(body: Uint8Array) {
  const request = decode(new TextDecoder().decode(body));
  if (Option.isNone(request)) return 400;
  // Do not dispatch business operations before the approval handler is available.
  return [
    "initialize",
    "notifications/initialized",
    "ping",
    "server/discover",
    "tools/list",
    "notifications/cancelled",
  ].includes(request.value.method)
    ? 200
    : 501;
}
