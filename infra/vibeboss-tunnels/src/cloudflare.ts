import { Failure, now, type Settings } from "./auth.ts";

export interface Tunnel {
  id: string;
  name: string;
  deleted_at?: string | null;
  status?: string;
  conns_inactive_at?: string | null;
  created_at?: string;
  connections?: readonly unknown[];
}
interface RecordInfo {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  comment?: string;
}
interface ErrorBody {
  code?: number | string;
  errors?: { code?: number | string }[];
}
interface Page<T> extends ErrorBody {
  success: boolean;
  result: T;
  result_info?: { total_count: number };
}

export class AccountUnavailable extends Failure {
  constructor(retry: number) {
    super(503, "upstream-unavailable", retry);
  }
}

export class CandidateUnavailable {
  readonly retry: number;
  constructor(retry: number) {
    this.retry = retry;
  }
}

function validTunnel(tunnel: Tunnel | null) {
  return (
    typeof tunnel?.id === "string" &&
    tunnel.id.length > 0 &&
    typeof tunnel.name === "string" &&
    tunnel.name.length > 0 &&
    (tunnel.connections === undefined || Array.isArray(tunnel.connections))
  );
}

const authCodes = new Set(["10000", "9109", "7403", "10002"]);
function isAuthCode(code: unknown) {
  return (
    (typeof code === "number" || typeof code === "string") && authCodes.has(String(code).trim())
  );
}

