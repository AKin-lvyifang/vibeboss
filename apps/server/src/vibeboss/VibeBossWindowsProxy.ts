import type { NetworkEgressMode } from "@t3tools/contracts/settings";
import { checkedProxy } from "@t3tools/shared/VibeBossProxyAddress";
import {
  currentEgress,
  leaseEgress,
  loopbackBypass,
  PinnedEgress,
  type EgressRoute,
} from "@t3tools/shared/VibeBossEgress";
import * as NodeModule from "node:module";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { loadUndici } from "../outboundHttp.ts";
import { readSystemPac } from "./SystemPac.ts";
import { fetchWithDispatcher } from "./UndiciFetch.ts";
import type { selectEgress } from "./NetworkEgress.ts";

type Selection = Awaited<ReturnType<typeof selectEgress>>;
const scoped = new WeakMap<EgressRoute, EgressRoute>();

type ProxyReader = () => Promise<{ server: string; pac: string }>;

// Match shell.makeWindowsPathReader's HKCU access without starting a shell on every refresh.
const loadNative = NodeModule.createRequire(import.meta.url);
function proxyValues() {
  const koffi = loadNative("koffi") as typeof import("koffi");
  const get = koffi
    .load("advapi32.dll")
    .func("__stdcall", "RegGetValueW", "int32", [
      "intptr_t",
      "str16",
      "str16",
      "uint32",
      "void *",
      "void *",
      "void *",
    ]);
  return (name: string, dword = false) => {
    const data = Buffer.alloc(dword ? 4 : 65536);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    const status = get(
      -0x7fffffff,
      String.raw`Software\Microsoft\Windows\CurrentVersion\Internet Settings`,
      name,
      dword ? 0x10 : 0x6,
      null,
      data,
      size,
    );
    if (status === 2) return "";
    if (status !== 0) throw new Error("Cannot read Windows Internet Settings");
    return dword
      ? String(data.readUInt32LE())
      : data.toString("utf16le", 0, size.readUInt32LE()).replace(/\0+$/u, "").trim();
  };
}
let readValue: ReturnType<typeof proxyValues> | undefined;
export const WindowsProxyReader = Context.Reference<ProxyReader>("VibeBoss/WindowsProxyReader", {
  defaultValue: () => async () => {
    const read = (readValue ??= proxyValues());
    return {
      server: read("ProxyEnable", true) === "1" ? read("ProxyServer") : "",
      pac: read("AutoConfigURL"),
    };
  },
});

export function makeWindowsSelection(read: ProxyReader, readPac = readSystemPac) {
  let last: Selection | undefined;
  return async (base: Selection, mode: NetworkEgressMode) => {
    if (mode !== "system" || base.source !== "direct") return undefined;
    try {
      last = await selectWindowsEgress(base, mode, read, readPac);
    } catch {
      // A failed read is not evidence that the user disabled an existing proxy.
      return last;
    }
    return last;
  };
}

export async function selectWindowsEgress(
  base: Selection,
  mode: NetworkEgressMode,
  read: ProxyReader,
  readPac = readSystemPac,
): Promise<Selection | undefined> {
  if (mode !== "system" || base.source !== "direct") return undefined;
  const { server, pac } = await read();
  if (server) {
    const rules = new Map(
      server.split(";").map((part) => {
        const [name, value] = part.trim().split("=", 2);
        return value ? [name!.trim().toLowerCase(), value.trim()] : ["all", part.trim()];
      }),
    );
    const address = (value: string) =>
      checkedProxy(value.includes("://") ? value : "http://" + value);
    const plain = rules.get("http") || rules.get("all");
    const secure = rules.get("https") || plain;
    if (secure) {
      const https = address(secure);
      return {
        source: "manual",
        http: address(plain || secure),
        https,
        pac: null,
        readAntigravityEchoProxy: async () => https,
      };
    }
  }
  if (pac) return { source: "pac", http: null, https: null, pac: await readPac(pac) };
  return undefined;
}

export function routeForAgent(
  operation: string,
  base: EgressRoute | undefined,
  windows = base && scoped.get(base),
) {
  return (operation === "deepseek-install" || operation === "antigravity") && windows
    ? windows
    : base;
}

export function bindWindowsEgress(base: EgressRoute, route: EgressRoute) {
  scoped.set(base, route);
  return base;
}

export const leaseAgentEgress = Effect.fn("WindowsProxy.lease")(function* (
  operation: "deepseek-install" | "antigravity",
) {
  const route = (yield* PinnedEgress) ?? routeForAgent(operation, currentEgress());
  return yield* leaseEgress.pipe(Effect.provideService(PinnedEgress, route));
});

/** Only override the fetch used by this operation. The app and other providers keep their dispatcher. */
export const withDownloadRoute =
  (operation: "deepseek-install" | "antigravity") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const route = yield* leaseAgentEgress(operation);
        const pinned = effect.pipe(Effect.provideService(PinnedEgress, route));
        if (!route?.https || !route.http || route === currentEgress()) return yield* pinned;
        const undici = loadUndici();
        const dispatcher = new undici.EnvHttpProxyAgent({
          httpProxy: route.http,
          httpsProxy: route.https,
          noProxy: loopbackBypass,
          allowH2: false,
          clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
        });
        yield* Effect.addFinalizer(() => Effect.promise(() => dispatcher.destroy()));
        return yield* pinned.pipe(
          Effect.provideService(FetchHttpClient.Fetch, fetchWithDispatcher(dispatcher)),
        );
      }),
    );
