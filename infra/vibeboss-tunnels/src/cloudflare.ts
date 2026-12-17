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
interface Page<T> {
  success: boolean;
  result: T;
  result_info?: {
    total_count: number;
    count?: number;
    page?: number;
    per_page?: number;
    total_pages?: number;
  };
}
export function cloudflare(env: Settings, owner: string) {
  const tunnels = "/accounts/" + env.ACCOUNT + "/cfd_tunnel";
  const records = "/zones/" + env.ZONE + "/dns_records";
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    allowMissing = false,
  ): Promise<Page<T>> {
    const time = now();
    const locked = await env.DB.prepare(
      "UPDATE gate SET deadline=? WHERE id=1 AND owner=? AND deadline>?",
    )
      .bind(time + 45, owner, time)
      .run();
    if (!locked.meta.changes) throw new Failure(409, "busy", 2);
    // @effect-diagnostics-next-line globalFetch:off -- workerd routes this through the Worker outbound binding, including offline tests.
    const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
      method,
      headers: {
        authorization: "Bearer " + env.TUNNEL_API_TOKEN,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    }).catch(() => {
      throw new Failure(503, "upstream-unavailable", 5);
    });
    if (response.status === 404 && allowMissing) return { success: true, result: null as T };
    if (response.status === 429 || response.status >= 500) {
      const raw = response.headers.get("retry-after");
      const retry =
        raw && /^\d+$/.test(raw)
          ? Number(raw)
          : raw && Number.isFinite(Date.parse(raw))
            ? Math.ceil(Date.parse(raw) / 1000) - time
            : 5;
      throw new Failure(503, "upstream-unavailable", Math.max(1, retry));
    }
    if (!response.ok) throw new Failure(502, "upstream-rejected", 15);
    const page = (await response.json()) as Page<T>;
    if (!page.success) throw new Failure(502, "upstream-rejected", 15);
    return page;
  }
  const getTunnel = async (id: string) =>
    (await call<Tunnel | null>("GET", tunnels + "/" + id, undefined, true)).result;
  const findTunnel = async (name: string) => {
    const page = await call<Tunnel[]>("GET", tunnels + "?is_deleted=false&name=" + name);
    return page.result.find((t) => t.name === name && !t.deleted_at);
  };
  const findRecords = async (host: string) =>
    (await call<RecordInfo[]>("GET", records + "?name=" + host)).result;
  async function readInventory() {
    const inventory = new Map<string, Tunnel>();
    const ids = new Set<string>();
    let total: number | undefined;
    let pageSize: number | undefined;
    for (let page = 1; ; page++) {
      const { result, result_info: info } = await call<Tunnel[]>(
        "GET",
        tunnels + "?is_deleted=false&per_page=1000&page=" + page,
      );
      if (!info || !Array.isArray(result)) return;
      total ??= info.total_count;
      pageSize ??= info.per_page ?? 1000;
      if (
        !Number.isSafeInteger(total) ||
        total < 0 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        info.total_count !== total ||
        (info.per_page ?? pageSize) !== pageSize ||
        (info.page ?? page) !== page ||
        (info.count ?? result.length) !== result.length
      )
        return;
      const pages = Math.ceil(total / pageSize);
      if ((info.total_pages ?? pages) !== pages && !(total === 0 && info.total_pages === 1)) return;
      if (result.length !== Math.min(pageSize, total - inventory.size)) return;
      for (const item of result) {
        if (!item?.id || !item.name || ids.has(item.id) || inventory.has(item.name)) return;
        ids.add(item.id);
        inventory.set(item.name, item);
      }
      if (inventory.size === total) return inventory;
    }
  }
  return {
    async listTunnels() {
      // Offset pagination can shift under us even with the issuer lock. Never rank a partial list.
      const inventory = (await readInventory()) ?? (await readInventory());
      if (!inventory) throw new Failure(409, "full", 60);
      return inventory;
    },
    async capacity(needs: { dns: boolean; tunnel: boolean }) {
      let tight = false,
        full = false;
      for (const [path, limit, needed] of [
        [records + "?per_page=5", env.DNS_LIMIT, needs.dns],
        [tunnels + "?is_deleted=false&per_page=5", env.TUNNEL_LIMIT, needs.tunnel],
      ] as const) {
        const page = await call<unknown[]>("GET", path);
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
        tight ||= count * 10 >= Number(limit) * 9;
        full ||= count >= Number(limit);
      }
      return { tight, full };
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
      call("DELETE", tunnels + "/" + id + "/connections", undefined, true),
    remove: (id: string) => call("DELETE", tunnels + "/" + id, undefined, true),
    unpublish: (id: string) => call("DELETE", records + "/" + id, undefined, true),
  };
}
export type Provider = ReturnType<typeof cloudflare>;