export function cloudflare(env: Settings, owner: string) {
  const tunnels = "/accounts/" + env.ACCOUNT + "/cfd_tunnel";
  const records = "/zones/" + env.ZONE + "/dns_records";
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    mode: "required" | "optional" | "candidate" | "capacity" = "required",
    validateCandidate?: (result: T) => boolean,
  ): Promise<Page<T>> {
    const time = now();
    const locked = await env.DB.prepare(
      "UPDATE gate SET deadline=? WHERE id=1 AND owner=? AND deadline>?",
    )
      .bind(time + 45, owner, time)
      .run();
    if (!locked.meta.changes) throw new Failure(409, "busy", 2);
    const signal = AbortSignal.timeout(8000);
    // Scope failures by the operation, including transport errors and non-JSON replies.
    const unavailable = (retry: number): never => {
      if (mode === "candidate") throw new CandidateUnavailable(retry);
      if (mode === "capacity") throw new AccountUnavailable(retry);
      throw new Failure(503, "upstream-unavailable", retry);
    };
    // oxlint-disable-next-line effecttsgo/global-fetch -- workerd routes this through the Worker outbound binding, including offline tests.
    const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
      method,
      headers: {
        authorization: "Bearer " + env.TUNNEL_API_TOKEN,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal,
    }).catch(() => unavailable(5));
    const { status } = response;
    const page = response.ok ? ((await response.json().catch(() => null)) as Page<T> | null) : null;
    if (
      page?.success === true &&
      (mode !== "candidate" || !validateCandidate || validateCandidate(page.result))
    )
      return page;

    const raw = response.headers.get("retry-after");
    const retry = Math.max(
      1,
      raw && /^\d+$/.test(raw)
        ? Number(raw)
        : raw && Number.isFinite(Date.parse(raw))
          ? Math.ceil(Date.parse(raw) / 1000) - time
          : 5,
    );
    if (mode === "candidate" || mode === "capacity") {
      if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined);
      unavailable(retry);
    }
    if (status === 401 || status === 429 || response.headers.has("www-authenticate"))
      unavailable(retry);
    const bodyError = page ?? ((await response.json().catch(() => null)) as ErrorBody | null);
    if (
      isAuthCode(bodyError?.code) ||
      (Array.isArray(bodyError?.errors) &&
        bodyError.errors.some((error) => isAuthCode(error?.code)))
    )
      throw new Failure(503, "upstream-unavailable", retry);
    if (status === 404 && mode === "optional") return { success: true, result: null as T };
    if (status === 403 || status >= 500) throw new Failure(503, "upstream-unavailable", retry);
    throw new Failure(502, "upstream-rejected", 15);
  }
  const getTunnel = async (id: string, mode: "optional" | "candidate" = "optional") =>
    (await call<Tunnel | null>("GET", tunnels + "/" + id, undefined, mode, validTunnel)).result;
  const findTunnel = async (name: string, mode: "required" | "candidate" = "required") => {
    const page = await call<Tunnel[]>(
      "GET",
      tunnels + "?is_deleted=false&name=" + name,
      undefined,
      mode,
      (rows) => Array.isArray(rows) && rows.every(validTunnel),
    );
    return page.result.find((t) => t.name === name && !t.deleted_at);
  };
  const findRecords = async (host: string) =>
    (await call<RecordInfo[]>("GET", records + "?name=" + host)).result;
  return {
    async atCapacity(needs: { dns: boolean; tunnel: boolean }) {
      let full = false;
      for (const [path, limit, needed] of [
        [records + "?per_page=5", env.DNS_LIMIT, needs.dns],
        [tunnels + "?is_deleted=false&per_page=5", env.TUNNEL_LIMIT, needs.tunnel],
      ] as const) {
        const page = await call<unknown[]>("GET", path, undefined, "capacity");
        const count = page.result_info?.total_count;
        if (
          count === undefined ||
          !Number.isSafeInteger(count) ||
          count < 0 ||
          !Number.isSafeInteger(Number(limit)) ||
          !(Number(limit) > 0)
        )
          throw new Failure(503, "capacity-unknown", 30);
        if (!needed) continue;
        full ||= count >= Number(limit);
      }
      return full;
    },
    findTunnel,
    getTunnel,
    findRecords,
    async create(name: string) {
      const item = (await call<Tunnel>("POST", tunnels, { name, config_src: "cloudflare" })).result;
      if (!item?.id || item.name !== name) throw new Failure(502, "tunnel-mismatch");
      return item;
    },
    async configure(id: string, hostname: string, port: number) {
      const service = "http://127.0.0.1:" + port;
      const path = tunnels + "/" + id + "/configurations";
      const config = { ingress: [{ hostname, service }, { service: "http_status:404" }] };
      await call("PUT", path, { config });
      const actual = (
        await call<{
          config: { ingress: { hostname?: string; service: string; path?: string }[] };
        }>("GET", path)
      ).result.config.ingress;
      const [rule, otherwise] = actual;
      if (
        actual.length !== 2 ||
        rule?.hostname !== hostname ||
        rule.service !== service ||
        rule.path ||
        otherwise?.service !== "http_status:404" ||
        otherwise.hostname ||
        otherwise.path
      )
        throw new Failure(502, "configuration-mismatch", 5);
    },
    async token(id: string) {
      const value = (await call<string>("GET", tunnels + "/" + id + "/token")).result;
      if (typeof value !== "string" || !value) throw new Failure(502, "token-unavailable", 5);
      return value;
    },
    async publish(hostname: string, id: string, name: string) {
      const record = {
        name: hostname,
        type: "CNAME",
        content: id + ".cfargotunnel.com",
        proxied: true,
        comment: name,
      };
      const result = (await call<RecordInfo>("POST", records, record)).result;
      if (
        !result?.id ||
        result.name !== hostname ||
        result.content !== record.content ||
        !result.proxied
      )
        throw new Failure(502, "dns-mismatch");
      return result.id;
    },
    rotate: (id: string) =>
      call("PATCH", tunnels + "/" + id, {
        tunnel_secret: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
      }),
    disconnect: (id: string) =>
      call("DELETE", tunnels + "/" + id + "/connections", undefined, "optional"),
    remove: (id: string) => call("DELETE", tunnels + "/" + id, undefined, "optional"),
    unpublish: (id: string) => call("DELETE", records + "/" + id, undefined, "optional"),
  };
}
export type Provider = ReturnType<typeof cloudflare>;
