import { ServiceManifest } from "@t3tools/contracts/vibebossServicePlugins";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const serialize = Schema.encodeSync(Schema.fromJsonString(ServiceManifest));

/** Both the publisher and the installer hash the same schema-ordered record, without its digest. */
export const serviceDigest = Effect.fn("ServicePluginCatalog.digest")(function* (
  service: ServiceManifest,
) {
  const { connection, auth } = service;
  if (service.icon !== undefined && !/^[a-f0-9]{64}\.webp$/u.test(service.icon)) return undefined;
  if (
    auth.type === "github" &&
    (connection.type !== "http" ||
      URL.parse(connection.url)?.origin !== "https://api.githubcopilot.com")
  )
    return undefined;
  if (connection.type === "http") {
    const url = URL.parse(connection.url);
    if (
      !url ||
      url.username ||
      url.password ||
      url.hash ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
      return undefined;
  } else {
    const versioned = connection.command === "npx" ? /@\d+\.\d+\.\d+$/u : /==\d+\.\d+\.\d+$/u;
    if (auth.type !== "key" || !connection.args.some((arg) => versioned.test(arg)))
      return undefined;
  }
  if (
    auth.type === "key" &&
    (new Set(auth.fields.map((f) => f.id)).size !== auth.fields.length ||
      auth.fields.some((f) => (f.placement.type === "env") !== (connection.type === "stdio")))
  )
    return undefined;
  const sorted = (values: Readonly<Record<string, string>>) =>
    Object.fromEntries(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const normalized =
    connection.type === "stdio" && connection.env
      ? { ...service, connection: { ...connection, env: sorted(connection.env) } }
      : connection.type === "http" && connection.headers
        ? { ...service, connection: { ...connection, headers: sorted(connection.headers) } }
        : service;
  const bytes = new TextEncoder().encode(serialize(normalized));
  const result = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes));
  return Buffer.from(result).toString("hex");
});
