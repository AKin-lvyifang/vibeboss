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
let credentials: URL[] = [];
let installed = false;
export async function applyDesktopEgress(proxies: Proxies) {
  credentials = [proxies.http, proxies.https].flatMap((raw) => {
    if (!raw) return [];
    const url = new URL(raw);
    return url.username || url.password ? [url] : [];
  });
  if (!installed) {
    installed = true;
    Electron.app.on("login", (event, _contents, _request, info, respond) => {
      if (!info.isProxy) return;
      const proxy = credentials.find(
        (url) =>
          url.hostname === info.host &&
          Number(url.port || (url.protocol === "https:" ? 443 : 80)) === info.port,
      );
      if (proxy) {
        event.preventDefault();
        respond(decodeURIComponent(proxy.username), decodeURIComponent(proxy.password));
      }
    });
  }
  const config = desktopProxyConfig(proxies);
  await Promise.all([
    Electron.session.defaultSession.setProxy(config),
    Electron.session.fromPartition("electron-updater", { cache: false }).setProxy(config),
  ]);
}
