import { anonymizeProxy, closeAnonymizedProxy } from "proxy-chain";
import * as Electron from "electron";

type Proxies = { http: string | null; https: string | null };

function desktopProxyConfig({ http, https }: Proxies): Electron.ProxyConfig {
  if (!http || !https) return { mode: "direct" };
  const proxyRule = (raw: string) => {
    const url = new URL(raw);
    return (url.protocol === "socks:" ? "socks5:" : url.protocol) + "//" + url.host;
  };
  return {
    mode: "fixed_servers",
    proxyRules:
      http === https
        ? proxyRule(https)
        : "http=" + proxyRule(http) + ";https=" + proxyRule(https) + ";socks=" + proxyRule(https),
    proxyBypassRules: "<-loopback>;localhost;127.0.0.1;[::1]",
  };
}

/** Used before the local backend publishes its resolved route during desktop startup. */
export const pendingDesktopEgress = { http: "http://127.0.0.1:1", https: "http://127.0.0.1:1" };
let relays = new Map<string, string>();
let pending = Promise.resolve();

async function configure(proxies: Proxies) {
  const next = new Map<string, string>();
  const resolve = async (raw: string | null) => {
    if (!raw) return null;
    const url = new URL(raw);
    if (!url.username && !url.password) return raw;
    // Chromium's fetch and updater use separate auth handlers. Both can use a
    // loopback listener that supplies credentials only on its fixed upstream hop.
    if (url.protocol === "socks5:" || url.protocol === "socks:") {
      url.protocol = "socks5h:";
      if (!url.port) url.port = "1080";
    }
    const local = next.get(raw) ?? relays.get(raw) ?? (await anonymizeProxy(url.href));
    next.set(raw, local);
    return local;
  };
  const sessions = [
    Electron.session.defaultSession,
    Electron.session.fromPartition("electron-updater", { cache: false }),
  ];
  try {
    const config = desktopProxyConfig({
      http: await resolve(proxies.http),
      https: await resolve(proxies.https),
    });
    const results = await Promise.allSettled(sessions.map((session) => session.setProxy(config)));
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Proxy configuration failed");
  } catch {
    // A partially applied configuration must not leave one partition on its old route.
    await Promise.allSettled(
      sessions.map((session) => session.setProxy(desktopProxyConfig(pendingDesktopEgress))),
    );
    for (const local of new Set([...next.values(), ...relays.values()]))
      await closeAnonymizedProxy(local, true);
    relays.clear();
    throw new Error("Unable to configure the desktop network proxy");
  }
  for (const [raw, local] of relays) {
    if (!next.has(raw)) await closeAnonymizedProxy(local, true);
  }
  relays = next;
}

export function applyDesktopEgress(proxies: Proxies) {
  const applied = pending.then(() => configure(proxies));
  pending = applied.catch(() => undefined);
  return applied;
}
