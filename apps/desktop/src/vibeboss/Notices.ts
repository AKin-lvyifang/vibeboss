import {
  type VibeBossNoticesResult,
  VibeBossPublicNotice,
} from "@t3tools/contracts/vibebossNotices";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import type { DesktopEnvironment } from "../app/DesktopEnvironment.ts";

const decodeFeed = Schema.decodeUnknownSync(
  Schema.Struct({ serverTimeAt: Schema.Int, notices: Schema.Array(Schema.Unknown) }),
);
const decodeNotice = Schema.decodeUnknownOption(VibeBossPublicNotice);
const failed = { ok: false } as const;

type Host = Pick<
  DesktopEnvironment["Service"],
  "isDevelopment" | "isPackaged" | "platform" | "appVersion"
>;

function noticeOrigin(host: Host, override: string | undefined) {
  if (host.isDevelopment && !host.isPackaged && override) {
    const url = new URL(override);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      return url.origin;
  }
  return "https://vibeboss.io";
}

export function fetchNotices(
  host: Host,
  override: string | undefined,
  request: (url: string, init: RequestInit) => Promise<Response> = (url, init) =>
    Electron.net.fetch(url, init),
): Effect.Effect<VibeBossNoticesResult> {
  return Effect.tryPromise({
    try: async (signal) => {
      const feed = noticeOrigin(host, override) + "/api/vb/notices";
      const response = await request(feed, {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (response.status !== 200) return failed;
      const data = decodeFeed(await response.json());
      const images = feed + "/images/";
      const notices = data.notices.flatMap((item) => {
        const decoded = decodeNotice(item);
        if (Option.isNone(decoded)) return [];
        const notice = decoded.value;
        return [
          {
            ...notice,
            ...(notice.image ? { imageUrl: images + notice.image } : {}),
            ...(notice.imageEn ? { imageEnUrl: images + notice.imageEn } : {}),
          },
        ];
      });
      return {
        ok: true,
        serverTimeAt: data.serverTimeAt,
        platform: host.platform === "darwin" ? "mac" : host.platform === "win32" ? "win" : "other",
        version: host.appVersion,
        notices,
      } as const;
    },
    catch: () => "notices-unavailable" as const,
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => failed),
  );
}
